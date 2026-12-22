// GTA VI hub: the setup card above Play, with build, save and mods one click away.
import { ProjectAction } from "./Projects";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { CaretDown, Check, DownloadSimple, FolderOpen, Plus, PuzzlePiece, Sparkles, Trash, Update } from "@/components/icons";
import { ModBusy, openMod, removeNote } from "./ModMarket";
import { api } from "@/services/api";
import { useUi } from "@/stores/ui";
import { Dialog, ConfirmDialog } from "@/components/ui/Dialog";
import { IconButton, Switch } from "@/components/ui/Controls";
import { formatBytes, formatDate, formatHours } from "@/utils/format";
import { RollingNumber } from "@/components/ui/RollingNumber";
import type { GtaHub, GtaProjectView } from "@/types";
import { GPU_NAMES, ProjectArt, gk, hasUpdate, shortGpu, useGtaActions, useGtaProgress, useLatest, useSaveSettings, versionNote, useWorking, flipMod, flipFile, during } from "./shared";
import { SavePicker, saveHint, useSaves } from "./Saves";
import { SkelRows } from "@/components/ui/Skeleton";

type Panel = "build" | "save" | "mods" | null;

function PickFact({ label, value, onClick, disabled, tone, hint }: { label: string; value: ReactNode; onClick: () => void; disabled?: boolean; tone?: "update"; hint?: string }) {
  return (
    <button className="detail-fact gfact" onClick={onClick} disabled={disabled} aria-haspopup="dialog" data-tip={hint}>
      <span className="detail-fact__label">{label}</span>
      <span className={`detail-fact__value ${tone ? `is-${tone}` : ""}`}>
        {value}
        <CaretDown size={14} className="gfact__caret" />
      </span>
    </button>
  );
}

/** Build, progress and mods for the build Play starts, each opening its own picker. */
export function SetupFacts({ hub, current }: { hub: GtaHub; current?: GtaProjectView }) {
  const [panel, setPanel] = useState<Panel>(null);
  const latest = useLatest();
  const saves = useSaves().data;
  const inUse = saves?.saves.find((x) => x.id === saves.current);
  const mods = useQuery({ queryKey: gk.mods, queryFn: api.gtaMods });
  const update = current ? hasUpdate(current, latest[current.id]) : false;
  const folder = current ? mods.data?.find((f) => f.projects.includes(current.id)) : undefined;
  // Mods on, a Market mod counted once however many files it brought; ones with their own launcher aren't in the game.
  const pw = useQuery({ queryKey: gk.communityInstalled, queryFn: api.gtaPortwatchInstalled, enabled: !!folder });
  const market = (pw.data ?? []).filter((x) => folder && x.dir === folder.dir && x.present);
  const grouped = new Set(market.flatMap((x) => x.entries.map((e) => e.toLowerCase())));
  const on = market.filter((x) => x.enabled && x.kind === "mod").length + (folder?.items.filter((m) => m.enabled && !grouped.has(m.name.toLowerCase())).length ?? 0);
  const played = hub.projects.reduce((n, p) => n + (p.installed?.playSec ?? 0), 0);
  const gpu = shortGpu(hub.gpu.names[0]) ?? GPU_NAMES[hub.effectiveGpu];

  return (
    <>
      <div className="detail-facts gfacts">
        <PickFact
          label={update ? "Build, update ready" : "Build"}
          tone={update ? "update" : undefined}
          value={current ? <><ProjectArt p={current} name={false} className="gfact__icon" />{current.name}</> : "Choose"}
          hint={current ? `${current.name} ${current.installed!.version}` : undefined}
          onClick={() => setPanel("build")}
        />
        <PickFact
          label="Save"
          value={inUse ? inUse.name : "New game"}
          hint={inUse ? saveHint(hub, inUse) : "Play starts a new game"}
          disabled={!current || !current.saves.length}
          onClick={() => setPanel("save")}
        />
        <PickFact
          label="Mods"
          value={!current?.mods ? "None" : folder?.items.length ? `${on} on` : "None"}
          disabled={!current || !current.mods}
          onClick={() => setPanel("mods")}
        />
        <div className="detail-fact">
          <div className="detail-fact__label">Graphics</div>
          <div className="detail-fact__value" data-tip={hub.gpu.names.join(", ")}>{gpu}</div>
        </div>
        <div className="detail-fact">
          <div className="detail-fact__label">Played</div>
          <div className="detail-fact__value">{played ? <RollingNumber value={formatHours(played)} /> : "Not yet"}</div>
        </div>
      </div>
      <BuildDialog hub={hub} current={current} open={panel === "build"} onClose={() => setPanel(null)} />
      <SavePicker hub={hub} open={panel === "save"} onClose={() => setPanel(null)} />
      {current && <ModsDialog hub={hub} p={current} open={panel === "mods"} onClose={() => setPanel(null)} />}
    </>
  );
}

// ------------------------------------------------------------------ build

function BuildDialog({ hub, current, open, onClose }: { hub: GtaHub; current?: GtaProjectView; open: boolean; onClose: () => void }) {
  const latest = useLatest();
  const a = useGtaActions();
  const save = useSaveSettings(hub);
  const progress = useGtaProgress((s) => s.map);
  const installed = hub.projects.filter((p) => p.installed);
  const updates = installed.filter((p) => p.present && hasUpdate(p, latest[p.id]));
  const rel = useQuery({ queryKey: gk.releases(current?.id ?? ""), queryFn: () => api.gtaReleases(current!.id), enabled: open && !!current, staleTime: 15 * 60_000 });
  // Every installed build's versions load as the picker opens, so switching shows them at once.
  const qc = useQueryClient();
  useEffect(() => {
    if (!open) return;
    for (const p of installed) qc.prefetchQuery({ queryKey: gk.releases(p.id), queryFn: () => api.gtaReleases(p.id), staleTime: 15 * 60_000 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const versions = (rel.data ?? []).filter((r) => hub.settings.prereleases || !r.prerelease).slice(0, 50);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide
      title="Build"
      footer={
        <>
          <Link to="/gta6/builds" className="btn btn--ghost gfoot-left" onClick={onClose}>
            <Plus size={15} /> Get another build
          </Link>
          {updates.length > 1 && (
            <button className="btn" onClick={() => updates.forEach((p) => a.install(p))}>
              <Update size={15} /> Update all {updates.length}
            </button>
          )}
          <button className="btn btn--primary" onClick={onClose}>Done</button>
        </>
      }
    >
      {installed.length === 0 ? (
        <div className="gpanel-empty">
          <Sparkles size={24} />
          <p>No builds installed yet</p>
          <Link to="/gta6/builds" className="btn btn--primary" onClick={onClose}>Browse builds</Link>
        </div>
      ) : (
        <div className="gopts" role="radiogroup" aria-label="Build to play with">
          {installed.map((p) => {
            const up = hasUpdate(p, latest[p.id]);
            const busy = !!progress[p.id] || p.busy;
            const sel = p.id === current?.id;
            return (
              <div key={p.id} className="gopt" data-on={sel || undefined}>
                <button className="gopt__pick" role="radio" aria-checked={sel} disabled={!p.present} onClick={() => save({ defaultProject: p.id })}>
                  <ProjectArt p={p} name={false} className="gopt__art" />
                  <span className="gopt__text">
                    <span className="gopt__title">{p.name}</span>
                    <span className={`gopt__meta ${!p.present ? "is-warn" : up ? "is-update" : p.running ? "is-ok" : ""}`}>
                      {!p.present ? "Files missing" : p.running ? "Running now" : versionNote(p, latest[p.id])}
                    </span>
                  </span>
                  <span className="gopt__check" aria-hidden="true"><Check size={16} /></span>
                </button>
                {/* The hub's own button, so a switch or an update shows how far it is right here. */}
                {(up || busy || !p.present) && <ProjectAction p={p} latest={latest[p.id]} hub={hub} size="sm" />}
              </div>
            );
          })}
        </div>
      )}

      {current && (
        <section key={current.id} className="gpanel-sec gpanel-sec--swap gvers-sec" aria-labelledby="bv-h">
          <div className="gpanel-sec__head">
            <h3 id="bv-h">{current.name} versions</h3>
            <label className="gpanel-toggle">
              Test builds
              <Switch checked={hub.settings.prereleases} label="Include test builds" onChange={(v) => save({ prereleases: v })} />
            </label>
          </div>
          {rel.isLoading ? (
            <SkelRows count={3} thumb="none" label="Loading versions" />
          ) : rel.isError ? (
            <p className="gpanel-note">
              Couldn't look up the versions
              <button className="btn btn--ghost btn--sm" onClick={() => void rel.refetch()}>Try again</button>
            </p>
          ) : versions.length === 0 ? (
            <p className="gpanel-note">No versions published yet</p>
          ) : (
            <FadeScroll className="gvers-scroll">
            <ul className="gvers">
              {versions.map((r, i) => {
                const mine = current.installed?.version === r.tag;
                return (
                  <li key={r.tag} data-on={mine || undefined}>
                    <span className="gvers__tag">{r.tag}</span>
                    <span className="gvers__meta">
                      {i === 0 && !r.prerelease ? <span className="is-update">Newest</span> : r.prerelease ? <span className="is-warn">Test build</span> : null}
                      {r.published && <span>{formatDate(r.published)}</span>}
                    </span>
                    {mine ? (
                      <span className="gvers__now">Installed</span>
                    ) : (
                      <button className="btn btn--ghost btn--sm" disabled={current.running || current.busy} onClick={() => a.install(current, r.tag)}>
                        Switch
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
            </FadeScroll>
          )}
        </section>
      )}
    </Dialog>
  );
}

// ------------------------------------------------------------------ mods

function ModsDialog({ hub, p, open, onClose }: { hub: GtaHub; p: GtaProjectView; open: boolean; onClose: () => void }) {
  const q = useQuery({ queryKey: gk.mods, queryFn: api.gtaMods, enabled: open });
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const a = useGtaActions();
  const working = useWorking((s) => s.map);
  const [going, setGoing] = useState<{ name: string; note: string; run: () => Promise<unknown> } | null>(null);
  const pw = useQuery({ queryKey: gk.communityInstalled, queryFn: api.gtaPortwatchInstalled, enabled: open });
  const community = useQuery({ queryKey: gk.community, queryFn: () => api.gtaPortwatchMods(false), enabled: open, staleTime: 30 * 60_000 });
  const reload = () => {
    qc.invalidateQueries({ queryKey: gk.modStatus });
    return Promise.all([qc.invalidateQueries({ queryKey: gk.mods }), qc.invalidateQueries({ queryKey: gk.communityInstalled })]);
  };
  const folder = q.data?.find((f) => f.projects.includes(p.id));
  // A Market mod is one row however many files it put in the folder; they toggle and go together.
  const market = (pw.data ?? []).filter((x) => folder && x.dir === folder.dir && x.present);
  const grouped = new Set(market.flatMap((x) => x.entries.map((e) => e.toLowerCase())));
  const loose = (folder?.items ?? []).filter((m) => !grouped.has(m.name.toLowerCase()));
  const pwName = (id: string) => community.data?.find((m) => m.id === id)?.name ?? pw.data?.find((x) => x.id === id)?.name ?? id;
  const fail = (title: string) => (e: unknown) => toast({ title, body: String((e as Error)?.message ?? e), tone: "danger" });
  const have = new Set((folder?.items ?? []).map((m) => m.name.toLowerCase()));

  const add = async () => {
    if (!folder) return;
    const src = await openDialog({ title: "Choose a mod", filters: [{ name: "Mods", extensions: ["dll", "asi", "zip", "ini", "lua", "json", "pak"] }, { name: "All files", extensions: ["*"] }] });
    if (typeof src !== "string") return;
    api.gtaModAdd(folder.dir, src).then((n) => { toast({ title: `${n} added`, tone: "ok" }); reload(); }).catch(fail("Couldn't add the mod"));
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide
      title={`Mods for ${p.name}`}
      footer={
        <>
          {folder && (
            <button className="btn btn--ghost gfoot-left" onClick={() => a.open(folder.dir)}>
              <FolderOpen size={15} /> Open folder
            </button>
          )}
          {folder && (
            <button className="btn" onClick={add}>
              <Plus size={15} /> Add a mod
            </button>
          )}
          <button className="btn btn--primary" onClick={onClose}>Done</button>
        </>
      }
    >
      {q.isLoading ? (
        <SkelRows count={3} thumb="square" label="Loading mods" />
      ) : !folder ? (
        <p className="gpanel-note">{p.name} doesn't load mods</p>
      ) : (
        <>
          {folder.items.length === 0 && market.length === 0 ? (
            <p className="gpanel-note">Get one below or add your own</p>
          ) : (
            <ul className="gmods">
              {market.map((x) => (
                <li key={`pw:${x.id}`} data-off={!x.enabled || undefined}>
                  <PuzzlePiece size={18} className="gmods__icon" />
                  <span className="gmods__text">
                    <span className="gmods__name">{pwName(x.id)}</span>
                    <span className="gmods__meta">{x.version}</span>
                  </span>
                  <IconButton size="sm" label={`Remove ${pwName(x.id)}`} onClick={() => setGoing({ name: pwName(x.id), note: removeNote(x.kind), run: () => api.gtaPortwatchRemove(x.id, folder.dir) })}>
                    <Trash size={16} />
                  </IconButton>
                  {x.kind === "mod" ? (
                    <Switch checked={x.enabled} label={`${pwName(x.id)} ${x.enabled ? "on" : "off"}`} onChange={(v) => void flipMod(qc, x, v).then(reload, (e) => { fail("Couldn't change it")(e); void reload(); })} />
                  ) : x.kind !== "vise" ? (
                    <button className="btn btn--sm" onClick={() => void openMod(x.id, toast)}>{x.kind === "files" ? "Open folder" : "Open"}</button>
                  ) : null}
                </li>
              ))}
              {loose.map((m) => (
                <li key={m.name} data-off={!m.enabled || undefined}>
                  <PuzzlePiece size={18} className="gmods__icon" />
                  <span className="gmods__text">
                    <span className="gmods__name">{m.name}</span>
                    <span className="gmods__meta">{formatBytes(m.bytes)}</span>
                  </span>
                  <IconButton size="sm" label={`Remove ${m.name}`} onClick={() => setGoing({ name: m.name, note: "The file is deleted for good. Turn it off instead to keep it", run: () => api.gtaModRemove(folder.dir, m.name) })}>
                    <Trash size={16} />
                  </IconButton>
                  <Switch checked={m.enabled} label={`${m.name} ${m.enabled ? "on" : "off"}`} onChange={(v) => void flipFile(qc, folder.dir, m.name, v).then(reload, (e) => { fail("Couldn't change it")(e); void reload(); })} />
                </li>
              ))}
            </ul>
          )}
          {hub.mods.length > 0 && (
            <section className="gpanel-sec" aria-labelledby="gm-h">
              <div className="gpanel-sec__head">
                <h3 id="gm-h">Get mods</h3>
              </div>
              <ul className="gmods">
                {hub.mods.map((m) => {
                  const installed = have.has(m.file.toLowerCase());
                  return (
                    <li key={m.id}>
                      <DownloadSimple size={18} className="gmods__icon" />
                      <span className="gmods__text">
                        <span className="gmods__name">{m.name}</span>
                        <span className="gmods__meta">{m.description}</span>
                      </span>
                      {installed ? (
                        <span className="gvers__now">Added</span>
                      ) : working[`mod:${m.id}`] ? (
                        <ModBusy id={`mod:${m.id}`} />
                      ) : (
                        <button
                          className="btn btn--sm btn--primary"
                          onClick={() =>
                            void during(`mod:${m.id}`, "Installing", () =>
                              api
                                .gtaModInstallCatalog(m.id, folder.dir)
                                .then(() => { toast({ title: `Successfully installed ${m.name}`, tone: "ok" }); return reload(); })
                                .catch(fail(`Couldn't get ${m.name}`)),
                            )
                          }
                        >
                          <DownloadSimple size={14} weight="bold" /> Install
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          <p className="gpanel-note">Only add mods from people you trust</p>
        </>
      )}
      <ConfirmDialog
        open={!!going}
        danger
        title={`Remove ${going?.name ?? ""}?`}
        description={going?.note ?? ""}
        confirmLabel="Remove"
        onCancel={() => setGoing(null)}
        onConfirm={() => {
          const g = going!;
          setGoing(null);
          g.run().then(reload).catch(fail("Couldn't remove it"));
        }}
      />
    </Dialog>
  );
}

/** A list showing about five rows and scrolling for the rest, with a fade on the edge that has more. */
function FadeScroll({ children, className = "" }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState({ up: false, down: false });
  const check = () => {
    const el = ref.current;
    if (!el) return;
    const next = { up: el.scrollTop > 2, down: el.scrollTop + el.clientHeight < el.scrollHeight - 2 };
    setEdge((e) => (e.up === next.up && e.down === next.down ? e : next));
  };
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={ref} className={`fadescroll ${className}`} data-up={edge.up || undefined} data-down={edge.down || undefined} onScroll={check}>
      {children}
    </div>
  );
}
