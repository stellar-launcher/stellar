// GTA VI hub: saves. Each is a named playthrough; the one in use is put in whichever build Play starts.
import { storyDone, storyPercent } from "./storyline";
import { useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { ArrowsLeftRight, Check, Copy, DotsThree, Export, Flag, FloppyDisk, FolderOpen, History, Pencil, Play, Plus, ShieldCheck, Sparkles, Trash, UploadSimple, Warning, X } from "@/components/icons";
import { api } from "@/services/api";
import { useUi } from "@/stores/ui";
import { EmptyState, IconButton } from "@/components/ui/Controls";
import { ConfirmDialog, Dialog } from "@/components/ui/Dialog";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { formatBytes, relativeTime } from "@/utils/format";
import type { GtaHub, GtaSave, GtaSaveVersion } from "@/types";
import { gk, useGtaActions, useHub, useWorking, during, useFail } from "./shared";
import { useHidden } from "./hidden";
import { useAway } from "@/components/ui/useAway";
import { AmericasMark, LAUNCHER_NAMES, LauncherIcon } from "./Library";
import { SkelRows } from "@/components/ui/Skeleton";
import { useListMoves } from "@/utils/listMoves";

const full = (ms: number | null | undefined) => (ms ? new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : undefined);

export function useSaves() {
  return useQuery({ queryKey: gk.saves, queryFn: api.gtaSaves });
}

function buildName(hub: GtaHub, id: string | null | undefined) {
  return id ? hub.projects.find((p) => p.id === id)?.name ?? null : null;
}

/** The launcher a save came from, if it did. */
const savedFrom = (s: GtaSave) => s.launcher ?? (s.origin === "americas" ? "americas" : null);

/** One line under a save's name: when it was last played and with which build, and its size. */
function savedLine(hub: GtaHub, s: GtaSave) {
  if (!s.files) return "Empty for a new game";
  const by = buildName(hub, s.playedWith);
  const when = s.playedAt ? `Played ${relativeTime(s.playedAt)}${by ? ` with ${by}` : ""}` : savedFrom(s) ? `From ${LAUNCHER_NAMES[savedFrom(s)!]}` : s.origin === "found" ? "Found on this PC" : s.origin === "imported" ? "Imported" : `Saved ${relativeTime(s.updated)}`;
  return `${when}, ${formatBytes(s.bytes)}`;
}

const storyLine = (s: GtaSave) => (s.files && s.story ? `Story ${storyDone(s.story) ? "finished" : `${storyPercent(s.story)}%`}` : null);

/** The same line in words only, for a tip. */
export const saveHint = (hub: GtaHub, s: GtaSave) => [storyLine(s), savedLine(hub, s)].filter(Boolean).join(", ");

/** How far the story is, in the story's own colour, then the rest of the line. */
function SaveMeta({ hub, s }: { hub: GtaHub; s: GtaSave }) {
  const story = storyLine(s);
  return (
    <>
      {story && <span className="gsave__story">{story}</span>}
      {savedLine(hub, s)}
    </>
  );
}

function Head({ id, title, children }: { id: string; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="gsec__head">
      <h2 id={id} className="section-title">{title}</h2>
      {children && <div className="gline">{children}</div>}
    </div>
  );
}

/** Switching saves. Nothing is lost by it: every save stays as it is in Your saves. */
async function switchTo(target: GtaSave, toast: ReturnType<typeof useUi.getState>["toast"]) {
  await api.gtaSaveUse(target.id);
  toast({ title: `“${target.name}” is in use`, body: "Play starts from it with any build", tone: "ok" });
}

/** Asked right after a save is added: use it now? */
function UseDialog({ target, onClose, onDone }: { target: GtaSave | null; onClose: () => void; onDone: () => void }) {
  const toast = useUi((s) => s.toast);
  const fail = useFail();
  const [busy, setBusy] = useState(false);
  const use = async () => {
    if (!target) return;
    setBusy(true);
    try {
      await switchTo(target, toast);
      onDone();
      onClose();
    } catch (e) {
      fail("Couldn't switch saves")(e);
    }
    setBusy(false);
  };
  return (
    <Dialog
      open={!!target}
      onClose={onClose}
      title={`“${target?.name ?? ""}” is added`}
      description="Use it now? Play then starts from it with any build"
      footer={
        <>
          <button className="btn btn--ghost" onClick={onClose}>Not now</button>
          <button className="btn btn--primary" onClick={use} disabled={busy}>
            {busy ? "Switching" : "Use it"}
          </button>
        </>
      }
    />
  );
}

// ------------------------------------------------------------------ the tab

export function SavesTab({ hub }: { hub: GtaHub }) {
  const q = useSaves();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const fail = useFail();
  const a = useGtaActions();
  const [naming, setNaming] = useState<{ save: GtaSave | null } | null>(null);
  const [copying, setCopying] = useState<GtaSave | null>(null);
  const [versions, setVersions] = useState<GtaSave | null>(null);
  const [health, setHealth] = useState<string | null>(null);
  const [del, setDel] = useState<GtaSave | null>(null);
  // Switching to a save, or asked right after one was added (by id, until the list has it).
  const [using, setUsing] = useState<{ id: string; added: boolean } | null>(null);
  const reload = () => qc.invalidateQueries({ queryKey: gk.saves });
  const data = q.data;
  const importing = useWorking((s) => !!s.map["save:import"]);
  const list = useRef<HTMLUListElement>(null);
  useListMoves(list, [data?.saves.map((s) => s.id).join(" ")], true);
  const duplicate = (s: GtaSave) =>
    during(`save:${s.id}`, "Copying", () =>
      api
        .gtaSaveDuplicate(s.id)
        .then(() => {
          toast({ title: `Made a copy of “${s.name}”`, tone: "ok" });
          return reload();
        })
        .catch(fail("Couldn't copy it")),
    );
  const exportIt = async (s: GtaSave) => {
    const dest = await saveDialog({ title: "Export save", defaultPath: `${s.name}.zip`, filters: [{ name: "Zip", extensions: ["zip"] }] });
    if (!dest) return;
    void during(`save:${s.id}`, "Exporting", () => api.gtaSaveExport(s.id, dest).then(() => toast({ title: "Save exported", tone: "ok" })).catch(fail("Couldn't export it")));
  };
  const importIt = async () => {
    const f = await openDialog({ title: "Import a save", filters: [{ name: "Zip", extensions: ["zip"] }] });
    if (typeof f !== "string") return;
    void during("save:import", "Importing", () =>
      api
        .gtaSaveImport(f, "")
        .then(() => {
          toast({ title: "Save imported", tone: "ok" });
          return reload();
        })
        .catch(fail("Couldn't import it")),
    );
  };

  if (q.isLoading) return <SkelRows count={3} thumb="square" label="Looking for saves" />;
  if (q.isError || !data)
    return (
      <EmptyState icon={<FloppyDisk size={24} />} title="Couldn't read your saves" action={<button className="btn" onClick={() => q.refetch()}>Try again</button>}>
        {(q.error as Error)?.message ?? "Stellar couldn't open its saves folder just now"}
      </EmptyState>
    );
  const current = data.saves.find((s) => s.id === data.current) ?? null;
  const usingSave = using ? data.saves.find((s) => s.id === using.id) ?? null : null;
  const added = (id: string) => {
    reload();
    setUsing({ id, added: true });
  };

  return (
    <div className="gstack">
      <section className="gsec" aria-labelledby="saves-h">
        <Head id="saves-h" title="Your saves">
          <button className="btn btn--sm" onClick={() => setNaming({ save: null })}>
            <Plus size={14} /> New game
          </button>
          <button className="btn btn--ghost btn--sm" onClick={importIt} disabled={importing} data-morph>
            {importing ? <span className="spinner" aria-hidden="true" /> : <UploadSimple size={14} />} {importing ? "Importing" : "Import"}
          </button>
          <button className="btn btn--ghost btn--sm" onClick={() => nav("/gta6/saves/guide")}>
            <Flag size={14} /> Mission guide
          </button>
          <IconButton size="sm" label="Open saves folder" onClick={() => a.open(data.dir)}>
            <FolderOpen size={16} />
          </IconButton>
        </Head>
        <HealthSummary saves={data.saves} />
        {data.saves.length === 0 ? (
          <div className="gempty">
            <span className="gempty__icon" aria-hidden="true"><FloppyDisk size={22} /></span>
            <div>
              <div className="gempty__title">No saves yet</div>
              <div className="gempty__text">Play to keep your progress here or add one below</div>
            </div>
          </div>
        ) : (
          <ul className="llist gsaves" ref={list}>
            {data.saves.map((s) => (
              <SaveRow
                key={s.id}
                hub={hub}
                s={s}
                inUse={s.id === current?.id}
                others={data.saves.length > 1}
                onUse={() => void during(`save:${s.id}`, "Switching", () => switchTo(s, toast).then(reload, fail("Couldn't switch saves")))}
                onRename={() => setNaming({ save: s })}
                onDuplicate={() => duplicate(s)}
                onCopy={() => setCopying(s)}
                onVersions={() => setVersions(s)}
                onHealth={() => setHealth(s.id)}
                onExport={() => exportIt(s)}
                onOpen={() => a.open(s.path)}
                onDelete={() => setDel(s)}
              />
            ))}
          </ul>
        )}
      </section>

      <FoundSaves onAdded={added} />
      <CommunitySaves onAdded={added} />

      <UseDialog target={usingSave} onClose={() => setUsing(null)} onDone={reload} />

      <NameDialog
        target={naming}
        onClose={() => setNaming(null)}
        onDone={async (name, s) => {
          try {
            if (s) {
              await api.gtaSaveRename(s.id, name);
            } else {
              await api.gtaSaveNew(name, true);
              toast({ title: "New game ready", body: "Play starts from the beginning and your other saves stay as they are", tone: "ok" });
            }
            reload();
          } catch (e) {
            fail(s ? "Couldn't rename it" : "Couldn't make it")(e);
          }
        }}
      />

      <CopyDialog
        from={copying}
        saves={data.saves}
        onClose={() => setCopying(null)}
        onCopy={async (from, to) => {
          try {
            await api.gtaSaveCopyInto(from.id, to.id);
            toast({ title: `“${to.name}” now has the progress of “${from.name}”`, body: hub.settings.backupBeforeRestore ? "What it had before is under its earlier versions" : undefined, tone: "ok" });
            reload();
          } catch (e) {
            fail("Couldn't copy it")(e);
          }
        }}
      />

      <VersionsDialog save={versions} onClose={() => setVersions(null)} onChanged={reload} />

      <HealthDialog
        hub={hub}
        save={data.saves.find((s) => s.id === health) ?? null}
        onClose={() => setHealth(null)}
        onChanged={reload}
        onVersions={(s) => {
          setHealth(null);
          setVersions(s);
        }}
      />

      <ConfirmDialog
        open={!!del}
        danger
        title={`Delete “${del?.name ?? ""}”?`}
        description={del && del.id === data.current ? "The save and its earlier versions go for good and Play uses your last save" : "The save and its earlier versions are deleted for good"}
        confirmLabel="Delete"
        onCancel={() => setDel(null)}
        onConfirm={() => {
          const s = del!;
          setDel(null);
          void during(`save:${s.id}`, "Deleting", () => api.gtaSaveDelete(s.id).then(() => { toast({ title: `“${s.name}” is deleted`, tone: "ok" }); return reload(); }).catch(fail("Couldn't delete it")));
        }}
      />
    </div>
  );
}

function SaveRow({
  hub,
  s,
  inUse,
  others,
  onUse,
  onRename,
  onDuplicate,
  onCopy,
  onVersions,
  onHealth,
  onExport,
  onOpen,
  onDelete,
}: {
  hub: GtaHub;
  s: GtaSave;
  inUse: boolean;
  others: boolean;
  onUse: () => void;
  onRename: () => void;
  onDuplicate: () => void;
  onCopy: () => void;
  onVersions: () => void;
  onHealth: () => void;
  onExport: () => void;
  onOpen: () => void;
  onDelete: () => void;
}) {
  const doing = useWorking((x) => x.map[`save:${s.id}`]);
  const items: MenuEntry[] = [
    { label: "Rename", icon: <Pencil size={15} />, onSelect: onRename },
    { label: "Make a copy", icon: <Copy size={15} />, onSelect: onDuplicate },
    { label: "Copy into another save", icon: <ArrowsLeftRight size={15} />, onSelect: onCopy, disabled: !others || !s.files },
    { label: s.versions ? `Earlier versions (${s.versions})` : "Earlier versions", icon: <History size={15} />, onSelect: onVersions, disabled: !s.versions },
    { label: "Check health", icon: <ShieldCheck size={15} />, onSelect: onHealth },
    "separator",
    { label: "Export", icon: <Export size={15} />, onSelect: onExport, disabled: !s.files },
    { label: "Open folder", icon: <FolderOpen size={15} />, onSelect: onOpen },
    "separator",
    { label: "Delete", icon: <Trash size={15} />, danger: true, onSelect: onDelete, disabled: s.playing },
  ];
  return (
    <li className="litem gsave" data-move-key={s.id} data-on={inUse || undefined}>
      <span className="litem__icon gsave__icon" aria-hidden="true">
        <LauncherIcon id={savedFrom(s)} other={<FloppyDisk size={20} />} />
      </span>
      <span className="litem__text">
        <span className="litem__title">
          <span className="litem__name">{s.name}</span>
          {doing ? <span className="litem__note" role="status">{doing}</span> : s.playing ? <span className="litem__note is-ok">Playing now</span> : inUse && <span className="litem__note is-ok">In use</span>}
          {s.health === "damaged" && <span className="litem__note is-bad">Damaged</span>}
        </span>
        <span className="litem__meta" data-tip={full(s.playedAt ?? s.updated)}><SaveMeta hub={hub} s={s} /></span>
      </span>
      <span className="litem__actions">
        {s.health === "repaired" && (
          <button className="btn btn--sm" onClick={onHealth}>
            <ShieldCheck size={14} /> Repaired
          </button>
        )}
        {s.health === "damaged" ? (
          <button className="btn btn--sm btn--primary" onClick={onHealth}>Repair</button>
        ) : inUse ? (
          <span className="gsave__using" aria-hidden="true"><Check size={16} weight="bold" /></span>
        ) : (
          <button className="btn btn--sm btn--primary" disabled={!!doing} onClick={onUse}>
            <Play size={13} weight="fill" /> Use this
          </button>
        )}
        <Menu
          label={`${s.name} options`}
          items={items}
          trigger={(t) => (
            <IconButton size="sm" label="More options" {...t}>
              <DotsThree size={18} weight="bold" />
            </IconButton>
          )}
        />
      </span>
    </li>
  );
}

// ------------------------------------------------------------------ dialogs

function NameDialog({ target, onClose, onDone }: { target: { save: GtaSave | null } | null; onClose: () => void; onDone: (name: string, s: GtaSave | null) => void }) {
  const [name, setName] = useState("");
  const [seen, setSeen] = useState<typeof target>(null);
  if (target !== seen) {
    setSeen(target);
    if (target) setName(target.save?.name ?? "");
  }
  const renaming = !!target?.save;
  const done = () => {
    if (renaming && !name.trim()) return;
    onDone(name.trim(), target?.save ?? null);
    onClose();
  };
  return (
    <Dialog
      open={!!target}
      onClose={onClose}
      title={renaming ? "Rename save" : "New game"}
      description={renaming ? undefined : "Starts from the beginning and is put in use right away"}
      footer={
        <>
          <button className="btn btn--ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" onClick={done} disabled={renaming && !name.trim()}>
            {renaming ? "Rename" : "Start it"}
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="save-name">Name</label>
        <input id="save-name" className="input" data-autofocus value={name} maxLength={60} placeholder={renaming ? undefined : "New game"} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && done()} />
      </div>
    </Dialog>
  );
}

function CopyDialog({ from, saves, onClose, onCopy }: { from: GtaSave | null; saves: GtaSave[]; onClose: () => void; onCopy: (from: GtaSave, to: GtaSave) => void }) {
  const [to, setTo] = useState<string | null>(null);
  const options = saves.filter((s) => s.id !== from?.id && !s.playing);
  const pick = options.find((s) => s.id === to) ?? options[0];
  const close = () => {
    setTo(null);
    onClose();
  };
  return (
    <Dialog
      open={!!from}
      onClose={close}
      title={`Copy “${from?.name ?? ""}” into`}
      description="That save gets this progress"
      footer={
        <>
          <button className="btn btn--ghost" onClick={close}>Cancel</button>
          <button
            className="btn btn--primary"
            disabled={!pick}
            onClick={() => {
              if (from && pick) onCopy(from, pick);
              close();
            }}
          >
            Copy
          </button>
        </>
      }
    >
      <div className="gpick" role="radiogroup" aria-label="Save to copy into">
        {options.map((s) => (
          <label key={s.id} className={`gpick__opt ${pick?.id === s.id ? "is-on" : ""}`}>
            <input type="radio" name="copy-into" checked={pick?.id === s.id} onChange={() => setTo(s.id)} />
            {s.name}
          </label>
        ))}
      </div>
    </Dialog>
  );
}

/** How the saves are doing, in one line above them. */
function HealthSummary({ saves }: { saves: GtaSave[] }) {
  if (!saves.length) return null;
  const count = (h: GtaSave["health"]) => saves.filter((s) => s.health === h).length;
  const [damaged, repaired] = [count("damaged"), count("repaired")];
  const says = damaged
    ? `${damaged === 1 ? "One save is" : `${damaged} saves are`} damaged and can be repaired here`
    : repaired
      ? `${repaired === 1 ? "One save was" : `${repaired} saves were`} damaged by a crash and Stellar repaired ${repaired === 1 ? "it" : "them"}`
      : "All your saves are healthy";
  return (
    <p className="gsaves__health" data-bad={damaged > 0 || undefined} role="status">
      {damaged ? <Warning size={16} aria-hidden="true" /> : <ShieldCheck size={16} aria-hidden="true" />}
      {says}
    </p>
  );
}

/** What happened to a save, in words. */
function healthStory(s: GtaSave) {
  if (s.health === "damaged") return "Some of its files went blank, most likely in a crash, and there was no good copy to repair it from right away";
  if (!s.repair) return undefined;
  const until = full(s.repair.until);
  return {
    game: `A crash damaged it and Stellar brought it back from the game's own folder with your progress up to ${until}`,
    mended: `A crash damaged some of its files and Stellar wrote them back with your progress up to ${until}`,
    version: `A crash damaged it and Stellar brought back its last good version from ${until}`,
    kept: `A crash damaged the copy in the game's folder so Stellar kept this one with your progress up to ${until}`,
    part: `A crash damaged some slots in the game's folder so Stellar kept its own copy of those with your progress up to ${until}`,
    name: "A crash took its name but all of your progress is here",
  }[s.repair.how];
}

/** One save's health: its files, the copy in the game and its earlier versions, with what can be brought back. */
function HealthDialog({ hub, save, onClose, onChanged, onVersions }: { hub: GtaHub; save: GtaSave | null; onClose: () => void; onChanged: () => void; onVersions: (s: GtaSave) => void }) {
  const q = useQuery({ queryKey: ["gta", "save-health", save?.id], queryFn: () => api.gtaSaveHealth(save!.id), enabled: !!save, staleTime: 0, gcTime: 0 });
  const toast = useUi((s) => s.toast);
  const fail = useFail();
  const a = useGtaActions();
  const [busy, setBusy] = useState(false);
  // Closing, it keeps showing the save it was about.
  const last = useRef(save);
  if (save) last.current = save;
  const s = last.current;
  const h = q.data;
  const run = async (what: () => Promise<void>, failed: string, done?: string) => {
    setBusy(true);
    try {
      await what();
      if (done) toast({ title: done, tone: "ok" });
      onChanged();
      onClose();
    } catch (e) {
      fail(failed)(e);
      onChanged();
      void q.refetch();
    }
    setBusy(false);
  };
  const damaged = s?.health === "damaged";
  const good = h ? h.versions - h.badVersions.length : 0;
  const build = h?.game ? buildName(hub, h.game[0]) ?? "The game" : null;
  const row = (icon: ReactNode, title: string, says: string, ok: boolean, action?: ReactNode) => (
    <li className="litem">
      <span className="litem__icon" aria-hidden="true">{icon}</span>
      <span className="litem__text">
        <span className="litem__title">{title}</span>
        <span className="litem__meta">{says}</span>
      </span>
      <span className="litem__actions">
        {action}
        {ok ? <Check size={16} weight="bold" className="ghealth__ok" aria-label="Fine" /> : <Warning size={16} className="ghealth__bad" aria-label="Damaged" />}
      </span>
    </li>
  );
  return (
    <Dialog
      open={!!save}
      onClose={onClose}
      wide
      title={damaged ? `“${s?.name}” is damaged` : s?.health === "repaired" ? `“${s.name}” is repaired` : `Health of “${s?.name ?? ""}”`}
      description={s ? healthStory(s) : undefined}
      footer={
        damaged ? (
          <>
            <button className="btn btn--ghost gfoot-left" disabled={busy} onClick={() => run(() => api.gtaSaveSeen(s!.id), "Couldn't change it")}>Keep it as it is</button>
            <button className="btn btn--ghost" onClick={onClose}>Close</button>
            <button className="btn btn--primary" disabled={busy || s?.playing} onClick={() => run(() => api.gtaSaveRepair(s!.id), "Couldn't repair it", "The save is repaired")}>
              {busy ? "Repairing" : "Repair"}
            </button>
          </>
        ) : s?.health === "repaired" ? (
          <button className="btn btn--primary" disabled={busy} onClick={() => run(() => api.gtaSaveSeen(s.id), "Couldn't change it")}>Got it</button>
        ) : (
          <button className="btn btn--ghost" onClick={onClose}>Close</button>
        )
      }
    >
      {q.isLoading || !h || !s ? (
        q.isError ? <p className="gpanel-note is-warn">{String((q.error as Error)?.message ?? "Stellar couldn't look at it just now")}</p> : <SkelRows count={3} thumb="none" label="Checking the save" />
      ) : (
        <ul className="llist">
          {row(
            <FloppyDisk size={20} />,
            "This save",
            h.damaged ? `${h.damaged} of ${h.files} files are damaged` : h.files ? `All ${h.files} files are fine` : "Empty for a new game",
            !h.damaged,
            h.aside && <button className="btn btn--ghost btn--sm" onClick={() => a.open(h.aside!)}>See damaged copy</button>,
          )}
          {h.game &&
            row(
              <Play size={20} />,
              `In ${build}`,
              { same: "Has the same progress", newer: "Has newer progress that comes in by itself", damaged: h.damaged ? "Damaged too" : "Damaged but filled again when you play", behind: "Older and filled again when you play" }[h.game[1]],
              h.game[1] !== "damaged",
            )}
          {row(
            <History size={20} />,
            "Earlier versions",
            !h.versions ? "None yet but one is kept each time you play on" : good === h.versions ? `${good === 1 ? "The one kept is" : `All ${good} are`} fine` : `${good} of ${h.versions} can be brought back`,
            good === h.versions,
            good > 0 && <button className="btn btn--sm" onClick={() => onVersions(s)}>Bring one back</button>,
          )}
        </ul>
      )}
    </Dialog>
  );
}

const REASONS: Record<string, string> = {
  played: "Before playing on",
  copy: "Before another save was copied in",
  restore: "Before an earlier version came back",
  uninstall: "Before its build was removed",
  start: "As it was added",
  update: "Before newer progress came in",
};

function VersionsDialog({ save, onClose, onChanged }: { save: GtaSave | null; onClose: () => void; onChanged: () => void }) {
  const q = useQuery({ queryKey: ["gta", "save-versions", save?.id], queryFn: () => api.gtaSaveVersions(save!.id), enabled: !!save });
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const fail = useFail();
  const [busy, setBusy] = useState<string | null>(null);
  const keeps = !!useHub().data?.settings.backupBeforeRestore;
  const bringBack = (v: GtaSaveVersion) => {
    if (!save) return;
    setBusy(v.file);
    api
      .gtaSaveRestoreVersion(save.id, v.file)
      .then(() => {
        toast({ title: "Earlier version is back", body: keeps ? "What the save had is kept as a version too" : undefined, tone: "ok" });
        qc.invalidateQueries({ queryKey: ["gta", "save-versions", save.id] });
        onChanged();
        onClose();
      })
      .catch(fail("Couldn't bring it back"))
      .finally(() => setBusy(null));
  };
  return (
    <Dialog open={!!save} onClose={onClose} wide title={`Earlier versions of “${save?.name ?? ""}”`} footer={<button className="btn btn--ghost" onClick={onClose}>Close</button>}>
      {save?.playing && <p className="gpanel-note is-warn">Close the game to bring a version back</p>}
      {q.isLoading ? (
        <SkelRows count={3} thumb="none" label="Looking for versions" />
      ) : !q.data?.length ? (
        <p className="gpanel-note">None yet but one is kept each time you play on</p>
      ) : (
        <ul className="llist">
          {q.data.map((v) => (
            <li key={v.file} className="litem">
              <span className="litem__icon" aria-hidden="true"><History size={20} /></span>
              <span className="litem__text">
                <span className="litem__title" data-tip={full(v.at)}>{full(v.at)}</span>
                <span className="litem__meta">{v.ok ? `${REASONS[v.reason] ?? "Kept"}, ${formatBytes(v.bytes)}` : "Damaged by a crash"}</span>
              </span>
              <span className="litem__actions">
                <button className="btn btn--sm" disabled={!!busy || !!save?.playing || !v.ok} onClick={() => bringBack(v)}>
                  {busy === v.file ? "Bringing it back" : "Bring back"}
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

// ------------------------------------------------------------------ more saves to add

type Found = Awaited<ReturnType<typeof api.gtaFoundSaves>>[number];

/** Saves on this PC that Stellar doesn't play from, such as ones played in another launcher. */
function FoundSaves({ onAdded }: { onAdded: (id: string) => void }) {
  const q = useQuery({ queryKey: ["gta", "found-saves"], queryFn: api.gtaFoundSaves, staleTime: 60_000 });
  const qc = useQueryClient();
  const fail = useFail();
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState<Found | null>(null);
  const hidden = useHidden();
  const key = (f: Found) => `found:${f.path}`;
  const all = q.data ?? [];
  const list = all.filter((f) => f.save || !hidden.has(key(f)));
  if (q.isLoading) return null;
  const add = (path: string) => {
    setBusy(path);
    api
      .gtaFoundSaveImport(path)
      .then(async (id) => {
        onAdded(id);
        // The button stays busy until the list knows, or the same save could be added twice.
        await qc.invalidateQueries({ queryKey: ["gta", "found-saves"] });
      })
      .catch(fail("Couldn't add those saves"))
      .finally(() => setBusy(null));
  };
  const update = (f: Found) => {
    setAsking(null);
    setBusy(f.path);
    api
      .gtaFoundSaveUpdate(f.path)
      .then(() => qc.invalidateQueries({ queryKey: ["gta"] }))
      .catch(fail("Couldn't bring that progress in"))
      .finally(() => setBusy(null));
  };
  const where = (f: Found) => f.from || "outside Stellar";
  return (
    <section className="gsec" aria-labelledby="found-h">
      <Head id="found-h" title="Found on this PC">
        <button className="btn btn--ghost btn--sm" disabled={q.isFetching || !!busy} onClick={() => {
            // Looking again finds the ones put away too.
            hidden.show(all.map(key));
            void q.refetch();
          }}>
          {q.isFetching ? "Looking" : "Look again"}
        </button>
      </Head>
      {!list.length && <p className="gnote">No saves from other launchers on this PC right now</p>}
      <ul className="llist">
        {list.map((f) => (
          <li key={f.path} className="litem">
            <span className="litem__icon" aria-hidden="true"><LauncherIcon id={f.source} other={<FloppyDisk size={20} />} /></span>
            <span className="litem__text">
              <span className="litem__title">
                {f.label}
                <span className="litem__note">{f.from || "Played outside Stellar"}</span>
              </span>
              <span className="litem__meta" data-tip={f.path}>{f.zip ? `Exported save, ${formatBytes(f.bytes)}` : `Saved ${f.modified ? relativeTime(f.modified) : "a while ago"}, ${formatBytes(f.bytes)}`}</span>
            </span>
            <span className="litem__actions">
              {!f.save ? (
                <button className="btn btn--sm" disabled={!!busy} onClick={() => add(f.path)}>
                  {busy === f.path ? "Adding" : <><Plus size={14} /> Add as a save</>}
                </button>
              ) : f.newer ? (
                <button className="btn btn--sm" disabled={!!busy} onClick={() => setAsking(f)} data-tip={`Newer progress than ${f.saveName}`}>
                  {busy === f.path ? "Updating" : `Update ${f.saveName}`}
                </button>
              ) : (
                <span className="litem__note is-ok" data-tip={`Same as ${f.saveName}`}>
                  <Check size={14} weight="bold" /> Up to date
                </span>
              )}
              {!f.save && (
                <button className="grecline__x" aria-label={`Hide ${f.label}`} data-tip="Hide" onClick={() => hidden.hide([key(f)], "Save hidden")}>
                  <X size={14} />
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={!!asking}
        title={asking ? `Update ${asking.saveName}` : ""}
        description={
          asking
            ? asking.playedSince
              ? `This brings in the progress from ${where(asking)}. You also played ${asking.saveName} in Stellar since then, and that progress is kept as an earlier version you can bring back`
              : `This brings in the newer progress from ${where(asking)}. What the save has now is kept as an earlier version`
            : ""
        }
        confirmLabel="Update"
        onConfirm={() => asking && update(asking)}
        onCancel={() => setAsking(null)}
      />
    </section>
  );
}

const AMERICAS_REPO = "https://github.com/isaac-btw/AmericasLauncher";

function CommunitySaves({ onAdded }: { onAdded: (id: string) => void }) {
  const q = useQuery({ queryKey: ["gta", "community-saves"], queryFn: api.gtaCommunitySaves, staleTime: 30 * 60_000 });
  const qc = useQueryClient();
  const fail = useFail();
  const [busy, setBusy] = useState<string | null>(null);
  const hidden = useHidden();
  const { ref, drawn } = useAway<HTMLElement>(!hidden.has("americas-saves"));
  if (q.isError || !drawn) return null;
  const add = (name: string) => {
    setBusy(name);
    api
      .gtaCommunitySaveGet(name)
      .then((id) => {
        qc.invalidateQueries({ queryKey: ["gta", "community-saves"] });
        onAdded(id);
      })
      .catch(fail("Couldn't get that save"))
      .finally(() => setBusy(null));
  };
  return (
    <section ref={ref} className="gsec" aria-labelledby="al-h">
      <Head
        id="al-h"
        title={
          <span className="gal-title">
            <AmericasMark /> From American's Launcher
          </span>
        }
      >
        <button className="btn btn--ghost btn--sm" onClick={() => api.openExternal(AMERICAS_REPO)}>Their project</button>
        <button className="grecline__x" aria-label="Hide saves from American's Launcher" data-tip="Hide" onClick={() => hidden.hide(["americas-saves"], "American's Launcher hidden")}>
          <X size={14} />
        </button>
      </Head>
      {q.isLoading ? (
        <SkelRows count={3} thumb="square" label="Loading their saves" />
      ) : (
        <ul className="llist">
          {(q.data ?? []).map((c) => (
            <li key={c.name} className="litem">
              <span className="litem__icon" aria-hidden="true"><Sparkles size={20} /></span>
              <span className="litem__text">
                <span className="litem__title">
                  {c.label}
                  {c.added && <span className="litem__note is-ok">Added</span>}
                </span>
                <span className="litem__meta">Shared by American's Launcher</span>
              </span>
              <span className="litem__actions">
                <button className="btn btn--sm" disabled={!!busy} onClick={() => add(c.name)}>
                  {busy === c.name ? "Adding" : <><Plus size={14} /> {c.added ? "Add again" : "Add as a save"}</>}
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ picker beside Play

/** The save Play uses, picked beside the Play button: a list of saves and a new game. */
export function SavePicker({ hub, open, onClose }: { hub: GtaHub; open: boolean; onClose: () => void }) {
  const q = useSaves();
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const fail = useFail();
  const [choice, setChoice] = useState<string | null>(null);
  const data = q.data;
  const value = choice ?? data?.current ?? data?.saves[0]?.id ?? "new";
  const switching = value !== data?.current;
  const close = () => {
    setChoice(null);
    onClose();
  };
  const [busy, setBusy] = useState(false);
  // Switching loses nothing: every save stays as it is in Your saves.
  const apply = async () => {
    if (!switching) return close();
    if (busy) return;
    setBusy(true);
    try {
      if (value === "new") {
        await api.gtaSaveNew("", true);
        toast({ title: "New game ready", body: "Play starts from the beginning", tone: "ok" });
      } else {
        await api.gtaSaveUse(value);
        toast({ title: `“${data?.saves.find((x) => x.id === value)?.name ?? "Save"}” is in use`, tone: "ok" });
      }
      qc.invalidateQueries({ queryKey: gk.saves });
      close();
    } catch (e) {
      fail(value === "new" ? "Couldn't make it" : "Couldn't switch saves")(e);
    } finally {
      setBusy(false);
    }
  };
  const opt = (id: string, icon: ReactNode, title: string, meta: ReactNode, tag?: string) => (
    <div key={id} className="gopt" data-on={value === id || undefined}>
      <button className="gopt__pick" role="radio" aria-checked={value === id} onClick={() => setChoice(id)}>
        <span className="gopt__icon" aria-hidden="true">{icon}</span>
        <span className="gopt__text">
          <span className="gopt__title">
            {title}
            {tag && <span className="litem__note is-ok">{tag}</span>}
          </span>
          <span className="gopt__meta">{meta}</span>
        </span>
        <span className="gopt__check" aria-hidden="true"><Check size={16} /></span>
      </button>
    </div>
  );
  return (
    <Dialog
      open={open}
      onClose={close}
      wide
      title="Save"
      footer={
        <>
          <Link className="btn btn--ghost gfoot-left" to="/gta6/saves" onClick={close}>
            Manage saves
          </Link>
          <button className="btn btn--ghost" onClick={close}>Cancel</button>
          <button className="btn btn--primary" onClick={apply} disabled={!data || busy}>
            Use this
          </button>
        </>
      }
    >
      {q.isLoading ? (
        <SkelRows count={3} thumb="square" label="Looking for saves" />
      ) : (
        <div className="gopts gopts--scroll" role="radiogroup" aria-label="Save to play">
          {(data?.saves ?? []).map((s) => opt(s.id, <LauncherIcon id={savedFrom(s)} size={28} other={<FloppyDisk size={20} />} />, s.name, s.health === "damaged" ? "Damaged so repair it under Manage saves" : <SaveMeta hub={hub} s={s} />, s.id === data?.current ? "In use" : undefined))}
          {opt("new", <Sparkles size={20} />, "Start a new game", "A new save from the very beginning")}
        </div>
      )}
    </Dialog>
  );
}
