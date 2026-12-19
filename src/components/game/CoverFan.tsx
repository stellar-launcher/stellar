import type { Game } from "@/types";
import { CachedImage } from "./CachedImage";

/** Three covers fanned like a hand of cards, for empty places such as Collections; it opens wider under the pointer. */
export function CoverFan({ games }: { games: Game[] }) {
  const three = games.filter((g) => g.coverUrl).slice(0, 3);
  if (three.length < 3) return null;
  return (
    <span className="cover-fan" aria-hidden="true">
      {three.map((g, i) => (
        <span key={g.id} className="cover-fan__card" style={{ ["--n" as string]: i - 1 }}>
          <CachedImage url={g.coverUrl} alt="" />
        </span>
      ))}
    </span>
  );
}
