import { useState } from "react";
import type { Game } from "@/types";
import { CachedImage } from "./CachedImage";
import { PlatformLogo } from "./PlatformLogo";

/** Portrait cover with a typographic fallback when no artwork is available. */
export function GameCover({ game, landscape }: { game: Game; landscape?: boolean }) {
  // Landscape tiles try the hero image first, then the cover; portrait tiles use the cover.
  const candidates = (landscape ? [game.heroUrl, game.coverUrl] : [game.coverUrl]).filter((u): u is string => !!u);
  const [failedUrls, setFailedUrls] = useState<string[]>([]);
  const url = candidates.find((u) => !failedUrls.includes(u)) ?? null;
  const failed = !url;
  return (
    <div className={`cover ${landscape ? "cover--landscape" : ""}`}>
      {failed && (
        <div className="cover__fallback" aria-hidden="true">
          <span className="cover__fallback-mono"><PlatformLogo platform={game.source} size={18} /></span>
          <span className="cover__fallback-title">{game.title}</span>
        </div>
      )}
      {url && <CachedImage key={url} url={url} alt="" onFail={() => setFailedUrls((f) => (f.includes(url) ? f : [...f, url]))} />}
    </div>
  );
}
