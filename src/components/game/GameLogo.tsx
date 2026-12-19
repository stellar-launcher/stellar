import { useState } from "react";
import { useCachedImage } from "./CachedImage";

/** Narrower than this (width ÷ height) is an app icon, not a title logo. */
const MIN_WORDMARK_RATIO = 1.4;

/** A game's title logo cropped to its pixels, falling back to its name as text; the name stays for screen readers. */
/** GTA VI's logo from its store page is square, yet it's the wordmark the hub shows too. */
export function squareLogo(game: { launchUri: string | null }) {
  return game.launchUri === "stellar://gta6/play";
}

export function GameLogo({
  url,
  title,
  className = "game-logo",
  textClassName,
  as: Tag = "div",
  id,
  minRatio = MIN_WORDMARK_RATIO,
}: {
  url: string | null | undefined;
  title: string;
  className?: string;
  textClassName?: string;
  as?: "h1" | "h2" | "div";
  id?: string;
  /** Lower it for logos that are known to be wordmarks even though they're nearly square. */
  minRatio?: number;
}) {
  const src = useCachedImage(url, "logo");
  // The verdict is stored with its image, since resetting it in an effect raced with instantly loaded images.
  const [check, setCheck] = useState<{ src: string; ok: boolean } | null>(null);
  const usable = src && check?.src === src ? check.ok : null;

  if (src && usable !== false) {
    return (
      <Tag id={id} className={className}>
        <img
          src={src}
          alt={title}
          draggable={false}
          // Hidden until we know it's a wide wordmark, so an icon never flashes up.
          style={usable ? undefined : { visibility: "hidden" }}
          onLoad={(e) => {
            const img = e.currentTarget;
            setCheck({ src, ok: img.naturalHeight > 0 && img.naturalWidth / img.naturalHeight >= minRatio });
          }}
          onError={() => setCheck({ src, ok: false })}
        />
      </Tag>
    );
  }
  if (src === undefined && url) {
    // Still loading: keep the space so the layout doesn't jump.
    return <Tag id={id} className={className} aria-label={title} />;
  }
  return (
    <Tag id={id} className={textClassName}>
      {title}
    </Tag>
  );
}
