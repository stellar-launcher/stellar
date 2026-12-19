// Trailers and screenshots: a large stage with thumbnails; a screenshot opens full screen.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CaretLeft, CaretRight, X, Play } from "@/components/icons";
import { CachedImage } from "@/components/game/CachedImage";
import { Trailer } from "@/components/media/Trailer";
import type { StoreMedia } from "@/types";

/** Shows `url`; a change settles over the old picture out of a soft blur, `dir` setting the side it comes from. */
function Crossfade({ url, dir }: { url: string; dir: number }) {
  const [layers, setLayers] = useState<{ url: string; n: number; dir: number }[]>([{ url, n: 0, dir: 0 }]);
  useEffect(() => {
    setLayers((l) => (l[l.length - 1].url === url ? l : [...l.slice(-1), { url, n: l[l.length - 1].n + 1, dir }]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);
  return (
    <>
      {layers.map((l, i) => (
        <span
          key={l.n}
          className={`xfade ${i === layers.length - 1 && layers.length > 1 ? "is-new" : ""}`}
          style={{ "--dir": l.dir } as React.CSSProperties}
          onAnimationEnd={() => setLayers((cur) => cur.slice(-1))}
        >
          <CachedImage url={l.url} alt="" />
        </span>
      ))}
    </>
  );
}

export function MediaViewer({ media, hero }: { media: StoreMedia[]; hero?: string | null }) {
  const [i, setI] = useState(0);
  const [failed, setFailed] = useState<Set<string>>(new Set());
  const [full, setFull] = useState<number | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  const list = media.filter((m) => !failed.has(m.url));
  const cur = list[Math.min(i, list.length - 1)] ?? null;
  const [dir, setDir] = useState(0);
  const go = (d: number) => {
    setDir(d);
    setI((x) => (x + d + list.length) % list.length);
  };
  const images = list.filter((m) => m.kind === "image");

  // Keep the chosen thumbnail in view by moving only the strip, as scrollIntoView would scroll the page too.
  useEffect(() => {
    const s = strip.current;
    const t = s?.querySelector<HTMLElement>(`[data-n="${i}"]`);
    if (!s || !t) return;
    const left = t.offsetLeft - s.offsetLeft;
    if (left < s.scrollLeft) s.scrollTo({ left: left - 8, behavior: "smooth" });
    else if (left + t.offsetWidth > s.scrollLeft + s.clientWidth) s.scrollTo({ left: left + t.offsetWidth - s.clientWidth + 8, behavior: "smooth" });
  }, [i]);

  return (
    <div className="viewer">
      <div className="viewer__stage">
        {cur?.kind === "video" ? (
          <Trailer key={cur.url} src={cur.url} poster={cur.poster ?? cur.thumb} onUnavailable={() => setFailed((f) => new Set(f).add(cur.url))} />
        ) : cur ? (
          <button className="viewer__open" onClick={() => setFull(images.indexOf(cur))} aria-label="View full screen">
            <Crossfade url={cur.url} dir={dir} />
          </button>
        ) : hero ? (
          <CachedImage url={hero} alt="" />
        ) : null}
        {list.length > 1 && (
          <>
            <button className="viewer__nav viewer__nav--prev" onClick={() => go(-1)} aria-label="Previous">
              <CaretLeft size={20} weight="bold" />
            </button>
            <button className="viewer__nav viewer__nav--next" onClick={() => go(1)} aria-label="Next">
              <CaretRight size={20} weight="bold" />
            </button>
          </>
        )}
      </div>
      {list.length > 1 && (
        <div className="viewer__strip" ref={strip} role="tablist" aria-label="Trailers and screenshots">
          {list.map((m, n) => (
            <button key={m.url} data-n={n} role="tab" aria-selected={n === i} className={`viewer__thumb ${n === i ? "is-active" : ""}`} onClick={() => { setDir(Math.sign(n - i)); setI(n); }} aria-label={m.kind === "video" ? `Trailer ${n + 1}` : `Screenshot ${n + 1}`}>
              <CachedImage url={m.thumb} alt="" />
              {m.kind === "video" && <span className="viewer__play" aria-hidden="true"><Play size={14} weight="fill" /></span>}
            </button>
          ))}
        </div>
      )}
      {full !== null && images.length > 0 && (
        <Lightbox
          images={images}
          index={full}
          onIndex={(n) => {
            setFull(n);
            setI(list.indexOf(images[n]));
          }}
          onClose={() => setFull(null)}
        />
      )}
    </div>
  );
}

/** Full-screen screenshots. Arrows, the wheel and the strip page through; Escape or a click outside closes. */
export function Lightbox({ images, index, onIndex, onClose }: { images: StoreMedia[]; index: number; onIndex: (n: number) => void; onClose: () => void }) {
  const [closing, setClosing] = useState(false);
  const wheelAt = useRef(0);
  const n = images.length;
  const lastDir = useRef(0);
  const go = (d: number) => {
    lastDir.current = d;
    onIndex((index + d + n) % n);
  };
  const close = () => {
    setClosing(true);
    window.setTimeout(onClose, 160);
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const cur = images[index];
  return createPortal(
    <div
      className={`lightbox ${closing ? "is-closing" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={`Screenshot ${index + 1} of ${n}`}
      onClick={(e) => e.target === e.currentTarget && close()}
      onWheel={(e) => {
        // One step per wheel gesture, not one per notch.
        if (Date.now() - wheelAt.current < 350 || Math.abs(e.deltaY) < 10) return;
        wheelAt.current = Date.now();
        go(e.deltaY > 0 ? 1 : -1);
      }}
    >
      <button className="lightbox__close" onClick={close} aria-label="Close">
        <X size={20} />
      </button>
      <div className="lightbox__stage" onClick={(e) => e.target === e.currentTarget && close()}>
        <Crossfade url={cur.url} dir={lastDir.current} />
      </div>
      {n > 1 && (
        <>
          <button className="lightbox__nav lightbox__nav--prev" onClick={() => go(-1)} aria-label="Previous">
            <CaretLeft size={24} weight="bold" />
          </button>
          <button className="lightbox__nav lightbox__nav--next" onClick={() => go(1)} aria-label="Next">
            <CaretRight size={24} weight="bold" />
          </button>
          <div className="lightbox__count" aria-hidden="true">{index + 1} of {n}</div>
        </>
      )}
    </div>,
    document.body,
  );
}
