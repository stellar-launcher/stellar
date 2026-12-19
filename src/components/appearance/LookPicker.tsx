import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { calmMotion } from "@/utils/motion";
import { Bell, ChevronLeft, ChevronRight, DiscordLogo, LifeBuoy, Minus, Play, Search, Settings, WindowMaximise, X } from "@/components/icons";
import { CachedImage } from "@/components/game/CachedImage";
import { GameLogo } from "@/components/game/GameLogo";
import { useVisibleGames } from "@/hooks/useData";
import { NAV } from "@/app/nav";
import { useSettings } from "@/stores/settings";
import mark from "@/assets/stellar-mark.svg";
import { withTransition } from "@/utils/viewTransition";
import type { Game } from "@/types";

/** The two looks Stellar has. Classic is the default. */
export type Look = "classic" | "cinematic";

const LOOKS: { id: Look; name: string; desc: string }[] = [
  { id: "classic", name: "Classic", desc: "A sidebar and rows of covers" },
  { id: "cinematic", name: "Cinematic", desc: "Full screen art like a TV app" },
];

/** The size the previews are drawn at before they're scaled down to fit, like a small window. */
const FRAME_W = 1280;
const FRAME_H = 800;
const SIDEBAR = ["home", "gta6", "library", "analytics", "downloads", "store"];

const reduced = () => calmMotion();

/** Your own games, most recently played first: the previews show your library, not stand ins. */
function useArt() {
  const { games } = useVisibleGames();
  return useMemo(() => {
    const ranked = games
      .filter((g) => g.coverUrl || g.heroUrl)
      .sort((a, b) => (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0) || b.addedAt - a.addedAt);
    const heroes = ranked.filter((g) => g.heroUrl).slice(0, 3);
    return { heroes: heroes.length ? heroes : ranked.slice(0, 1), covers: ranked.filter((g) => g.coverUrl).slice(0, 12) };
  }, [games]);
}

/** The look picker: Stellar in both looks side by side, small, cycling through your own games. */
export function LookPicker({ value, onChange, className = "" }: { value: Look; onChange: (v: Look) => void; className?: string }) {
  const art = useArt();
  const [turn, setTurn] = useState(0);
  const n = art.heroes.length;
  useEffect(() => {
    if (n < 2 || reduced()) return;
    const t = window.setInterval(() => !document.hidden && setTurn((x) => x + 1), 5200);
    return () => window.clearInterval(t);
  }, [n]);
  const game = n ? art.heroes[turn % n] : undefined;
  // Picking a look plays its preview again from the start, so you see it come together.
  const [plays, setPlays] = useState<Record<Look, number>>({ classic: 0, cinematic: 0 });
  const pick = (l: Look) => {
    if (l !== value) setPlays((p) => ({ ...p, [l]: p[l] + 1 }));
    onChange(l);
  };
  return (
    <div className={`looks ${className}`} role="radiogroup" aria-label="Look">
      {LOOKS.map((l) => (
        <button key={l.id} type="button" role="radio" aria-checked={value === l.id} className="look" onClick={() => pick(l.id)}>
          <span className="look__frame">
            <Frame key={plays[l.id]}>{l.id === "classic" ? <Classic game={game} covers={art.covers} heroes={art.heroes} /> : <Cinematic game={game} covers={art.covers} heroes={art.heroes} />}</Frame>
          </span>
          <span className="look__name">{l.name}</span>
          <span className="look__desc">{l.desc}</span>
        </button>
      ))}
    </div>
  );
}

/** The look picker bound to the setting. */
/** `fade`: the whole window crossfades to the new look. Off in the welcome, which covers the app. */
export function LookSetting({ className, fade = true }: { className?: string; fade?: boolean }) {
  const cinematic = useSettings((s) => s.s.cinematic);
  const set = useSettings((s) => s.set);
  // The whole window crossfades from one look to the other (motion.css), instead of jumping.
  const pick = (v: Look) => {
    if ((v === "cinematic") === cinematic) return;
    if (!fade) return set("cinematic", v === "cinematic");
    withTransition("look", () => {
      document.documentElement.dataset.cinematic = v === "cinematic" ? "on" : "off";
      set("cinematic", v === "cinematic");
    });
  };
  return <LookPicker className={className} value={cinematic ? "cinematic" : "classic"} onChange={pick} />;
}

/** Draws its children at window size and scales them down to the space it has. */
function Frame({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [k, setK] = useState(0.25);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => setK(el.clientWidth / FRAME_W);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <span ref={ref} className="lookpv" aria-hidden="true" style={{ "--k": k } as CSSProperties}>
      <span className="lookpv__screen" style={{ width: FRAME_W, height: FRAME_H }}>
        {children}
      </span>
    </span>
  );
}

/** A picture that cross-fades to the game shown, the old one staying underneath until covered. */
function Art({ game, kind }: { game?: Game; kind: "hero" | "cover" }) {
  const url = kind === "hero" ? (game?.heroUrl ?? game?.coverUrl) : game?.coverUrl;
  const [stack, setStack] = useState<string[]>(url ? [url] : []);
  useEffect(() => {
    if (url) setStack((s) => (s[s.length - 1] === url ? s : [...s.filter((x) => x !== url).slice(-1), url]));
  }, [url]);
  return (
    <span className="lookpv__art">
      {stack.map((u) => (
        <CachedImage key={u} url={u} alt="" />
      ))}
    </span>
  );
}

function WindowButtons() {
  return (
    <span className="lookpv__win">
      <Minus size={16} />
      <WindowMaximise size={14} />
      <X size={16} />
    </span>
  );
}

function SearchPill() {
  return (
    <span className="lookpv__search">
      <Search size={16} />
      <span>Search</span>
      <kbd>Ctrl K</kbd>
    </span>
  );
}

function Classic({ game, covers }: { game?: Game; covers: Game[]; heroes: Game[] }) {
  const next = covers.filter((g) => g.id !== game?.id);
  return (
    <span className="lookpv__classic">
      <span className="lookpv__bar">
        <img className="lookpv__mark" src={mark} alt="" />
        <ChevronLeft size={18} />
        <ChevronRight size={18} />
        <SearchPill />
        <Bell size={18} />
        <WindowButtons />
      </span>
      <span className="lookpv__side">
        {SIDEBAR.map((id, i) => {
          const n = NAV[id];
          return (
            <span key={id} className="lookpv__nav" data-on={i === 0 || undefined} style={{ "--i": i } as CSSProperties}>
              <n.icon size={18} />
              {n.label}
            </span>
          );
        })}
        <span className="lookpv__fill" />
        <span className="lookpv__nav">
          <DiscordLogo size={18} />
          Discord
        </span>
        <span className="lookpv__nav">
          <LifeBuoy size={18} />
          Support
        </span>
        <span className="lookpv__nav">
          <Settings size={18} />
          Settings
        </span>
      </span>
      <span className="lookpv__page">
        <span className="lookpv__h">Jump back in</span>
        <span className="lookpv__jump">
          <span className="lookpv__jump-art">
            <Art game={game} kind="hero" />
          </span>
          <span className="lookpv__panel">
            <span className="lookpv__game" key={game?.id}>
              <span className="lookpv__when">Played just now</span>
              <span className="lookpv__title">{game?.title ?? "Your games"}</span>
            </span>
            <span className="lookpv__playbtn">
              <Play size={16} weight="fill" /> Play
            </span>
            <span className="lookpv__thumbs">
              {/* Slots, not games: each slot's cover changes in place as the game shown moves on. */}
              {next.slice(0, 4).map((g, i) => (
                <span key={i} className="lookpv__thumb" style={{ "--i": i } as CSSProperties}>
                  <Art game={g} kind="cover" />
                </span>
              ))}
            </span>
          </span>
        </span>
        <span className="lookpv__h">Continue playing</span>
        <span className="lookpv__row">
          {Array.from({ length: 6 }, (_, i) => (
            <span key={i} className="lookpv__cover" style={{ "--i": i } as CSSProperties}>
              <Art game={covers[i]} kind="cover" />
            </span>
          ))}
        </span>
      </span>
    </span>
  );
}

function Cinematic({ game, covers, heroes }: { game?: Game; covers: Game[]; heroes: Game[] }) {
  // The shelf holds the games the preview turns through, then more of your covers.
  const shelf = [...heroes, ...covers.filter((g) => !heroes.some((h) => h.id === g.id))].slice(0, 6);
  return (
    <span className="lookpv__cine">
      <span className="lookpv__cine-art">
        <Art game={game} kind="hero" />
      </span>
      <span className="lookpv__cine-shade" />
      <span className="lookpv__cine-bar">
        <img className="lookpv__mark" src={mark} alt="" />
        <ChevronLeft size={18} />
        <ChevronRight size={18} />
        <SearchPill />
        <Bell size={18} />
        <WindowButtons />
      </span>
      <span className="lookpv__rail">
        {[...SIDEBAR, "settings"].map((id, i) => {
          const Icon = id === "settings" ? Settings : NAV[id].icon;
          return (
            <span key={id} className="lookpv__dot" data-on={i === 0 || undefined} style={{ "--i": i } as CSSProperties}>
              <Icon size={18} />
            </span>
          );
        })}
      </span>
      <span className="lookpv__cine-body">
        <span className="lookpv__cine-game" key={game?.id}>
          <span className="lookpv__when">Played just now</span>
          {game ? (
            <GameLogo url={game.logoUrl} title={game.title} className="lookpv__logo" textClassName="lookpv__logo-text" />
          ) : (
            <span className="lookpv__logo-text">Your games</span>
          )}
          <span className="lookpv__actions">
            <span className="lookpv__playbtn">
              <Play size={16} weight="fill" /> Play
            </span>
            <span className="lookpv__pill">Game page</span>
          </span>
        </span>
        <span className="lookpv__shelf">
          {shelf.map((g, i) => (
            <span key={g.id} className="lookpv__tile" data-on={g.id === game?.id || undefined} style={{ "--i": i } as CSSProperties}>
              <Art game={g} kind="cover" />
            </span>
          ))}
        </span>
      </span>
    </span>
  );
}
