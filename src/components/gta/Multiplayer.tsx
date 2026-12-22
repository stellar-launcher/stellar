// GTA VI hub: Multiplayer. FasterMP and ReVIvedMP join right from here, SixM through its own launcher.
import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Info, Plus, RefreshCw, Search, Trash, Users } from "@/components/icons";
import { api, isDesktop } from "@/services/api";
import { useUi } from "@/stores/ui";
import { IconButton } from "@/components/ui/Controls";
import { Chips } from "@/components/ui/Chips";
import { SkelRows } from "@/components/ui/Skeleton";
import { Swap } from "@/components/ui/Swap";
import { CachedImage } from "@/components/game/CachedImage";
import { attempt } from "@/utils/attempt";
import type { GtaHub, MpPlatform, MpPlatformId, MpServer } from "@/types";
import { gk, useGtaProgress } from "./shared";
import { ModBusy, openMod } from "./ModMarket";

const INFO: Record<MpPlatformId, { name: string; line: string; get: string; why: string }> = {
  fastermp: {
    name: "FasterMP",
    line: "Joins right from Stellar without an account",
    get: "Add FasterMP",
    why: "It's only in the game when you join a server here, so Play still starts your story and your saves stay as they are",
  },
  "sixm-sixm-win": {
    name: "SixM",
    line: "Uses its own launcher and a free account",
    get: "Get SixM",
    why: "Stellar downloads its setup and opens it. Sign in there once and you can join from here",
  },
  revivedmp: {
    name: "ReVIvedMP",
    line: "Joins right from Stellar with just a name",
    get: "Add ReVIvedMP",
    why: "It's only in the game when you join a server here. It plays in the save you have in use and Stellar keeps the older versions of it",
  },
};

const ACCOUNT = "stellar.mp-account";

/** How many servers show before "Show all". */
const FIRST = 30;

/** Which one was last open, for coming back to the tab. */
let last: MpPlatformId = "fastermp";

export function MultiplayerTab({ hub }: { hub: GtaHub }) {
  const [pick, setPick] = useState<MpPlatformId>(last);
  const q = useQuery({ queryKey: gk.mp, queryFn: api.gtaMp, enabled: isDesktop, refetchInterval: 5000 });
  const market = useQuery({ queryKey: gk.community, queryFn: () => api.gtaPortwatchMods(false), staleTime: 30 * 60_000 });
  const choose = (id: MpPlatformId) => {
    last = id;
    setPick(id);
  };
  if (!hub.projects.some((p) => p.installed))
    return (
      <p className="gnone">
        Install a build first and multiplayer plays with it <Link to="/gta6/builds">Browse builds</Link>
      </p>
    );
  const p = q.data?.find((x) => x.id === pick);
  const open = hub.projects.some((x) => x.running);
  return (
    <div className="mp">
      <div className="mp__picks" role="group" aria-label="Multiplayer">
        {(Object.keys(INFO) as MpPlatformId[]).map((id) => {
          const icon = market.data?.find((m) => m.id === id)?.icon;
          return (
            <button key={id} type="button" className="mp__pick" aria-pressed={id === pick} onClick={() => choose(id)}>
              <span className="mp__icon" aria-hidden="true">{icon ? <CachedImage url={icon} alt="" thumb={160} /> : <Users size={20} />}</span>
              <span className="mp__text">
                <span className="mp__name">{INFO[id].name}</span>
                <span className="mp__line">{INFO[id].line}</span>
              </span>
            </button>
          );
        })}
      </div>
      <Swap id={pick}>
        {!p ? <SkelRows count={5} label="Loading multiplayer" /> : <Platform key={pick} hub={hub} p={p} gameOpen={open} />}
      </Swap>
    </div>
  );
}

function Note({ children }: { children: ReactNode }) {
  return (
    <div className="mmd__how" role="note">
      <Info size={18} aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}

function Platform({ hub, p, gameOpen }: { hub: GtaHub; p: MpPlatform; gameOpen: boolean }) {
  const info = INFO[p.id];
  const build = hub.projects.find((x) => x.id === p.build)?.name ?? "your build";
  if (p.id === "fastermp" && p.noMods)
    return (
      <p className="gnone">
        {build} can't load mods so choose another build to play with FasterMP <Link to="/gta6/builds">Browse builds</Link>
      </p>
    );
  if (p.id === "revivedmp") return <Revived p={p} build={build} gameOpen={gameOpen} />;
  if (!p.installed) return <GetIt p={p} why={info.why} label={info.get} />;
  return (
    <div className="mp__body">
      {gameOpen && (
        <Note>
          <p>GTA VI is open, so close it before you join. It has to start with multiplayer in it</p>
        </Note>
      )}
      {!p.setUp && <FirstTime p={p} build={build} />}
      <Servers p={p} gameOpen={gameOpen} />
    </div>
  );
}

/** ReVIvedMP both ways: right from Stellar with a name, or signed in through its launcher. */
function Revived({ p, build, gameOpen }: { p: MpPlatform; build: string; gameOpen: boolean }) {
  const [name, setName] = useState(p.name);
  const [account, setAccount] = useState(() => localStorage.getItem(ACCOUNT) === "1");
  const choose = (v: "name" | "account") => {
    localStorage.setItem(ACCOUNT, v === "account" ? "1" : "0");
    setAccount(v === "account");
  };
  const ready = account ? p.launcher : p.installed;
  return (
    <div className="mp__body">
      <Chips label="How to join" value={account ? "account" : "name"} onChange={choose} options={[{ value: "name", label: "With a name" }, { value: "account", label: "With your account" }]} />
      {account && !p.launcher ? (
        <GetIt key="app" p={p} app why="Some servers only take players with a free account. You sign in to its own launcher once and Stellar sends you to the server through it" label="Get its launcher" />
      ) : !account && p.noMods ? (
        <p className="gnone">
          {build} can't load mods so choose another build <Link to="/gta6/builds">Browse builds</Link>
        </p>
      ) : !ready ? (
        <GetIt key="mod" p={p} why={INFO.revivedmp.why} label={INFO.revivedmp.get} />
      ) : (
        <>
          {gameOpen && (
            <Note>
              <p>GTA VI is open, so close it before you join. It has to start with multiplayer in it</p>
            </Note>
          )}
          {account && !p.setUp && <FirstTime p={p} build={build} />}
          <div className="mp__fields">
            {!account && <PlayerName name={name} saved={p.name} onChange={setName} />}
            <AddServer />
          </div>
          <Servers p={p} gameOpen={gameOpen} account={account} before={account ? undefined : () => api.gtaMpName(name)} />
        </>
      )}
    </div>
  );
}

/** The name others see; saved when the field is left. */
function PlayerName({ name, saved, onChange }: { name: string; saved: string; onChange: (name: string) => void }) {
  const qc = useQueryClient();
  const save = () => {
    if (name.trim() !== saved) void attempt(api.gtaMpName(name)).then(() => qc.invalidateQueries({ queryKey: gk.mp }));
  };
  return (
    <form
      className="mp__add"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <input className="input" value={name} maxLength={24} onChange={(e) => onChange(e.target.value)} onBlur={save} placeholder="Your name in the game" aria-label="Your name in the game" autoComplete="off" spellCheck={false} />
    </form>
  );
}

/** Not on this PC yet: what it is and one button. */
function GetIt({ p, why, label, app = p.id === "sixm-sixm-win" }: { p: MpPlatform; why: string; label: string; app?: boolean }) {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const folders = useQuery({ queryKey: gk.mods, queryFn: api.gtaMods }).data ?? [];
  const working = useGtaProgress((s) => !!s.map[`mod:pw:${p.id}`]);
  const [busy, setBusy] = useState(false);
  const get = async () => {
    setBusy(true);
    try {
      if (!app) {
        await api.gtaMpInstall(p.id);
        toast({ title: `${INFO[p.id].name} is ready`, body: p.id === "revivedmp" ? "Choose a name and add a server" : "Pick a server and press Join", tone: "ok" });
      } else {
        // Where a mod goes doesn't matter for one with its own launcher, but Stellar asks for a folder it knows.
        const dir = folders.find((f) => p.build && f.projects.includes(p.build))?.dir ?? folders[0]?.dir;
        if (!dir) throw new Error("Install a build that loads mods first");
        const r = await api.gtaPortwatchInstall(p.id, dir);
        if (r.kind !== "app") throw new Error("It has no download right now");
        await openMod(p.id, toast);
      }
    } catch (e) {
      toast({ title: `Couldn't get ${INFO[p.id].name}`, body: String((e as Error)?.message ?? e), tone: "danger" });
    } finally {
      setBusy(false);
      for (const queryKey of [gk.mp, gk.mods, gk.communityInstalled]) void qc.invalidateQueries({ queryKey });
    }
  };
  return (
    <div className="mp__get">
      <p>{why}</p>
      {busy || working ? (
        <ModBusy id={`mod:pw:${p.id}`} className="btn btn--primary " />
      ) : (
        <button className="btn btn--primary" onClick={() => void get()}>
          <Plus size={15} weight="bold" /> {label}
        </button>
      )}
    </div>
  );
}

/** A folder its launcher asks for, ready to paste. */
function Folder({ label, dir }: { label: string; dir: string | null }) {
  if (!dir) return null;
  return (
    <div className="mp__folder">
      <span className="mp__folder-label">{label}</span>
      <span className="mono mp__dir" data-selectable>{dir}</span>
      <button className="btn btn--sm" onClick={() => void attempt(navigator.clipboard.writeText(dir), "Copied")}>
        <Copy size={13} /> Copy
      </button>
    </div>
  );
}

/** What to do once in a launcher of its own. Stellar can't fill it in: those settings belong to it. */
function FirstTime({ p, build }: { p: MpPlatform; build: string }) {
  const sixm = p.id === "sixm-sixm-win";
  const name = INFO[p.id].name;
  return (
    <section className="mp__first" aria-labelledby="mp-first">
      <div className="mp__first-head">
        <div>
          <h3 id="mp-first">Set up {name} once</h3>
          <p>
            {sixm
              ? `Sign in, open Settings and Game installation, choose ${build} as the compatibility host with these folders and press Prepare. Play some free roam with ${build} first if you never have`
              : `Sign in, open Settings and choose ${build}'s folder as the layer folder`}
          </p>
        </div>
        <button className="btn btn--primary" onClick={() => void attempt(api.gtaMpOpen(p.id))}>Open {name}</button>
      </div>
      <Folder label={sixm ? "Host folder" : "Layer folder"} dir={p.buildDir} />
      <Folder label="Game folder" dir={p.gameDir} />
    </section>
  );
}

/** ReVIvedMP shows its list only inside its launcher, so servers come in by their link. */
function AddServer() {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const [link, setLink] = useState("");
  const add = async () => {
    try {
      const name = await api.gtaMpAdd(link);
      setLink("");
      toast({ title: `Added ${name}`, tone: "ok" });
      await qc.invalidateQueries({ queryKey: gk.mpServers("revivedmp") });
    } catch (e) {
      toast({ title: "Couldn't add it", body: String((e as Error)?.message ?? e), tone: "warn" });
    }
  };
  return (
    <form
      className="mp__add"
      onSubmit={(e) => {
        e.preventDefault();
        if (link.trim()) void add();
      }}
    >
      <input className="input" value={link} onChange={(e) => setLink(e.target.value)} placeholder="Paste a server's join link or address" aria-label="Join link" autoComplete="off" spellCheck={false} />
      <button className="btn" type="submit" disabled={!link.trim()}>
        <Plus size={15} weight="bold" /> Add server
      </button>
    </form>
  );
}

function Servers({ p, gameOpen, account = false, before }: { p: MpPlatform; gameOpen: boolean; account?: boolean; before?: () => Promise<void> }) {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const own = p.id === "revivedmp";
  const key = gk.mpServers(p.id);
  const q = useQuery({ queryKey: key, queryFn: () => api.gtaMpServers(p.id, false), refetchInterval: own ? false : 60_000, staleTime: 20_000 });
  const [term, setTerm] = useState("");
  const [all, setAll] = useState(false);
  const [joining, setJoining] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  const list = useMemo(() => {
    const t = term.trim().toLowerCase();
    return (q.data ?? []).filter((s) => !t || [s.name, s.description, s.mode, s.region, ...s.tags].some((x) => x?.toLowerCase().includes(t)));
  }, [q.data, term]);
  const shown = all || term ? list : list.slice(0, FIRST);
  const online = (q.data ?? []).reduce((n, s) => n + (s.players ?? 0), 0);

  const refresh = () => {
    setLooking(true);
    void attempt(api.gtaMpServers(p.id, true).then((d) => qc.setQueryData(key, d))).finally(() => setLooking(false));
  };
  const join = async (s: MpServer) => {
    setJoining(s.id);
    try {
      await before?.();
      const how = await api.gtaMpJoin(p.id, s.id, account);
      if (how === "playing") toast({ title: `Joining ${s.name}`, body: own ? "The game starts and takes you there" : "The game starts and takes you there. The first time it asks for your name", tone: "ok" });
      else if (!own && s.direct) toast({ title: `${INFO[p.id].name} opens with ${s.name} chosen`, body: "Press Play there and you're in", tone: "ok" });
      else if (s.direct) toast({ title: `${INFO[p.id].name} takes you to ${s.name}`, body: "It may ask you to confirm", tone: "ok" });
      else toast({ title: `Look for ${s.name} under Servers`, body: `${INFO[p.id].name} only lets its own server be joined from outside`, tone: "info" });
      void qc.invalidateQueries({ queryKey: gk.hub });
    } catch (e) {
      toast({ title: `Couldn't join ${s.name}`, body: String((e as Error)?.message ?? e), tone: "warn" });
    } finally {
      setJoining(null);
    }
  };
  const forget = (s: MpServer) => attempt(api.gtaMpForget(s.id)).then(() => qc.invalidateQueries({ queryKey: key }));

  if (q.isLoading) return <SkelRows count={6} label="Loading servers" />;
  if (q.isError)
    return (
      <p className="gnone">
        {(q.error as Error).message} <button className="linklike" onClick={() => void q.refetch()}>Try again</button>
      </p>
    );
  if (!q.data?.length)
    return (
      <p className="gnone">
        {own ? "Paste a server's join link or address above. Servers share them on their Discord, and ReVIvedMP's launcher has Copy join link" : "No servers are online right now"}
      </p>
    );
  return (
    <section aria-label="Servers">
      <div className="gbar">
        <span className="mp__count">{own ? "Your servers" : `${online.toLocaleString()} playing on ${q.data.length} servers`}</span>
        <span className="gbar__spacer" />
        {!own && (
          <>
            <div className="search gsearch">
              <Search size={15} aria-hidden="true" />
              <input className="input" type="search" placeholder="Search servers" aria-label="Search servers" value={term} onChange={(e) => setTerm(e.target.value)} />
            </div>
            <IconButton label="Refresh" onClick={refresh} disabled={looking}>
              <RefreshCw size={17} className={looking ? "spin-slow" : undefined} />
            </IconButton>
          </>
        )}
      </div>
      {shown.length === 0 ? (
        <p className="gnone">No servers match “{term}”</p>
      ) : (
        <ul className="llist">
          {shown.map((s) => (
            <li key={s.id} className="litem mp__server">
              <span className="litem__text">
                <span className="litem__title">
                  <span className="mp__server-name">{s.name}</span>
                  {s.official && <span className="litem__note is-ok">Official</span>}
                </span>
                <span className="litem__meta">{[s.mode, s.region, s.description].filter(Boolean).join(", ") || s.id}</span>
              </span>
              {s.players !== null && (
                <span className="mp__players" aria-label={`${s.players} players`}>
                  <Users size={14} aria-hidden="true" /> {s.players}
                  {s.max ? <span className="faint"> of {s.max}</span> : null}
                </span>
              )}
              <span className="litem__actions">
                {own && (
                  <IconButton size="sm" label={`Remove ${s.name}`} onClick={() => void forget(s)}>
                    <Trash size={16} />
                  </IconButton>
                )}
                <button className={`btn btn--sm ${s.direct ? "btn--primary" : ""}`} disabled={gameOpen || !!joining} onClick={() => void join(s)} data-tip={gameOpen ? "Close GTA VI first" : undefined}>
                  {joining === s.id ? <span className="spinner" /> : null} {s.direct ? "Join" : `Open ${INFO[p.id].name}`}
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {!term && list.length > FIRST && (
        <button className="btn btn--ghost mp__more" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${list.length}`}
        </button>
      )}
      <p className="gnote mp__foot">Servers are run by their own communities, so only join ones you trust</p>
    </section>
  );
}
