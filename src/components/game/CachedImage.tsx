import { useEffect, useRef, useState } from "react";
import { api, fileSrc, isDesktop } from "@/services/api";
import { useSetting, useSettings } from "@/stores/settings";

const memo = new Map<string, Promise<string | null>>();
/** Already-resolved images, so a remount shows the picture at once instead of flashing empty. */
const resolved = new Map<string, string>();
/** Pictures already shown once appear at once, so covers don't fade in under the page's own move. */
const shown = new Set<string>();
const keyOf = (kind: string, thumb: number, url: string) => `${kind}${thumb || ""}:${url}`;

/** How long after each failed download the next try comes. */
const RETRY_MS = [1500, 4000, 10_000, 30_000, 60_000, 300_000];

let onTheWay = 0;
/** Pictures asked for that haven't come yet. */
export const picturesOnTheWay = () => onTheWay;

/** Asks the Rust core for a picture's local file, once per picture however often it's shown. */
function fetchFile(kind: "image" | "logo", thumb: number, url: string): Promise<string | null> {
  const key = keyOf(kind, thumb, url);
  let p = memo.get(key);
  if (!p) {
    p = (kind === "logo" ? api.cacheLogo(url) : thumb ? api.cacheThumb(url, thumb) : api.cacheImage(url)).catch(() => null);
    memo.set(key, p);
    onTheWay++;
    void p.then(() => onTheWay--);
  }
  return p;
}

/** Gets a picture ready before it's shown, so it's there at once instead of fading in. */
export function preloadImage(url: string, thumb = 0) {
  if (!isDesktop || !useSettings.getState().s.fetchArtwork || resolved.has(keyOf("image", thumb, url))) return;
  void fetchFile("image", thumb, url).then((path) => {
    if (!path) return void memo.delete(keyOf("image", thumb, url));
    const src = fileSrc(path);
    resolved.set(keyOf("image", thumb, url), src);
    const img = new Image();
    img.src = src;
    img.decode().then(() => shown.add(src), () => {});
  });
}

/** The same for a game's logo, so what stands above it doesn't move when it's picked. */
export function preloadLogo(url: string) {
  if (!isDesktop || !useSettings.getState().s.fetchArtwork || resolved.has(keyOf("logo", 0, url))) return;
  void fetchFile("logo", 0, url).then((path) => {
    if (!path) return void memo.delete(keyOf("logo", 0, url));
    const src = fileSrc(path);
    resolved.set(keyOf("logo", 0, url), src);
    new Image().src = src;
  });
}

/** Resolves a remote artwork URL to a locally cached file (downloaded once by the Rust core). */
/** `undefined` while loading, `null` when no image is available, otherwise a displayable URL. */
export function useCachedImage(url: string | null | undefined, kind: "image" | "logo" = "image", nonce = 0, thumb = 0): string | null | undefined {
  const fetchArtwork = useSetting("fetchArtwork");
  const [src, setSrc] = useState<string | null | undefined>(() => (url ? resolved.get(keyOf(kind, thumb, url)) : undefined));
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const known = url ? resolved.get(keyOf(kind, thumb, url)) : undefined;
    setSrc(known);
    if (!url) {
      setSrc(null);
      return;
    }
    // Local files are copied into Stellar's cache by the Rust core; remote images are downloaded once when allowed.
    const isLocal = /^[a-zA-Z]:[\\/]/.test(url);
    if (!isDesktop || (!isLocal && !fetchArtwork)) {
      setSrc(null);
      return;
    }
    let alive = true;
    const key = keyOf(kind, thumb, url);
    let retry = 0;
    fetchFile(kind, thumb, url).then((path) => {
      if (path) {
        const s = fileSrc(path);
        resolved.set(key, s);
        if (alive) setSrc(s);
        return;
      }
      // A failed download isn't remembered forever: forget it and retry later, keeping any picture on screen.
      memo.delete(key);
      if (!alive) return;
      if (known) return;
      // After a few tries its place shows the title, but it keeps trying: the connection may only be slow to come up.
      if (attempt >= 2) setSrc(null);
      if (attempt < RETRY_MS.length) retry = window.setTimeout(() => alive && setAttempt((a) => a + 1), RETRY_MS[attempt]);
    });
    return () => {
      alive = false;
      clearTimeout(retry);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, fetchArtwork, kind, thumb, attempt, nonce]);
  return src;
}

/** Drops a cached result whose file no longer loads, so the next request downloads it again. */
export function forgetImage(url: string, kind: "image" | "logo" = "image", thumb = 0) {
  memo.delete(keyOf(kind, thumb, url));
  resolved.delete(keyOf(kind, thumb, url));
}

export function clearImageMemo() {
  memo.clear();
  resolved.clear();
  shown.clear();
}

/** A banner ready soon after its page opens glides in; a later one just fades, so a slow download never moves under you. */
const SWEEP_WITHIN_MS = 1500;

export function CachedImage({
  url,
  alt,
  className,
  onFail,
  sweep,
  thumb,
}: {
  url: string | null | undefined;
  alt: string;
  className?: string;
  onFail?: () => void;
  /** A big banner: in the cinematic look it drifts in from the left as its page opens. */
  sweep?: boolean;
  /** Shown small: load a copy this many pixels wide instead of the full picture. */
  thumb?: number;
}) {
  const [reload, setReload] = useState(0);
  const mountedAt = useRef(performance.now());
  const reveal = (el: HTMLImageElement) => {
    if (sweep && performance.now() - mountedAt.current < SWEEP_WITHIN_MS) el.dataset.sweep = "";
  };
  const src = useCachedImage(url, "image", reload, thumb);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = !!src && failedSrc === src;
  // Tell the parent when there's definitely no image, so it can show its fallback.
  useEffect(() => {
    if (src === null) onFail?.();
  }, [src]);
  if (!src || failed) return null;
  const seen = shown.has(src);
  return (
    <img
      src={src}
      alt={alt}
      className={className}
      loading={seen ? "eager" : "lazy"}
      decoding="async"
      draggable={false}
      // Fade a picture in when it first arrives, but not one already seen or ready.
      data-fade=""
      data-loaded={seen ? "" : undefined}
      ref={(el) => {
        if (el?.complete && el.naturalWidth) {
          el.dataset.loaded = "";
          reveal(el);
        }
      }}
      onLoad={(e) => {
        shown.add(src);
        e.currentTarget.dataset.loaded = "";
        reveal(e.currentTarget);
      }}
      onAnimationEnd={(e) => {
        if (e.animationName === "banner-drift") delete e.currentTarget.dataset.sweep;
      }}
      onError={() => {
        // The cached file went missing (cache cleared, cleanup): fetch it once more before giving up.
        if (url && reload === 0) {
          forgetImage(url, "image", thumb);
          setReload(1);
          return;
        }
        setFailedSrc(src);
        onFail?.();
      }}
    />
  );
}
