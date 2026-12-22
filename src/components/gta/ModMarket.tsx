// GTA VI hub: the mod market, listing Portwatch VI mods as cards. Install takes the creator's newest GitHub release.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { Fold } from "@/components/ui/Fold";
import { ArrowSquareOut, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, DownloadSimple, Heart, Info, PuzzlePiece, ShieldCheck, Trash } from "@/components/icons";
import { move } from "@/app/nav";
import { api } from "@/services/api";
import { useUi, type Toast } from "@/stores/ui";
import { IconButton, Switch } from "@/components/ui/Controls";
import { FillRow } from "@/components/ui/FillRow";
import { Chips } from "@/components/ui/Chips";
import { GlideImage } from "@/components/game/GlideImage";
import { useListMoves } from "@/utils/listMoves";
import { lean, unlean } from "@/utils/lean";
import { calmMotion } from "@/utils/motion";
import { slideIn } from "@/utils/viewTransition";
import { KINDS, KIND_ONE, kindOf } from "./modKinds";
import { artFor, paletteOf, requestArt } from "./modArt";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { Select } from "@/components/ui/Select";
import { CachedImage, preloadImage } from "@/components/game/CachedImage";
import { SkelRows } from "@/components/ui/Skeleton";
import { formatDate, relativeTime } from "@/utils/format";
import type { GtaHub, GtaModFolder, PwInstall, PwInstalled, PwMod } from "@/types";
import { gk, gotVersion, HubBack, pwUpdate, useGtaProgress, usePwLatest, useWorking, during, flipMod } from "./shared";
import { Notes } from "./Projects";

type Sort = "loved" | "new" | "updated";

const nameOf = (hub: GtaHub, id: string) =>
  id === "imported" ? "Imported" : id === "americas" ? "American's Launcher" : id === "found" ? "Found on this PC" : hub.projects.find((p) => p.id === id)?.name ?? id;

/** How a mod fares on builds sharing this mods folder: works if at least three in four reports say so. */
function fit(m: PwMod, builds: { id: string; name: string }[]) {
  const same = (a: string, b: string) => a.toLowerCase().replace(/[^a-z0-9]/g, "") === b.toLowerCase().replace(/[^a-z0-9]/g, "");
  const w = m.works.filter((x) => x.n > 0 && builds.some((b) => same(b.id, x.build) || same(b.name, x.name) || same(b.name, x.build)));
  if (!w.length) return null;
  const yes = w.reduce((a, x) => a + x.yes, 0);
  const n = w.reduce((a, x) => a + x.n, 0);
  return { works: yes / n >= 0.75, yes, n };
}

const byline = (m: PwMod) => (m.authors.length ? `by ${m.authors.slice(0, 2).join(" and ")}${m.authors.length > 2 ? ` and ${m.authors.length - 2} more` : ""}` : null);

type Tell = (t: Omit<Toast, "id">) => void;

/** Opens what a mod brought to open, and says so if Windows wouldn't. */
export function openMod(id: string, toast: Tell) {
  return api.gtaPortwatchOpen(id).catch((e) => toast({ title: "Couldn't open it", body: String((e as Error)?.message ?? e), tone: "danger" }));
}

/** What to say once an install is over, with the next step when there is one. */
export function installNews(m: { id: string; name: string; page?: string | null }, r: PwInstall, updated: boolean, toast: Tell = useUi.getState().toast): Omit<Toast, "id"> {
  const done = `Successfully ${updated ? "updated" : "installed"} ${m.name}`;
  const open = (label: string) => ({ label, run: () => void openMod(m.id, toast) });
  if (r.kind === "app") return { title: done, body: "It has its own launcher, so start it with Open", tone: "ok", action: open("Open") };
  if (r.kind === "files") return { title: `${m.name} is downloaded`, body: "This one goes in by hand and its folder says how", tone: "info", action: open("Open folder") };
  if (r.kind === "none") return { title: `${m.name} has no download right now`, body: "Its creator hasn't put one up", tone: "info", action: m.page ? { label: "See its page", run: () => void api.openExternal(m.page!) } : undefined };
  return { title: done, tone: "ok" };
}

/** Asks before adding VISE, the loader a mod needs. */
function ViseAsk({ mk }: { mk: Market }) {
  const name = mk.ask?.m.name ?? "";
  return (
    <ConfirmDialog
      open={!!mk.ask}
      title={`${name} needs VISE`}
      description={`VISE is a free loader that many mods run on. Stellar adds it to ${mk.ask?.build ?? "your build"} first and you can remove it any time`}
      confirmLabel="Add both"
      onCancel={mk.dismiss}
      onConfirm={() => mk.ask && mk.install(mk.ask.m, true)}
    />
  );
}

/** What a card and the mod's page share; the same object until it changes, so cards don't all redraw. */
function useMarket(hub: GtaHub, folder: GtaModFolder | undefined, onChange: () => void) {
  const toast = useUi((s) => s.toast);
  const qc = useQueryClient();
  const working = useWorking((s) => s.map);
  const navigate = useNavigate();
  const latest = usePwLatest(!!folder);
  const installed = useQuery({ queryKey: gk.communityInstalled, queryFn: api.gtaPortwatchInstalled, enabled: !!folder });
  const builds = (folder?.projects ?? []).map((id) => ({ id, name: nameOf(hub, id) }));
  const mine = (id: string) => (folder ? installed.data?.find((x) => x.id === id && x.dir === folder.dir && x.present) : undefined);
  /** The version an installed mod can be updated to. */
  const update = (id: string) => pwUpdate(mine(id), latest);
  const [ask, setAsk] = useState<{ m: PwMod; build: string | null } | null>(null);
  const install = (m: PwMod, vise = false) => {
    // No build to put it in yet: the builds page is where that starts.
    if (!folder) {
      navigate("/gta6/builds");
      return;
    }
    setAsk(null);
    // "Installing" until the list knows about it, so the button never offers it again in between.
    void during(`mod:pw:${m.id}`, "Installing", () =>
      api
        .gtaPortwatchInstall(m.id, folder.dir, vise)
        .then(async (r) => {
          if (r.kind === "vise") return setAsk({ m, build: r.build });
          toast(installNews(m, r, !!mine(m.id)));
          gotVersion(qc, m.id, r);
          onChange();
          await installed.refetch();
        })
        .catch((e) => toast({ title: `Couldn't get ${m.name}`, body: String((e as Error)?.message ?? e), tone: "danger" })),
    );
  };
  /** Its own launcher or setup, or the folder of one that goes in by hand. */
  const open = (m: PwMod) => openMod(m.id, toast);
  /** On or off: everything the mod put in the folder moves together. */
  const toggle = (m: PwMod, on: boolean) => {
    if (!folder) return;
    const x = mine(m.id);
    if (!x) return;
    void flipMod(qc, x, on)
      .then(() => {
        onChange();
        void installed.refetch();
      })
      .catch((e) => toast({ title: `Couldn't turn ${m.name} ${on ? "on" : "off"}`, body: String((e as Error)?.message ?? e), tone: "danger" }));
  };
  const remove = (m: PwMod) => {
    if (!folder) return;
    api
      .gtaPortwatchRemove(m.id, folder.dir)
      .then(() => {
        toast({ title: `${m.name} removed`, tone: "ok" });
        onChange();
        void installed.refetch();
      })
      .catch((e) => toast({ title: `Couldn't remove ${m.name}`, body: String((e as Error)?.message ?? e), tone: "danger" }));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => ({ builds, mine, update, latest, install, open, toggle, remove, working, ready: !!folder, ask, dismiss: () => setAsk(null) }), [hub, folder, installed.data, latest, working, ask]);
}
type Market = ReturnType<typeof useMarket>;

/** The mod's one action (Install, Update, Installed or Get it), in a slot that glides to each width. */
function Action(props: { m: PwMod; mk: Market; size?: "sm" | "md" | "lg" }) {
  return (
    <span className="gaction-slot" data-morph>
      <ActionButton {...props} />
    </span>
  );
}

function ActionButton({ m, mk, size = "sm" }: { m: PwMod; mk: Market; size?: "sm" | "md" | "lg" }) {
  const got = mk.mine(m.id);
  const newer = !!mk.update(m.id);
  const cls = `btn ${size === "sm" ? "btn--sm " : size === "lg" ? "btn--lg " : ""}`;
  // On a mod's own page Open stands beside this, so only cards show it here.
  if (got && got.kind !== "mod" && got.kind !== "vise" && (!newer || size !== "sm"))
    return size === "sm" ? <OpenButton m={m} mk={mk} kind={got.kind} className={cls} /> : newer ? <InstallButton m={m} mk={mk} size={size} cls={`${cls}btn--ghost`} label="Update" /> : null;
  if (got && !newer) return <span className="mm-done">{got.enabled ? "Installed" : "Installed, off"}</span>;
  if (!m.github)
    return m.page ? (
      <button className={`${cls}btn--ghost`} onClick={(e) => { e.stopPropagation(); void api.openExternal(m.page!); }}>
        {size !== "sm" && <ArrowSquareOut size={14} />} Get it
      </button>
    ) : null;
  if (!mk.ready)
    return (
      <button className={`${cls}btn--ghost`} title="Install a GTA VI build first" onClick={(e) => { e.stopPropagation(); mk.install(m); }}>
        Needs a build
      </button>
    );
  return <InstallButton m={m} mk={mk} size={size} cls={`${cls}${size === "sm" ? "" : "btn--primary"}`} label={newer ? "Update" : "Install"} />;
}

function InstallButton({ m, mk, size, cls, label }: { m: PwMod; mk: Market; size: "sm" | "md" | "lg"; cls: string; label: string }) {
  if (mk.working[`mod:pw:${m.id}`]) return <ModBusy id={`mod:pw:${m.id}`} className={`btn ${size === "sm" ? "btn--sm " : size === "lg" ? "btn--lg " : ""}`} />;
  return (
    <button className={cls} onClick={(e) => { e.stopPropagation(); mk.install(m); }}>
      {size !== "sm" && <DownloadSimple size={14} weight="bold" />} {label}
    </button>
  );
}

/** Starts a mod that has its own launcher, or opens the folder of one that goes in by hand. */
function OpenButton({ m, mk, kind, className }: { m: PwMod; mk: Market; kind: PwInstalled["kind"]; className: string }) {
  return (
    <button className={className} onClick={(e) => { e.stopPropagation(); void mk.open(m); }}>
      {kind === "files" ? "Open folder" : "Open"}
    </button>
  );
}

/** Multiplayer mods whose servers are under the hub's Multiplayer tab. */
const JOINED_HERE = new Set(["fastermp", "sixm-sixm-win", "revivedmp"]);

/** How to use an installed mod, in a line or two, where pressing its switch or Play isn't all there is to it. */
export function howToUse(id: string, kind: PwInstalled["kind"], multiplayer: boolean, gameOpen: boolean): string[] {
  if (id === "fastermp" && kind === "mod") return ["Join a server under Multiplayer and it's only in the game for that. Switched on here, it's in the game every time you press Play"];
  if (kind === "app" && multiplayer)
    return [
      gameOpen ? "GTA VI is open without it, so close the game first" : "It has its own launcher that starts the game",
      "Press Open, join a server there and it starts GTA VI for you. Play in Stellar starts the normal game",
    ];
  if (kind === "app") return ["It's an app of its own, so press Open to use it. It doesn't show up inside the game by itself"];
  if (kind === "files") return ["This one goes in by hand. Open folder has its files and usually a guide that says where they go"];
  if (kind === "vise") return ["Other mods run on this one. It does nothing by itself, so just leave it in"];
  return gameOpen ? ["GTA VI is open, so this counts from the next time you start it"] : [];
}

/** What removing a mod does, which depends on what it is. */
export function removeNote(kind: PwInstalled["kind"]) {
  if (kind === "app") return "Stellar deletes its copy. Anything it installed itself is removed in Windows' own settings";
  if (kind === "files") return "Stellar deletes its copy. Files you put in place by hand stay";
  if (kind === "vise") return "Mods that run on it stop working until you add it again";
  return "Every file it brought goes. Turn it off instead to keep it";
}

/** A mod on its way in: a button that fills as it downloads. */
export function ModBusy({ id, className = "btn btn--sm " }: { id: string; className?: string }) {
  const prog = useGtaProgress((s) => s.map[id]);
  const pct = prog?.stage === "download" && prog.total > 0 ? Math.min(100, (prog.received / prog.total) * 100) : null;
  const verb = !prog || prog.stage === "download" ? "Downloading" : prog.stage === "verify" ? "Checking" : "Installing";
  const shown = verb === "Downloading" && pct !== null ? `${Math.floor(pct)}%` : null;
  const text = shown ? `${verb} ${shown}` : verb;
  return (
    <span className={`${className}gprogbtn`} role="progressbar" aria-label={text} aria-valuenow={pct ?? undefined} aria-valuemin={0} aria-valuemax={100} data-indeterminate={pct === null || undefined} onClick={(e) => e.stopPropagation()}>
      <span className="gprogbtn__fill" style={pct !== null ? { translate: `${pct - 100}% 0` } : undefined} aria-hidden="true" />
      <span className="gprogbtn__text">
        {verb}
        {shown && ` ${shown}`}
      </span>
    </span>
  );
}

/** How wide pictures are kept: creators' originals run to 4 megapixels, far more than a card shows. */
const ART_PX = 640;
const ICON_PX = 160;
const STAGE_PX = 1600;

/** Pictures start loading this far before they scroll into view. */
const AHEAD = 700;
const near = new Map<Element, () => void>();
let watcher: IntersectionObserver | null = null;

/** Calls `then` once the element comes near the view; returns a way to stop waiting. */
function whenNear(el: Element, then: () => void): () => void {
  watcher ??= new IntersectionObserver(
    (seen) => {
      for (const s of seen) {
        if (!s.isIntersecting) continue;
        const go = near.get(s.target);
        near.delete(s.target);
        watcher!.unobserve(s.target);
        go?.();
      }
    },
    { root: document.getElementById("main"), rootMargin: `${AHEAD}px 0px` },
  );
  near.set(el, then);
  watcher.observe(el);
  return () => {
    near.delete(el);
    watcher?.unobserve(el);
  };
}

/** Mods whose art was loaded once, so coming back shows it at once. */
const met = new Set<string>();

/** Gets a mod's art ready before its card is drawn. */
function warm(m: PwMod) {
  met.add(m.id);
  if (m.banner) return preloadImage(m.banner, ART_PX);
  requestArt(m.name, () => {});
  if (m.icon) preloadImage(m.icon, ICON_PX);
}

/** The mod's art: its banner, else a picture painted from its name (modArt); loaded as it nears the view. */
function Art({ m }: { m: PwMod }) {
  const box = useRef<HTMLSpanElement>(null);
  const [load, setLoad] = useState(() => met.has(m.id));
  useEffect(() => {
    if (load || !box.current) return;
    return whenNear(box.current, () => {
      met.add(m.id);
      setLoad(true);
    });
  }, [load, m.id]);
  const [broken, setBroken] = useState(false);
  const bare = !m.banner || broken;
  const [art, setArt] = useState<string | null>(() => (bare ? artFor(m.name) : null));
  // Art already painted shows at once; only art painted after the card appeared fades in.
  const [late] = useState(() => !art);
  useEffect(() => (bare && load ? requestArt(m.name, setArt) : undefined), [bare, load, m.name]);
  return (
    <span ref={box} className="mm-card__art" style={bare ? { background: paletteOf(m.name)[0] } : undefined} aria-hidden="true">
      {load && !bare && <CachedImage url={m.banner!} alt="" thumb={ART_PX} onFail={() => setBroken(true)} />}
      {bare && art && <img src={art} alt="" draggable={false} data-late={late || undefined} />}
      {bare &&
        (m.icon && load ? (
          <span className="mm-card__mark"><CachedImage url={m.icon} alt="" thumb={ICON_PX} /></span>
        ) : (
          <span className="mm-card__letter">{m.name.trim().charAt(0).toUpperCase()}</span>
        ))}
    </span>
  );
}

function Icon({ m }: { m: PwMod }) {
  return m.icon ? (
    <span className="mm-icon"><CachedImage url={m.icon} alt="" thumb={ICON_PX} /></span>
  ) : (
    <span className="mm-icon mm-icon--letter" aria-hidden="true">{m.name.trim().charAt(0).toUpperCase()}</span>
  );
}

function Works({ m, mk }: { m: PwMod; mk: Market }) {
  const f = fit(m, mk.builds);
  if (!f) return null;
  return (
    <span className={`mm-works ${f.works ? "is-ok" : "is-mixed"}`} title={`${f.yes} of ${f.n} people say it works on ${mk.builds.map((b) => b.name).join(", ")}`}>
      {f.works ? `Works on ${mk.builds[0].name}` : "Mixed reports"}
    </span>
  );
}

// ------------------------------------------------------------------ the market

/** A mod as a card, open like the store's: its art, name and action, what it does, then likes and how it runs here. */
const ModCard = memo(function ModCard({ m, mk, onOpen }: { m: PwMod; mk: Market; onOpen: (m: PwMod) => void }) {
  const got = mk.mine(m.id);
  const runs = fit(m, mk.builds);
  return (
    <article className="mm-card" data-move-key={m.id} tabIndex={0} onClick={() => onOpen(m)} onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && onOpen(m)} aria-label={m.name}>
      <span className="mm-card__media" onPointerMove={lean} onPointerLeave={unlean}>
        <Art m={m} />
      </span>
      <div className="mm-card__head">
        <div className="mm-card__title">
          <span>{m.name}</span>
          {m.verified && <ShieldCheck size={14} className="mm-verified" aria-label="Verified creator" />}
        </div>
        <Action m={m} mk={mk} />
      </div>
      <p className="mm-card__sum">{m.summary}</p>
      <div className="mm-meta">
        <span className="mm-likes"><Heart size={13} weight="fill" /> {m.likes}</span>
        <span>{KIND_ONE[kindOf(m)] ?? m.category}</span>
        {runs ? <Works m={m} mk={mk} /> : got || !m.updated ? null : <span className="mm-card__when">{relativeTime(m.updated)}</span>}
      </div>
    </article>
  );
});

/** Featured mods, one at a time; advances by itself while in view, unless the pointer is over it. */
function Featured({ items, mk, onOpen }: { items: PwMod[]; mk: Market; onOpen: (m: PwMod) => void }) {
  const [i, setI] = useState(0);
  const [hover, setHover] = useState(false);
  const [away, setAway] = useState(false);
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!box.current) return;
    const io = new IntersectionObserver(([e]) => setAway(!e.isIntersecting));
    io.observe(box.current);
    return () => io.disconnect();
  }, []);
  const still = hover || away;
  const cur = Math.min(i, items.length - 1);
  const m = items[cur];
  useEffect(() => {
    if (still || items.length < 2) return;
    const t = setTimeout(() => setI((x) => (Math.min(x, items.length - 1) + 1) % items.length), 9000);
    return () => clearTimeout(t);
  }, [i, still, items.length]);
  if (!m) return null;
  return (
    <section ref={box} className="mm-feat" aria-label="Most loved" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <div className="mm-feat__stage" onClick={() => onOpen(m)}>
        <GlideImage id={m.id} url={m.banner} thumb={STAGE_PX} />
        <div className="mm-feat__shade" />
        <div className="mm-feat__body gfade" key={m.id}>
          <span className="mm-feat__eyebrow">{KIND_ONE[kindOf(m)] ?? m.category}{m.verified ? ", verified creator" : ""}</span>
          <h2 className="mm-feat__title">{m.name}</h2>
          {m.summary && <p className="mm-feat__desc">{m.summary}</p>}
          <div className="mm-feat__actions" onClick={(e) => e.stopPropagation()}>
            {!mk.mine(m.id) || mk.update(m.id) ? <Action m={m} mk={mk} size="md" /> : <span className="mm-card__flag">Installed</span>}
            <button className="btn btn--ghost mm-feat__more" onClick={() => onOpen(m)}>See more</button>
            <span className="mm-meta mm-feat__meta">
              {byline(m) && <span>{byline(m)}</span>}
              <span className="mm-likes"><Heart size={13} weight="fill" /> {m.likes}</span>
            </span>
          </div>
        </div>
      </div>
      <ol className="mm-feat__list" aria-label="Most loved mods">
        {items.map((x, n) => (
          <li key={x.id}>
            <button className={`mm-feat__pick ${n === cur ? "is-active" : ""}`} aria-current={n === cur} onClick={() => setI(n)}>
              <Icon m={x} />
              <span className="mm-feat__pick-title">{x.name}</span>
              {n === cur && !still && items.length > 1 && <span className="mm-feat__progress" key={`${n}-${i}`} aria-hidden="true" />}
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** One row of mods under a title, as many as fit the window, like the store's rows. */
function Shelf({ title, items, mk, onOpen, onAll }: { title: string; items: PwMod[]; mk: Market; onOpen: (m: PwMod) => void; onAll: () => void }) {
  return (
    <section className="mm-shelf" aria-label={title}>
      <div className="mm-shelf__head">
        <h3 className="mm-shelf__title">{title}</h3>
        <button className="linklike mm-shelf__all" onClick={onAll}>See all</button>
      </div>
      <FillRow items={items} minItem={CARD_MIN} gap={CARD_GAP} className="mm-row" render={(m) => <ModCard key={m.id} m={m} mk={mk} onOpen={onOpen} />} label={title} />
    </section>
  );
}

/** The most a row can need, on a very wide window. */
const SHELF = 8;
const CARD_MIN = 260;
const CARD_GAP = 24;

const t = (v: number | null) => v ?? 0;
const byLikes = (a: PwMod, b: PwMod) => b.likes - a.likes || a.name.localeCompare(b.name);
const ORDERS: Record<Sort, (a: PwMod, b: PwMod) => number> = {
  loved: byLikes,
  new: (a, b) => t(b.listed) - t(a.listed),
  updated: (a, b) => t(b.updated) - t(a.updated),
};

/** Cards drawn at first, and how many more each time the end of the list comes near. */
const STEP = 24;

/** Shows a long list a step at a time, adding more before its end scrolls into view. */
function useGrowing(key: string, total: number, end: RefObject<HTMLElement | null>) {
  const [grown, setGrown] = useState(() => marketKeep.grown);
  const count = grown.key === key ? grown.n : STEP;
  useEffect(() => {
    marketKeep.grown = { key, n: count };
    if (count >= total || !end.current) return;
    const el = end.current;
    let stop = () => {};
    // A list that just opened slides in first; more cards in the middle of that would cost it a frame.
    const t = window.setTimeout(() => (stop = whenNear(el, () => setGrown({ key, n: count + STEP }))), count === STEP ? 450 : 0);
    return () => {
      window.clearTimeout(t);
      stop();
    };
  }, [key, count, total, end]);
  return count;
}

/** Where the kinds' row rests when a switch starts from further down, clear of the title bar. */
const BAR_TOP = 84;

/** Changes a list like the app's tabs: the old one slips out, the new one slides in from `sideOf` (0 rises). */
function useSwap<T>(want: T, body: RefObject<HTMLElement | null>, sideOf: (to: T, from: T) => number) {
  const [view, setView] = useState(want);
  const side = useRef(0);
  const out = useRef<Animation | null>(null);
  const into = useRef<(Animation | null)[]>([]);
  const last = useRef(view);
  /** Keeps the page long enough that the row of kinds stays where it was clicked. */
  const hold = () => {
    const el = body.current;
    const main = document.getElementById("main");
    if (el && main) el.style.minHeight = `${Math.ceil(main.getBoundingClientRect().bottom - el.getBoundingClientRect().top)}px`;
  };
  useLayoutEffect(() => {
    const el = body.current;
    if (want === view || !el) {
      out.current?.cancel();
      return;
    }
    side.current = sideOf(want, view);
    hold();
    if (calmMotion()) return setView(() => want);
    const { opacity } = getComputedStyle(el);
    out.current?.cancel();
    out.current = el.animate([{ opacity }, { opacity: 0 }], { duration: 90, easing: "ease-out", fill: "forwards" });
    const t = window.setTimeout(() => setView(() => want), 90);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want]);
  useLayoutEffect(() => {
    if (last.current === view) return;
    last.current = view;
    const el = body.current;
    const main = document.getElementById("main");
    if (!el || !main) return;
    // Opened from a row further down ("See all"): the new list starts at its top.
    const bar = document.querySelector(".mm-bar ~ .mm-body") === el ? el.previousElementSibling?.getBoundingClientRect().top : undefined;
    const over = bar === undefined ? 0 : bar - main.getBoundingClientRect().top - BAR_TOP;
    if (over < 0) main.scrollTop += over;
    hold();
    out.current?.cancel();
    into.current.forEach((a) => a?.cancel());
    if (calmMotion()) return;
    into.current = [
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "ease-out" }),
      slideIn(el, side.current ? { x: side.current * 36, y: 0 } : { x: 0, y: 12 }, { duration: 420, prop: "offset" }),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);
  return view;
}

const marketKeep: { cat: string; sort: Sort; grown: { key: string; n: number }; y: number } = { cat: "all", sort: "loved", grown: { key: "", n: STEP }, y: 0 };

export function ModMarket({ hub, folder, q, term, onChange, onOpen }: { hub: GtaHub; folder?: GtaModFolder; q: UseQueryResult<PwMod[]>; term: string; onChange: () => void; onOpen: (id: string) => void }) {
  const mk = useMarket(hub, folder, onChange);
  // The kind and order picked stay while a mod's page is open, so Back lands on the same list.
  const [pick, setPick] = useState<string>(() => marketKeep.cat);
  const [sortPick, setSortState] = useState<Sort>(() => marketKeep.sort);
  const setCat = (v: string) => {
    marketKeep.cat = v;
    setPick(v);
  };
  const setSort = (v: Sort) => {
    marketKeep.sort = v;
    setSortState(v);
  };
  const [onlyFits, setFits] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const every = useRef<HTMLElement>(null);
  const open = useRef(onOpen);
  open.current = onOpen;
  const searching = useRef(false);
  searching.current = !!term;
  const setOpen = useCallback((m: PwMod) => {
    marketKeep.y = searching.current ? 0 : (document.getElementById("main")?.scrollTop ?? 0);
    open.current(m.id);
  }, []);
  // Back from a mod's page: the list opens where it was left.
  useLayoutEffect(() => {
    if (/^\/gta6\/mods\/./.test(move.last)) move.restore = marketKeep.y;
  }, []);
  const all = useMemo(() => q.data ?? [], [q.data]);
  const kinds = useMemo(() => new Map(all.map((m) => [m.id, kindOf(m)])), [all]);
  const kind = (m: PwMod) => kinds.get(m.id) ?? "other";

  const cats = useMemo(() => {
    const n = new Map<string, number>();
    for (const k of kinds.values()) n.set(k, (n.get(k) ?? 0) + 1);
    return Object.keys(KINDS).filter((c) => n.get(c)).map((c) => ({ id: c, n: n.get(c)! }));
  }, [kinds]);

  // The chosen chip lights up at once; what's listed follows as the old list slips out.
  const order = ["all", ...cats.map((c) => c.id)];
  const view = useSwap(`${pick}|${onlyFits}`, body, (to, from) => Math.sign(order.indexOf(to.split("|")[0]) - order.indexOf(from.split("|")[0])));
  const cat = view.split("|")[0];
  const fits = view.endsWith("|true");
  const sort = useSwap(sortPick, grid, () => 0);
  /** The first cards of a kind in an order, made ready while the pointer is on what would show them. */
  const ready = (id: string, by: Sort = sort) => {
    const list = all.filter((m) => id === "all" || kind(m) === id).sort(ORDERS[by]);
    list.slice(0, 15).forEach(warm);
  };

  const shown = useMemo(() => {
    const list = all.filter(
      (m) =>
        (cat === "all" || kind(m) === cat) &&
        (!term || `${m.name} ${m.summary} ${m.authors.join(" ")} ${m.category} ${KINDS[kind(m)] ?? ""}`.toLowerCase().includes(term)) &&
        (!fits || fit(m, mk.builds)?.works),
    );
    return list.sort(ORDERS[sort]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, kinds, cat, term, fits, sort, mk.builds]);
  // As you type a search, the cards that stay glide to their new places.
  const listKey = `${cat}|${term}|${fits}|${sort}`;
  const count = useGrowing(listKey, shown.length, end);
  useListMoves(grid, [term, all.length]);

  // The front page: featured mods, then rows of new, updated and vehicle mods, then every mod.
  const front = cat === "all" && !term && !fits;
  // Featured mods stay above the kinds; only a search or "Works on" hides them.
  const featured = !term && !fits ? [...all].filter((m) => m.banner).sort(byLikes).slice(0, 5) : [];
  const fresh = [...all].sort((a, b) => t(b.listed) - t(a.listed)).slice(0, SHELF);
  /** Sorts every mod that way and brings the list up. */
  const seeAll = (by: Sort) => {
    setSort(by);
    every.current?.scrollIntoView({ block: "start", behavior: calmMotion() ? "auto" : "smooth" });
  };
  const shelves = front
    ? [
        { title: "New on Portwatch", items: fresh, all: () => seeAll("new") },
        // Not the ones just shown as new, or both rows would be the same.
        { title: "Recently updated", items: all.filter((m) => m.updated && !fresh.includes(m)).sort((a, b) => t(b.updated) - t(a.updated)).slice(0, SHELF), all: () => seeAll("updated") },
        { title: "Vehicles", items: all.filter((m) => kind(m) === "vehicles").sort(byLikes).slice(0, SHELF), all: () => setCat("vehicles") },
      ].filter((x) => x.items.length >= 3)
    : [];

  if (q.isLoading) return <SkelRows count={6} thumb="square" label="Loading the mod market" />;
  if (q.isError)
    return (
      <div className="mm-empty">
        <PuzzlePiece size={22} />
        <p>Couldn't reach Portwatch</p>
        <button className="btn btn--sm" onClick={() => q.refetch()}>Try again</button>
      </div>
    );

  return (
    <div className="mm">
      {featured.length > 0 && <Featured items={featured} mk={mk} onOpen={setOpen} />}

      <div className="mm-bar">
        <Chips label="Kind" value={pick} onChange={setCat} onPoint={(id) => ready(id)} options={[{ value: "all", label: "All", n: all.length }, ...cats.map((c) => ({ value: c.id, label: KINDS[c.id], n: c.n }))]} />
        <span className="gbar__spacer" />
        {mk.builds.length > 0 && (
          <button className="chip" aria-pressed={onlyFits} onClick={() => setFits((v) => !v)}>Works on {mk.builds.map((b) => b.name).join(", ")}</button>
        )}
      </div>

      <div ref={body} className="mm-body">
      <div className={`mm-view ${term ? "gswap" : ""}`} key={`${view}|${!!term}`}>
      {shelves.map((x) => (
        <Shelf key={x.title} title={x.title} items={x.items} mk={mk} onOpen={setOpen} onAll={x.all} />
      ))}

      <section ref={every} className="mm-all" aria-label={front ? "Every mod" : KINDS[cat] ?? "Mods"}>
        <div className="mm-shelf__head">
          <h3 className="mm-shelf__title">
            {term ? `Mods matching “${term}”` : front ? "Every mod" : KINDS[cat]}
            <span className="mm-shelf__count">{shown.length}</span>
          </h3>
          <span className="gbar__spacer" />
          <span onPointerEnter={() => (Object.keys(ORDERS) as Sort[]).forEach((by) => ready(cat, by))}>
          <Select value={sortPick} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort" className="input mm-sort">
            <option value="loved">Most loved</option>
            <option value="new">Newest</option>
            <option value="updated">Recently updated</option>
          </Select>
          </span>
        </div>
        {shown.length === 0 ? (
          <p className="gnone gswap" key="none">{term ? `No mods match “${term}”` : fits ? "No reports for this build yet" : "Nothing here yet"}</p>
        ) : (
          <div ref={grid} className="mm-grid">
            {shown.slice(0, count).map((m) => (
              <ModCard key={m.id} m={m} mk={mk} onOpen={setOpen} />
            ))}
          </div>
        )}
        <div ref={end} aria-hidden="true" />
      </section>
      </div>
      </div>

      <ViseAsk mk={mk} />
      <p className="gfoot">
        Listed by the community on{" "}
        <button className="linklike" onClick={() => void api.openExternal("https://portwatch-vi.xyz/mods/")}>Portwatch VI</button>. Downloads come from each creator’s own releases
      </p>
    </div>
  );
}

// ------------------------------------------------------------------ a mod, close up

/** The mods folder a mod goes into: the one of the build Play starts, or the first. */
function useModFolders(hub: GtaHub) {
  const q = useQuery({ queryKey: gk.mods, queryFn: api.gtaMods });
  const folders = q.data ?? [];
  const current = hub.projects.find((p) => p.id === hub.settings.defaultProject);
  const preferred = folders.find((f) => current && f.projects.includes(current.id)) ?? folders[0];
  return { folders, preferred };
}

/** A mod close up: a panel over the market that fades in and out in place. */

function useMod(id: string) {
  const list = useQuery({ queryKey: gk.community, queryFn: () => api.gtaPortwatchMods(false), staleTime: 30 * 60_000 });
  const m = list.data?.find((x) => x.id === id);
  return { m, loading: list.isLoading };
}

/** A mod's own page, opened from the market (/gta6/mods/<id>). */
export function ModPage({ hub, id }: { hub: GtaHub; id: string }) {
  const { m, loading } = useMod(id);
  return (
    <article className="mmp" aria-labelledby="mmp-title">
      <HubBack to="/gta6/mods" label="Back to mods" />
      {loading ? (
        <SkelRows count={4} thumb="square" label="Loading the mod" />
      ) : !m ? (
        <p className="gnone">
          That mod isn't listed any more <Link to="/gta6/mods">Back to mods</Link>
        </p>
      ) : (
        <>
          <header className="mmp__head">
            <Icon m={m} />
            <div className="mmp__names">
              <h1 className="mmp__title" id="mmp-title">
                {m.name}
                {m.verified && <ShieldCheck size={18} className="mm-verified" aria-label="Verified creator" />}
              </h1>
              <div className="mmd__by">
                {[byline(m), KIND_ONE[kindOf(m)] ?? m.category, m.licence].filter(Boolean).map((t) => (
                  <span key={t}>{t}</span>
                ))}
              </div>
            </div>
          </header>
          <SheetBody hub={hub} id={id} />
        </>
      )}
    </article>
  );
}

function SheetBody({ hub, id }: { hub: GtaHub; id: string }) {
  const qc = useQueryClient();
  const { m, loading } = useMod(id);
  const { folders, preferred } = useModFolders(hub);
  const [dirPick, setDirPick] = useState<string | null>(null);
  const folder = folders.find((f) => f.dir === dirPick) ?? preferred;
  const reload = () => {
    qc.invalidateQueries({ queryKey: gk.mods });
    qc.invalidateQueries({ queryKey: gk.communityInstalled });
  };
  const mk = useMarket(hub, folder, reload);
  const [shot, setShot] = useState<number | null>(null);
  const [versions, setVersions] = useState(false);
  const [removing, setRemoving] = useState(false);

  if (loading) return <SkelRows count={4} thumb="square" label="Loading the mod" />;
  if (!m) return <p className="gnone">That mod isn't listed any more</p>;

  const got = mk.mine(m.id);
  const how = got ? howToUse(m.id, got.kind, kindOf(m) === "multiplayer", hub.projects.some((p) => p.running)) : [];
  const f = fit(m, mk.builds);
  const reports = m.works.filter((w) => w.n > 0).sort((a, b) => b.n - a.n);
  const tried = reports.reduce((a, w) => a + w.n, 0);
  const yes = reports.reduce((a, w) => a + w.yes, 0);
  const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, "");
  const mineBuild = (name: string, build: string) => mk.builds.some((b) => [b.id, b.name].some((x) => norm(x) === norm(name) || norm(x) === norm(build)));
  const nameOfBuild = (b: string) => b.replace(/(^|[-_ ])([a-z])/g, (_, p, c) => p + c.toUpperCase());
  const shots = [...(m.banner ? [m.banner] : []), ...m.gallery.filter((u) => u !== m.banner)];

  return (
    <div className="mmd">
      <div className="mmd__actions">
        {got && (got.kind === "app" || got.kind === "files") && <OpenButton m={m} mk={mk} kind={got.kind} className="btn btn--primary" />}
        {got?.kind === "mod" && (
          <div className="mm-here">
            <Switch checked={got.enabled} label={`${m.name} ${got.enabled ? "on" : "off"}`} onChange={(v) => mk.toggle(m, v)} />
            <div className="mm-here__text">
              <b>{got.enabled ? "On" : "Off"}</b>
              <span>{got.version}</span>
            </div>
          </div>
        )}
        {(!got || mk.update(m.id)) && <Action m={m} mk={mk} size="md" />}
        {got && (
          <button className="btn btn--ghost" onClick={() => setRemoving(true)}>
            <Trash size={15} /> Remove
          </button>
        )}
        {folders.length > 1 && (
          <Select value={folder?.dir ?? ""} onChange={(e) => setDirPick(e.target.value)} aria-label="Which build" className="input mmd__into">
            {folders.map((x) => (
              <option key={x.dir} value={x.dir}>For {x.projects.map((p) => hub.projects.find((h) => h.id === p)?.name ?? p).join(", ")}</option>
            ))}
          </Select>
        )}
        <span className="gbar__spacer" />
        {m.page && (
          <button className="btn btn--ghost" onClick={() => void api.openExternal(m.page!)}>
            <ArrowSquareOut size={15} /> Its page
          </button>
        )}
      </div>

      {how.length > 0 && (
        <div className="mmd__how" role="note">
          <Info size={18} aria-hidden="true" />
          <div>
            {how.map((line) => (
              <p key={line}>{line}</p>
            ))}
            {JOINED_HERE.has(m.id) && <Link to="/gta6/multiplayer">Open Multiplayer</Link>}
          </div>
        </div>
      )}

      {!mk.ready && (
        <div className="callout" role="status">
          <PuzzlePiece size={16} /> Install a build that loads mods to add this one <Link to="/gta6/builds">Browse builds</Link>
        </div>
      )}

      <div className="mmd__cols">
        <div className="mmd__main">
          {m.summary && <p className="mmd__sum">{m.summary}</p>}
          {shots.length > 0 && (
            <ul className="mmp__shots" aria-label="Screenshots">
              {shots.slice(0, 8).map((u, i) => (
                <li key={u}>
                  <button onClick={() => setShot(i)} aria-label={`Screenshot ${i + 1} of ${shots.length}, show it large`}>
                    <CachedImage url={u} alt="" thumb={ART_PX} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <section className="mmd__sec">
            <h3 className="mmd__h">About</h3>
            {m.body.trim() ? <Notes text={m.body} /> : <p className="gprose">{m.summary}</p>}
          </section>
        </div>

        <aside className="mmd__side">
          <dl className="mmd__facts">
            <div>
              <dt>Likes</dt>
              <dd className="mm-likes"><Heart size={14} weight="fill" /> {m.likes}</dd>
            </div>
            <div>
              <dt>{f ? `On ${mk.builds[0].name}` : "Works"}</dt>
              <dd className={f ? (f.works ? "is-ok" : "is-mixed") : undefined}>{f ? `${f.yes} of ${f.n} say yes` : tried ? `${yes} of ${tried} say yes` : "No reports"}</dd>
            </div>
            <div>
              <dt>Version</dt>
              <dd className="gmono">{mk.latest?.[m.id] ?? m.version ?? "None yet"}</dd>
            </div>
            {m.updated && (
              <div>
                <dt>Updated</dt>
                <dd>{relativeTime(m.updated)}</dd>
              </div>
            )}
            <div>
              <dt>Kind</dt>
              <dd>{KINDS[kindOf(m)] ?? m.category}</dd>
            </div>
            {m.licence && (
              <div>
                <dt>Licence</dt>
                <dd>{m.licence}</dd>
              </div>
            )}
          </dl>

          <section className="mmd__sec">
            <h3 className="mmd__h">How it runs</h3>
            {reports.length ? (
              <ul className="mm-reports">
                {reports.slice(0, 8).map((w) => (
                  <li key={w.build} className={mineBuild(w.name, w.build) ? "is-mine" : undefined}>
                    <span className="mm-reports__name">{nameOfBuild(w.name)}{mineBuild(w.name, w.build) ? " (yours)" : ""}</span>
                    <span className="mm-reports__bar"><i style={{ width: `${(w.yes / w.n) * 100}%` }} /></span>
                    <span className="mm-reports__n">{w.yes}/{w.n}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mmd__quiet">Nobody has reported how it runs yet</p>
            )}
          </section>

          {m.releases.length > 0 && (
            <section className="mmd__sec">
              <button className="mmd__fold" aria-expanded={versions} onClick={() => setVersions((v) => !v)}>
                <h3 className="mmd__h">Versions <span className="mmd__count">{m.releases.length}</span></h3>
                {versions ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
              </button>
              <Fold open={versions}>
                <ul className="mmd__versions">
                  {m.releases.map((r, i) => (
                    <li key={r.version} className={got?.version === r.version ? "is-mine" : undefined}>
                      <div className="mmd__ver-head">
                        <span className="gmono">{r.version}</span>
                        <span className={`mmd__chan ${r.stable ? "" : "is-pre"}`}>{r.stable ? "Release" : "Preview"}</span>
                        {i === 0 && r.stable && <span className="mmd__chan is-new">Newest</span>}
                        {got?.version === r.version && <span className="mmd__chan is-yours">Installed</span>}
                        <span className="gbar__spacer" />
                        {r.published && <span className="mmd__quiet">{formatDate(r.published)}</span>}
                      </div>
                      {r.notes.trim() && <Notes text={r.notes} />}
                    </li>
                  ))}
                </ul>
              </Fold>
            </section>
          )}

          <p className="mmd__foot">
            {m.github ? "Comes from its GitHub release, checked against its checksum" : "Installs from its own page"}. Listed on{" "}
            <button className="linklike" onClick={() => void api.openExternal("https://portwatch-vi.xyz/mods/")}>Portwatch VI</button>
          </p>
        </aside>
      </div>

      <ViseAsk mk={mk} />
      {shot !== null && <Viewer urls={shots} at={shot} onMove={setShot} onClose={() => setShot(null)} />}
      <ConfirmDialog
        open={removing}
        danger
        title={`Remove ${m.name}?`}
        description={got ? removeNote(got.kind) : ""}
        confirmLabel="Remove"
        onCancel={() => setRemoving(false)}
        onConfirm={() => {
          setRemoving(false);
          mk.remove(m);
        }}
      />
    </div>
  );
}

/** A screenshot shown large; arrows step through them, Escape closes only it. */
function Viewer({ urls, at, onMove, onClose }: { urls: string[]; at: number; onMove: (i: number) => void; onClose: () => void }) {
  const step = (d: number) => onMove((at + d + urls.length) % urls.length);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft") step(-1);
      else if (e.key === "ArrowRight") step(1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  });
  return createPortal(
    <div className="mm-viewer" onClick={onClose} role="dialog" aria-modal="true" aria-label={`Screenshot ${at + 1} of ${urls.length}`}>
      <CachedImage url={urls[at]} alt="" className="mm-viewer__img" />
      {urls.length > 1 && (
        <>
          <IconButton className="mm-viewer__nav mm-viewer__nav--prev" label="Previous" onClick={(e) => { e.stopPropagation(); step(-1); }}>
            <ChevronLeft size={22} />
          </IconButton>
          <IconButton className="mm-viewer__nav mm-viewer__nav--next" label="Next" onClick={(e) => { e.stopPropagation(); step(1); }}>
            <ChevronRight size={22} />
          </IconButton>
          <span className="mm-viewer__count">{at + 1} / {urls.length}</span>
        </>
      )}
    </div>,
    document.body,
  );
}
