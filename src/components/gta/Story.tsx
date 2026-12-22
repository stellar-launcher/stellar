// GTA VI hub: how far the save in use is in the story, and the mission guide that goes with it.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { move } from "@/app/nav";
import { Check, CheckCircle, ChevronDown, Eye, EyeOff, Flag, Globe, MagnifyingGlass, YoutubeLogo } from "@/components/icons";
import { CachedImage, preloadImage } from "@/components/game/CachedImage";
import { EmptyState } from "@/components/ui/Controls";
import { Fold } from "@/components/ui/Fold";
import { Swap } from "@/components/ui/Swap";
import { api } from "@/services/api";
import { useSetting, useSettings } from "@/stores/settings";
import type { GtaSave, GtaStory } from "@/types";
import { useSaves } from "./Saves";
import { HubBack } from "./shared";
import { useStoryArt } from "./storyArt";
import { CHAPTER_COUNT, MISSIONS, chapterFill, guideOf, storyDone, storyPercent, videoOf, whereIn, type Mission } from "./storyline";

/** The save Play uses and its story. A new game has none yet, and another save's would only mislead. */
export function useStorySave(): { save: GtaSave; story: GtaStory } | null {
  const v = useSaves().data;
  const save = v?.current ? v.saves.find((s) => s.id === v.current) : v?.saves.find((s) => s.story);
  return save?.story ? { save, story: save.story } : null;
}

/** One bar per chapter, filled as far as the story is. */
function StoryBar({ s }: { s: GtaStory }) {
  return (
    <div className="gstory__bar" role="img" aria-label={`${storyPercent(s)}% of the story in ${CHAPTER_COUNT} chapters`}>
      {chapterFill(s).map((v, i) => (
        <span key={i} data-tip={`Chapter ${i + 1}`}>
          <i style={{ width: `${v * 100}%` }} />
        </span>
      ))}
    </div>
  );
}

const whereLine = (s: GtaStory, chapter: number) => (storyDone(s) ? "Story finished" : `Chapter ${chapter} of ${CHAPTER_COUNT}`);

/** On Play: where you are in the story, in the numbers the game itself keeps. */
export function StoryCard() {
  const nav = useNavigate();
  const it = useStorySave();
  const art = useStoryArt();
  if (!it) return null;
  const at = whereIn(it.story);
  return (
    <section className="gsec" aria-labelledby="story-h">
      <h2 id="story-h" className="section-title">Story</h2>
      <div className="card gstory">
        <div className="gstory__pic" aria-hidden="true"><CachedImage url={art.chapter(at.chapter)} alt="" thumb={960} /></div>
        <div className="gstory__main">
          <div className="gstory__top">
            <span className="gstory__n">{storyPercent(it.story)}%</span>
            <span className="gstory__where">{whereLine(it.story, at.chapter)}</span>
          </div>
          <StoryBar s={it.story} />
          <button className="btn" onClick={() => nav("/gta6/saves/guide")}>
            <Flag size={16} /> Mission guide
          </button>
        </div>
      </div>
    </section>
  );
}

function Links({ m, big }: { m: Mission; big?: boolean }) {
  const size = big ? "" : "btn--sm";
  return (
    <div className="gguide__links">
      <button className={`btn ${size} ${big ? "btn--primary" : ""}`} onClick={() => void api.openExternal(videoOf(m))}>
        <YoutubeLogo size={16} /> Find a video
      </button>
      <button className={`btn btn--ghost ${size}`} onClick={() => void api.openExternal(guideOf(m))}>
        <Globe size={16} /> Find a written guide
      </button>
    </div>
  );
}

function Facts({ m }: { m: Mission }) {
  const rows = [
    ["Play as", m.who === "Both" ? "Jason and Lucia" : m.who],
    ["Starts", m.start],
    ["Tip", m.tip],
  ].filter((r): r is [string, string] => !!r[1]);
  if (!rows.length) return null;
  return (
    <dl className="gguide__facts">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const nextUp = (s: GtaStory) => {
  const at = whereIn(s);
  return MISSIONS.slice(at.next, at.next + (at.sure ? 1 : 3)).filter((m) => m.chapter === at.chapter);
};

/** The mission to do now, or the few it can be where the order is free. */
function UpNext({ story }: { story: GtaStory }) {
  const at = whereIn(story);
  const art = useStoryArt();
  const [pick, setPick] = useState(0);
  if (storyDone(story)) return null;
  const list = nextUp(story);
  const n = Math.min(pick, list.length - 1);
  const m = list[n];
  const shown = art.mission(m);
  // All of them lie on each other, so a mission with the same picture leaves it be and another one fades across.
  const pics = [...new Set(list.map(art.mission))];
  return (
    <section className="gsec" aria-labelledby="next-h">
      <div className="gsec__head">
        <h2 id="next-h" className="section-title">{at.sure ? "Up next" : "Next missions"}</h2>
        {list.length > 1 && (
          <div className="gchips" role="group" aria-label="Mission">
            {list.map((x, i) => (
              <button key={x.title} className="chip" aria-pressed={i === n} onClick={() => setPick(i)}>{x.title}</button>
            ))}
          </div>
        )}
      </div>
      <div className="card gguide__next">
        <div className="gguide__side">
          <Swap id={m.title} at={n} glide className="gguide__say">
            <h3 className="gguide__title">{m.title}</h3>
            {m.goal && <p className="gguide__goal">{m.goal}</p>}
            <Facts m={m} />
          </Swap>
          {/* The same two buttons for every mission, so they stay put. */}
          <Links m={m} big />
        </div>
        <div className="gguide__pics" aria-hidden="true">
          {pics.map((u) => (
            <span key={u ?? ""} data-on={u === shown || undefined}><CachedImage url={u} alt="" thumb={1280} /></span>
          ))}
        </div>
      </div>
    </section>
  );
}

type RowState = "done" | "last" | "next" | "later";

/** How wide the picture of an opened mission is loaded. */
const THUMB = 960;

function Row({ m, state, art }: { m: Mission; state: RowState; art: ReturnType<typeof useStoryArt> }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="gguide__row" data-state={state} data-open={open || undefined}>
      <button className="gguide__head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="gguide__mark" aria-hidden="true">{(state === "done" || state === "last") && <Check size={16} weight="bold" />}</span>
        <span className="gguide__name">{m.title}</span>
        {state === "last" && <span className="litem__note is-ok">Last finished</span>}
        {state === "next" && <span className="litem__note gstory-c">Up next</span>}
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      <Fold open={open}>
        <div className="gguide__more">
          <div className="gguide__thumb" aria-hidden="true"><CachedImage url={art.mission(m)} alt="" thumb={THUMB} /></div>
          {m.goal && <p className="gguide__goal">{m.goal}</p>}
          <Facts m={m} />
          <Links m={m} />
        </div>
      </Fold>
    </li>
  );
}

/** Two columns read down one after the other; each is its own list, so opening a mission only moves those under it. */
function Columns({ list, row }: { list: Mission[]; row: (m: Mission) => ReactNode }) {
  const half = Math.ceil(list.length / 2);
  return (
    <div className="gguide__cols">
      {[list.slice(0, half), list.slice(half)].map((part, i) => part.length > 0 && <ul key={i} className="gguide__list">{part.map(row)}</ul>)}
    </div>
  );
}

export function StoryGuide() {
  const saves = useSaves();
  const it = useStorySave();
  const art = useStoryArt();
  const show = useSetting("gtaGuideShowAll");
  const set = useSettings((s) => s.set);
  const [q, setQ] = useState("");
  const at = useMemo(() => (it ? whereIn(it.story) : { last: null, next: 0, chapter: 1, sure: true }), [it]);
  const [picked, setPicked] = useState<number | null>(null);
  const chapter = picked ?? at.chapter;
  // Opened from Play it goes back to Play.
  const [from] = useState(() => (move.last === "/gta6" ? { to: "/gta6", label: "Back to Play" } : { to: "/gta6/saves", label: "Back to saves" }));
  const finished = !!it && storyDone(it.story);
  const term = q.trim().toLowerCase();
  // Where missions come in any order a save only tells the last one, so the others there get no tick.
  const state = (i: number): RowState => {
    if (i === at.last) return "last";
    if (i < at.next && (at.sure || MISSIONS[i].chapter < at.chapter)) return "done";
    return i === at.next && at.sure && !!it ? "next" : "later";
  };
  // The next few keep their name: that's what the guide is for.
  const hidden = (m: Mission) => !show && MISSIONS.indexOf(m) > at.next + 2;
  const row = (m: Mission) => <Row key={m.title} m={m} state={state(MISSIONS.indexOf(m))} art={art} />;
  const found = term ? MISSIONS.filter((m) => m.title.toLowerCase().includes(term)) : [];
  const list = MISSIONS.filter((m) => m.chapter === chapter);
  const seen = list.filter((m) => !hidden(m));
  const left = list.length - seen.length;
  // Ready before a mission is opened, so its picture opens with it.
  const pics = [...new Set(MISSIONS.map(art.mission))].filter((u) => !!u).join(" ");
  useEffect(() => {
    for (const u of pics.split(" ")) if (u) preloadImage(u, THUMB);
  }, [pics]);
  return (
    <article className="mmp gguide" aria-labelledby="guide-h">
      <HubBack {...from} />
      <header className="gguide__hero">
        <CachedImage url={saves.isLoading ? null : art.banner(at.chapter, it ? nextUp(it.story).map(art.mission) : [])} alt="" />
        <div className="gguide__intro">
          <div className="gguide__line">
            <div>
              <h1 className="gguide__h1" id="guide-h">Mission guide</h1>
              {!saves.isLoading && <p className="gguide__where">{it ? whereLine(it.story, at.chapter) : "Play until your first save to see where you are"}</p>}
            </div>
            {it && <span className="gstory__n" aria-label={`${storyPercent(it.story)}% of the story`}>{storyPercent(it.story)}%</span>}
          </div>
          {it && <StoryBar s={it.story} />}
        </div>
      </header>
      {it && <UpNext key={at.next} story={it.story} />}
      {/* Once the save is read, so the right chapter opens straight away. */}
      {!saves.isLoading && (
        <section className="gsec" aria-labelledby="all-h">
          <div className="gsec__head">
            <h2 id="all-h" className="section-title">All missions</h2>
            <div className="gline">
              {!finished && (
                <button className="btn btn--ghost" aria-pressed={show} onClick={() => set("gtaGuideShowAll", !show)}>
                  {show ? <EyeOff size={16} /> : <Eye size={16} />} {show ? "Hide later missions" : "Show later missions"}
                </button>
              )}
              <div className="search gsearch">
                <MagnifyingGlass size={15} aria-hidden="true" />
                <input className="input" type="search" placeholder="Search missions" aria-label="Search missions" value={q} onChange={(e) => setQ(e.target.value)} />
              </div>
            </div>
          </div>
          <div className="gguide__chapters" role="group" aria-label="Chapter">
            {Array.from({ length: CHAPTER_COUNT }, (_, i) => i + 1).map((c) => {
              const past = finished || (!!it && c < at.chapter);
              return (
                <button key={c} className="gguide__chapter" aria-pressed={!term && c === chapter} onClick={() => { setQ(""); setPicked(c); }}>
                  <CachedImage url={art.chapter(c)} alt="" thumb={640} />
                  <span className="gguide__cname">
                    Chapter {c}
                    {past && <CheckCircle size={16} weight="fill" aria-label="Finished" />}
                    {!finished && it && c === at.chapter && <span className="gguide__here">You are here</span>}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="card gguide__missions">
            <Swap id={term ? "search" : `${chapter} ${left}`} at={term ? undefined : chapter} glide>
              {term ? (
                found.length ? <Columns list={found} row={row} /> : <EmptyState title="No mission called that">Try a part of its name</EmptyState>
              ) : (
                <>
                  {seen.length > 0 && <Columns list={seen} row={row} />}
                  {left > 0 && (
                    <div className="gguide__left">
                      <span>{seen.length ? `${left} more` : `${left} missions`} hidden</span>
                      <button className="btn btn--ghost btn--sm" onClick={() => set("gtaGuideShowAll", true)}>Show names</button>
                    </div>
                  )}
                </>
              )}
            </Swap>
          </div>
        </section>
      )}
    </article>
  );
}
