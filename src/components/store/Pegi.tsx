import { api } from "@/services/api";
import pegi3 from "@/assets/pegi/pegi-3.svg";
import pegi7 from "@/assets/pegi/pegi-7.svg";
import pegi12 from "@/assets/pegi/pegi-12.svg";
import pegi16 from "@/assets/pegi/pegi-16.svg";
import pegi18 from "@/assets/pegi/pegi-18.svg";
import pegiParental from "@/assets/pegi/pegi-parental.svg";

/** Official PEGI rating icons (from Wikimedia Commons, public domain; PEGI is a trademark of PEGI S.A.). */
const ICON: Record<string, string> = { "3": pegi3, "7": pegi7, "12": pegi12, "16": pegi16, "18": pegi18, "!": pegiParental };

/** Where every PEGI badge leads: the rating definitions on the Global Ratings site. */
export const PEGI_INFO_URL = "https://globalratings.com/ratings-definitions/#pegi";

const LABEL: Record<string, string> = {
  "3": "PEGI 3",
  "7": "PEGI 7",
  "12": "PEGI 12",
  "16": "PEGI 16",
  "18": "PEGI 18",
  "!": "Parental Guidance Recommended",
};

/** The official PEGI age-rating icon. Opens the PEGI rating definitions. */
export function PegiBadge({ rating, size = 44 }: { rating: string; size?: number }) {
  const icon = ICON[rating];
  if (!icon) return null;
  return (
    <button
      type="button"
      className="pegi"
      style={{ width: size, height: Math.round(size * 1.22) }}
      onClick={() => api.openExternal(PEGI_INFO_URL)}
      aria-label={`${LABEL[rating] ?? `PEGI ${rating}`}. Opens the PEGI rating definitions in your browser`}
      data-tip="What PEGI ratings mean"
    >
      <img src={icon} alt="" draggable={false} />
    </button>
  );
}

/** A small age rating in a cover's top-right corner; not a button, so it can sit in a clickable cover. */
export function PegiMark({ rating, size = "sm" }: { rating: string | null | undefined; size?: "sm" | "lg" }) {
  const icon = rating ? ICON[rating] : undefined;
  if (!icon) return null;
  return (
    <span className={`pegi-mark pegi-mark--${size}`} data-tip={LABEL[rating!] ?? `PEGI ${rating}`}>
      <img src={icon} alt={LABEL[rating!] ?? `PEGI ${rating}`} draggable={false} />
    </span>
  );
}

/** Rating box: badge, rating name and content descriptors. */
export function PegiBox({ rating, descriptors }: { rating: string; descriptors: string[] }) {
  return (
    <div className="pegi-box">
      <PegiBadge rating={rating} />
      <div style={{ minWidth: 0 }}>
        <div className="pegi-box__title">{rating === "!" ? "Parental Guidance Recommended" : `PEGI ${rating}`}</div>
        {descriptors.length > 0 && <div className="pegi-box__desc">{descriptors.join(", ")}</div>}
      </div>
    </div>
  );
}
