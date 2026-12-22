// GTA VI hub: mods and folders. Saves are in Saves.tsx.
import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  Archive,
  ArrowsClockwise,
  Broom,
  FloppyDisk,
  Folder,
  FolderOpen,
  MagnifyingGlass,
  Plus,
  PuzzlePiece,
  Trash,
  Update,
} from "@/components/icons";
import { api } from "@/services/api";
import { useUi } from "@/stores/ui";
import { IconButton, Switch } from "@/components/ui/Controls";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { Chips } from "@/components/ui/Chips";
import { formatBytes, relativeTime } from "@/utils/format";
import type { GtaFolder, GtaHub, PwInstalled } from "@/types";
import { gotVersion, pwUpdate, usePwLatest, gk, useGtaActions, useWorking, currentProject, during, flipMod, flipFile } from "./shared";
import { CachedImage } from "@/components/game/CachedImage";
import { SkelRows } from "@/components/ui/Skeleton";
import { Swap } from "@/components/ui/Swap";
import { installNews, ModBusy, ModMarket, openMod, removeNote } from "./ModMarket";

const nameOf = (hub: GtaHub, id: string) =>
  id === "imported" ? "Imported" : id === "americas" ? "American's Launcher" : id === "found" ? "Found on this PC" : hub.projects.find((p) => p.id === id)?.name ?? id;

/** American's Launcher, credited with its own logo wherever its saves appear. */
const AMERICAS_LOGO = "https://raw.githubusercontent.com/isaac-btw/AmericasLauncher/main/src/AmericasLauncher/assets/logo.png";
export function AmericasMark({ size = 20 }: { size?: number }) {
  return (
    <span className="gal-mark" style={{ width: size * 1.6, height: size }} aria-hidden="true">
      <CachedImage url={AMERICAS_LOGO} alt="" />
    </span>
  );
}

const RAW = "https://raw.githubusercontent.com";
/** Other launchers' own icons, so it's clear at a glance where something comes from. */
const LAUNCHER_ICONS: Record<string, string> = {
  vilauncher: `${RAW}/dazacode/vilauncher/HEAD/src-tauri/icons/128x128@2x.png`,
  vice: `${RAW}/LuckyHead11/ViceLauncher/HEAD/src/logo.png`,
  scarlett: `${RAW}/JAlquezar/ScarlettLauncher/HEAD/app.png`,
  vodka: `${RAW}/skuza-oss/vodka/HEAD/launcher/src-tauri/icons/icon.ico`,
};
export const LAUNCHER_NAMES: Record<string, string> = { americas: "American's Launcher", vilauncher: "VILauncher", vice: "Vice Launcher", scarlett: "Scarlett Launcher", vodka: "VODKA launcher" };

/** A launcher's icon by its id, or `other` for anything that isn't from one. */
export function LauncherIcon({ id, size = 34, other }: { id: string | null | undefined; size?: number; other: ReactNode }) {
  if (id === "americas") return <AmericasMark size={size * 0.6} />;
  const icon = id ? LAUNCHER_ICONS[id] : undefined;
  if (!icon) return <>{other}</>;
  return (
    <span className="glauncher" style={{ width: size, height: size }} aria-hidden="true">
      <CachedImage url={icon} alt="" />
    </span>
  );
}

function useToastErr() {
  const toast = useUi((s) => s.toast);
  return (title: string) => (e: unknown) => toast({ title, body: String((e as Error)?.message ?? e), tone: "danger" });
}

function Head({ id, title, sub, children }: { id: string; title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="gsec__head">
      <div style={{ minWidth: 0 }}>
        <h2 id={id} className="section-title">{title}</h2>
        {sub && <div className="gsec__sub">{sub}</div>}
      </div>
      {children && <div className="gline">{children}</div>}
    </div>
  );
}

function Empty({ icon, title, children, action }: { icon: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="gempty">
      <span className="gempty__icon" aria-hidden="true">{icon}</span>
      <div>
        <div className="gempty__title">{title}</div>
        {children && <div className="gempty__text">{children}</div>}
      </div>
      {action}
    </div>
  );
}

// ------------------------------------------------------------------ shared rows

/** A list row: icon, title with a coloured note, a quiet line under it, actions on the right. */
function Item({ icon, title, note, tone, meta, off, children }: { icon: ReactNode; title: ReactNode; note?: ReactNode; tone?: "ok" | "warn" | "update"; meta?: ReactNode; off?: boolean; children?: ReactNode }) {
  return (
    <li className="litem" data-off={off || undefined}>
      <span className="litem__icon" aria-hidden="true">{icon}</span>
      <span className="litem__text">
        <span className="litem__title">
          {title}
          {note && <span className={`litem__note ${tone ? `is-${tone}` : ""}`}>{note}</span>}
        </span>
        {meta && <span className="litem__meta">{meta}</span>}
      </span>
      {children && <span className="litem__actions">{children}</span>}
    </li>
  );
}

function Letter({ text }: { text: string }) {
  return <span className="gicon litem__letter"><span className="gicon__letter">{text.charAt(0).toUpperCase()}</span></span>;
}

// ------------------------------------------------------------------ mods

type ModView = "installed" | "community";

/** A mod file's readable name: the catalog name when it's one of ours, else the file name without its extension. */
function modTitle(hub: GtaHub, name: string) {
  const cat = hub.mods.find((m) => m.file.toLowerCase() === name.toLowerCase());
  return cat ? { title: cat.name, by: cat.author, cat } : { title: name.replace(/\.(dll|asi|zip|ini|lua|json|pak)$/i, ""), by: null, cat: null };
}

/** Which view of Mods was last open, for coming back from a mod's page. */
let lastModView: ModView = "installed";

export function ModsTab({ hub }: { hub: GtaHub }) {
  const q = useQuery({ queryKey: gk.mods, queryFn: api.gtaMods });
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const err = useToastErr();
  const a = useGtaActions();
  const folders = q.data ?? [];
  const [dirPick, setDirPick] = useState<string | null>(null);
  // Installed or the market: kept while a mod's own page is open, so Back lands where you were.
  const [view, setViewState] = useState<ModView>(() => lastModView);
  const setView = (v: ModView) => {
    lastModView = v;
    setViewState(v);
  };
  const navigate = useNavigate();
  // A mod opens on its own page (/gta6/mods/<id>), like a build does.
  const setOpenMod = (id: string) => navigate(`/gta6/mods/${encodeURIComponent(id)}`);
  const [search, setSearch] = useState("");
  const [remove, setRemove] = useState<{ dir: string; name: string } | null>(null);
  const working = useWorking((s) => s.map);
  const community = useQuery({ queryKey: gk.community, queryFn: () => api.gtaPortwatchMods(false), staleTime: 30 * 60_000 });
  const pw = useQuery({ queryKey: gk.communityInstalled, queryFn: api.gtaPortwatchInstalled });
  const [pwRemove, setPwRemove] = useState<{ id: string; dir: string; name: string; kind: PwInstalled["kind"] } | null>(null);
  const status = useQuery({ queryKey: gk.modStatus, queryFn: () => api.gtaModStatus(false), enabled: hub.mods.length > 0, staleTime: 15 * 60_000 });
  const [checking, setChecking] = useState(false);
  const pwLatest = usePwLatest();
  /** Read again; done once the lists show what changed. */
  const reload = () => {
    qc.invalidateQueries({ queryKey: gk.modStatus });
    return Promise.all([qc.invalidateQueries({ queryKey: gk.mods }), qc.invalidateQueries({ queryKey: gk.communityInstalled })]);
  };
  // The build Play starts, picked or played last, so a mod goes where it will be used.
  const { current } = currentProject(hub);
  const folder = folders.find((f) => f.dir === dirPick) ?? folders.find((f) => current && f.projects.includes(current.id)) ?? folders[0];
  const names = (ids: string[]) => ids.map((id) => nameOf(hub, id)).join(", ");
  const term = search.trim().toLowerCase();
  // Mods from the market show as one row each, whatever number of files they put in the folder.
  const pwHere = (pw.data ?? []).filter((x) => folder && x.dir === folder.dir && x.present);
  // Catalogue name, else the name kept at install: the catalogue may not be fetched yet.
  const pwName = (id: string) => community.data?.find((m) => m.id === id)?.name ?? pw.data?.find((x) => x.id === id)?.name ?? id;
  const grouped = new Set(pwHere.flatMap((x) => x.entries.map((e) => e.toLowerCase())));
  const pwShown = pwHere.filter((x) => !term || pwName(x.id).toLowerCase().includes(term));
  const items = (folder?.items ?? []).filter((m) => !grouped.has(m.name.toLowerCase()) && (!term || `${m.name} ${modTitle(hub, m.name).title}`.toLowerCase().includes(term)));
  const loose = (folder?.items ?? []).filter((m) => !grouped.has(m.name.toLowerCase()));
  // Ones with their own launcher, or put in by hand, aren't turned on and off here.
  const switched = pwHere.filter((x) => x.kind === "mod");
  const on = loose.filter((m) => m.enabled).length + switched.filter((x) => x.enabled).length;
  const total = loose.length + switched.length;
  const st = (modId: string) => status.data?.find((x) => x.modId === modId && x.dir === folder?.dir);
  /** An update is out when the version we installed differs from the newest, or we don't know which one it is. */
  const outdated = (modId: string) => {
    const x = st(modId);
    return !!(x?.installed && x.latest && x.version !== x.latest);
  };
  const updates = hub.mods.filter((m) => outdated(m.id));
  const install = (m: GtaHub["mods"][number]) => {
    if (!folder) return Promise.resolve();
    return during(`mod:${m.id}`, "Updating", () =>
      api
        .gtaModInstallCatalog(m.id, folder.dir)
        .then(() => { toast({ title: `Successfully updated ${m.name}`, tone: "ok" }); return reload(); })
        .catch(err(`Couldn't get ${m.name}`)),
    );
  };
  const checkNow = () => {
    setChecking(true);
    Promise.all([api.gtaModStatus(true).then((d) => qc.setQueryData(gk.modStatus, d)), api.gtaPortwatchLatest(true).then((d) => qc.setQueryData(gk.communityLatest, d))]).catch(err("Couldn't check for updates")).finally(() => setChecking(false));
  };

  const add = async (folderMod: boolean) => {
    if (!folder) return;
    const src = await openDialog(folderMod ? { directory: true, title: "Choose a mod folder" } : { title: "Choose a mod file", filters: [{ name: "Mods", extensions: ["dll", "asi", "zip", "ini", "lua", "json", "pak"] }, { name: "All files", extensions: ["*"] }] });
    if (typeof src !== "string") return;
    api.gtaModAdd(folder.dir, src).then((n) => { toast({ title: `${n} added`, tone: "ok" }); reload(); }).catch(err("Couldn't add the mod"));
  };

  if (q.isLoading) return <SkelRows count={4} thumb="square" label="Loading mods" />;
  // No build that loads mods yet: the market can still be browsed, and installing starts with a build.
  if (!folder) {
    return (
      <div className="gstack">
        <div className="gbar">
          <span className="gbar__note">Browse what the community makes. Install a build to add mods to it</span>
          <span className="gbar__spacer" />
          <div className="search gsearch">
            <MagnifyingGlass size={15} aria-hidden="true" />
            <input className="input" type="search" placeholder="Search mods" aria-label="Search mods" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <Link to="/gta6/builds" className="btn">Browse builds</Link>
        </div>
        <ModMarket hub={hub} q={community} term={term} onChange={reload} onOpen={setOpenMod} />
      </div>
    );
  }
  return (
    <div className="gstack">
      <div className="gbar">
        {folders.length > 1 && <Chips label="Build" value={folder.dir} onChange={setDirPick} options={folders.map((f) => ({ value: f.dir, label: names(f.projects) }))} />}
        <Chips<ModView>
          label="Show"
          value={view}
          onChange={setView}
          options={[
            { value: "installed", label: "Installed", n: pwHere.length + loose.length },
            { value: "community", label: "Market", n: community.data?.length ?? null },
          ]}
        />
        <span className="gbar__spacer" />
        <div className="search gsearch">
          <MagnifyingGlass size={15} aria-hidden="true" />
          <input className="input" type="search" placeholder="Search mods" aria-label="Search mods" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {updates.length > 0 ? (
          <button className="btn btn--primary" onClick={() => updates.reduce<Promise<unknown>>((p, m) => p.then(() => install(m)), Promise.resolve())} disabled={updates.some((m) => working[`mod:${m.id}`])}>
            <Update size={15} /> {updates.length > 1 ? `Update all ${updates.length}` : "Update"}
          </button>
        ) : hub.mods.length > 0 ? (
          <IconButton label={checking ? "Checking for updates" : "Check for updates"} onClick={checkNow} disabled={checking}>
            <ArrowsClockwise size={17} className={checking ? "spin-slow" : undefined} />
          </IconButton>
        ) : null}
        <button className="btn btn--ghost" onClick={() => add(true)}>Add folder</button>
        <button className="btn" onClick={() => add(false)}><Plus size={15} weight="bold" /> Add file</button>
        <IconButton label="Open mods folder" onClick={() => a.open(folder.dir)}><FolderOpen size={18} /></IconButton>
      </div>

      <Swap id={view}>
      {view === "community" ? (
        <ModMarket hub={hub} folder={folder} q={community} term={term} onChange={reload} onOpen={setOpenMod} />
      ) : (
        folder.items.length === 0 && pwHere.length === 0 ? (
          <Empty icon={<PuzzlePiece size={22} />} title="No mods yet" action={<button className="btn btn--sm btn--primary" onClick={() => setView("community")}>Open the market</button>}>
            Get mods from the market or add a dll, asi or zip of your own
          </Empty>
        ) : items.length === 0 && pwShown.length === 0 ? (
          <p className="gnone">No mods match “{search}”</p>
        ) : (
          <div>
            <div className="llist__head">
              <span>{on} of {total} on</span>
              <span className="llist__heads"><span>Size</span><span>On</span></span>
            </div>
            <ul className="llist">
              {pwShown.map((x) => {
                const cm = community.data?.find((m) => m.id === x.id);
                const newer = pwUpdate(x, pwLatest);
                return (
                  <Item
                    key={`pw-${x.id}`}
                    off={!x.enabled}
                    icon={(cm?.icon ?? cm?.banner ?? cm?.gallery?.[0] ?? x.icon) ? <span className="litem__art"><CachedImage url={(cm?.icon ?? cm?.banner ?? cm?.gallery?.[0] ?? x.icon)!} alt="" thumb={160} /></span> : <Letter text={pwName(x.id)} />}
                    title={<button className="litem__link linklike" onClick={() => setOpenMod(x.id.replace(/\.here$/, ""))}>{pwName(x.id)}</button>}
                    note={newer ? `${newer} is out` : x.kind === "app" ? "Has its own launcher" : x.kind === "files" ? "Goes in by hand" : cm?.authors.length ? `by ${cm.authors.slice(0, 2).join(" and ")}` : "From the market"}
                    tone={newer ? "ok" : undefined}
                    meta={<span className="mono">{x.version}{x.entries.length > 1 ? `, ${x.entries.length} items` : ""}</span>}
                  >
                    {newer && (working[`mod:pw:${x.id}`] ? (
                      <ModBusy id={`mod:pw:${x.id}`} />
                    ) : (
                      <button className="btn btn--sm btn--primary" onClick={() => void during(`mod:pw:${x.id}`, "Updating", () => api.gtaPortwatchInstall(x.id, folder.dir, true).then((r) => { toast(installNews({ id: x.id, name: pwName(x.id), page: cm?.page }, r, true)); gotVersion(qc, x.id, r); return reload(); }).catch(err(`Couldn't update ${pwName(x.id)}`)))}>Update</button>
                    ))}
                    <span className="litem__size">{formatBytes(x.bytes)}</span>
                    <IconButton size="sm" label={`Remove ${pwName(x.id)}`} onClick={() => setPwRemove({ id: x.id, dir: folder.dir, name: pwName(x.id), kind: x.kind })}><Trash size={16} /></IconButton>
                    {x.kind === "mod" ? (
                      <Switch checked={x.enabled} label={`${pwName(x.id)} ${x.enabled ? "on" : "off"}`} onChange={(v) => void flipMod(qc, x, v).then(reload, (e) => { err("Couldn't change it")(e); void reload(); })} />
                    ) : x.kind !== "vise" ? (
                      <button className="btn btn--sm" onClick={() => void openMod(x.id, toast)}>{x.kind === "files" ? "Open folder" : "Open"}</button>
                    ) : null}
                  </Item>
                );
              })}
              {items.map((m) => {
                const t = modTitle(hub, m.name);
                const x = t.cat ? st(t.cat.id) : undefined;
                const old = t.cat ? outdated(t.cat.id) : false;
                return (
                  <Item
                    key={m.name}
                    off={!m.enabled}
                    icon={t.cat ? <Letter text={t.title} /> : m.isDir ? <Folder size={20} /> : <PuzzlePiece size={20} />}
                    title={t.title}
                    note={old ? (x?.version ? `${x.latest} is out` : `Newest is ${x?.latest}`) : t.by ? `by ${t.by}` : undefined}
                    tone={old ? "ok" : undefined}
                    meta={
                      <span className="mono">
                        {x?.version ?? (t.cat ? "Version unknown" : m.name)}
                        {m.modified ? `, added ${relativeTime(m.modified)}` : ""}
                      </span>
                    }
                  >
                    {old && t.cat && (
                      working[`mod:${t.cat.id}`] ? (
                        <ModBusy id={`mod:${t.cat.id}`} />
                      ) : (
                        <button className="btn btn--sm btn--primary" onClick={() => install(t.cat!)}>Update</button>
                      )
                    )}
                    <span className="litem__size">{formatBytes(m.bytes)}</span>
                    <IconButton size="sm" label={`Remove ${m.name}`} onClick={() => setRemove({ dir: folder.dir, name: m.name })}><Trash size={16} /></IconButton>
                    <Switch checked={m.enabled} label={`${t.title} ${m.enabled ? "on" : "off"}`} onChange={(v) => void flipFile(qc, folder.dir, m.name, v).then(reload, (e) => { err("Couldn't change it")(e); void reload(); })} />
                  </Item>
                );
              })}
            </ul>
          </div>
        )
      )}
      </Swap>
      <p className="gfoot">Only add mods from people you trust</p>
      <ConfirmDialog
        open={!!pwRemove}
        danger
        title={`Remove ${pwRemove?.name}?`}
        description={pwRemove ? removeNote(pwRemove.kind) : ""}
        confirmLabel="Remove"
        onCancel={() => setPwRemove(null)}
        onConfirm={() => {
          const r = pwRemove!;
          setPwRemove(null);
          api.gtaPortwatchRemove(r.id, r.dir).then(reload).catch(err("Couldn't remove it"));
        }}
      />
      <ConfirmDialog
        open={!!remove}
        danger
        title={`Remove ${remove?.name}?`}
        description="Turn it off instead if you want to keep it"
        confirmLabel="Remove"
        onCancel={() => setRemove(null)}
        onConfirm={() => {
          const r = remove!;
          setRemove(null);
          api.gtaModRemove(r.dir, r.name).then(reload).catch(err("Couldn't remove it"));
        }}
      />
    </div>
  );
}

// ------------------------------------------------------------------ folders

function FolderRow({ f }: { f: GtaFolder }) {
  const a = useGtaActions();
  const toast = useUi((s) => s.toast);
  const err = useToastErr();
  const qc = useQueryClient();
  const [size, setSize] = useState<number | null>(null);
  const [measuring, setMeasuring] = useState(false);
  const [clear, setClear] = useState(false);
  const clearing = useWorking((s) => !!s.map[`clear:${f.path}`]);
  const measure = () => {
    setMeasuring(true);
    api.gtaFolderSize(f.path).then(setSize).catch(err("Couldn't measure it")).finally(() => setMeasuring(false));
  };
  return (
    <div className="glist__item">
      <span className="glist__art glist__art--icon" aria-hidden="true">{f.kind === "cache" ? <Broom size={20} /> : f.kind === "backups" ? <Archive size={20} /> : f.kind === "saves" ? <FloppyDisk size={20} /> : f.kind === "mods" ? <PuzzlePiece size={20} /> : <Folder size={20} />}</span>
      <div className="glist__main">
        <div className="glist__title">{f.label}{!f.exists && <span className="glist__tag">Not created yet</span>}</div>
        <div className="glist__path mono" data-selectable>{f.path}</div>
      </div>
      <div className="glist__actions">
        {f.kind !== "game" && f.exists && (
          <button className="btn btn--ghost btn--sm" onClick={measure} disabled={measuring}>{measuring ? "Measuring…" : size != null ? formatBytes(size) : "Size"}</button>
        )}
        {f.kind === "cache" && f.exists && <button className="btn btn--ghost btn--sm" disabled={clearing} onClick={() => setClear(true)}>{clearing ? "Clearing" : "Clear"}</button>}
        <button className="btn btn--sm" onClick={() => a.open(f.path)}>Open</button>
      </div>
      <ConfirmDialog
        open={clear}
        title="Clear the shader cache?"
        description="The next start rebuilds it and can take 10 to 40 minutes"
        confirmLabel="Clear cache"
        onCancel={() => setClear(false)}
        onConfirm={() => {
          setClear(false);
          void during(`clear:${f.path}`, "Clearing", () => api.gtaClearCache(f.path).then(() => { toast({ title: "Shader cache cleared", tone: "ok" }); setSize(null); qc.invalidateQueries({ queryKey: ["gta", "size"] }); return qc.invalidateQueries({ queryKey: gk.folders }); }).catch(err("Couldn't clear it")));
        }}
      />
    </div>
  );
}

export function FoldersTab() {
  const q = useQuery({ queryKey: gk.folders, queryFn: api.gtaFolders });
  const groups = useMemo(() => {
    const m = new Map<string, GtaFolder[]>();
    for (const f of q.data ?? []) m.set(f.group, [...(m.get(f.group) ?? []), f]);
    return [...m.entries()];
  }, [q.data]);
  if (q.isLoading) return <SkelRows count={4} thumb="square" />;
  return (
    <div className="gstack">
      {groups.map(([g, list], i) => (
        <section key={g} className="gsec" aria-labelledby={`fold-${i}`}>
          <Head id={`fold-${i}`} title={g === "Stellar" ? "Stellar" : g} />
          <div className="card card--flush glist">{list.map((f) => <FolderRow key={f.path + f.kind} f={f} />)}</div>
        </section>
      ))}
    </div>
  );
}
