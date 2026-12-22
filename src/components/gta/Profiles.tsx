// GTA VI hub: setting profiles of a build, and the codes that carry them to a friend. The codes are made and read
// in Rust (gta/profiles.rs) and hold the settings themselves, so nothing is uploaded anywhere.
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CheckCircle, Copy, DotsThree, FloppyDisk, History, Pencil, Plus, Trash } from "@/components/icons";
import { ConfirmDialog, Dialog } from "@/components/ui/Dialog";
import { IconButton, Switch } from "@/components/ui/Controls";
import { Menu } from "@/components/ui/Menu";
import { SettingRow } from "@/components/ui/SettingRow";
import { api } from "@/services/api";
import { useUi } from "@/stores/ui";
import { useListMoves } from "@/utils/listMoves";
import type { GtaHub, GtaProfile, GtaProfileLine, GtaProjectView } from "@/types";
import { optionsKey } from "./AllSettings";
import { aCard, allLines, codeNotes, profileSummary, tooBig } from "./profileWords";
import { thisPc } from "./recommend";
import { during, gk, shortGpu, useFail, useWorking } from "./shared";

const cardOf = (hub: GtaHub) => shortGpu(thisPc(hub).gpu ?? undefined) ?? null;

/** Everything that shows a build's settings, read again. */
function useReread() {
  const qc = useQueryClient();
  return () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: gk.hub }),
      qc.invalidateQueries({ queryKey: ["gta", "options"] }),
      qc.invalidateQueries({ queryKey: ["gta", "config"] }),
      qc.invalidateQueries({ queryKey: ["gta", "health"] }),
    ]);
}

/** Puts a profile on, with the way back in the message. */
function useWear() {
  const toast = useUi((s) => s.toast);
  const fail = useFail();
  const reread = useReread();
  const back = (build: string) => api.gtaProfileBack(build).then(reread).then(() => toast({ title: "Back to how it was", tone: "ok" })).catch(fail("Couldn't go back"));
  const wear = (profile: string, name: string, build: string) =>
    api
      .gtaProfileUse(profile)
      .then(reread)
      .then(() => toast({ title: `${name} is on`, body: "It counts from the next start", tone: "ok", action: { label: "Undo", run: () => void back(build) } }))
      .catch(fail(`Couldn't use ${name}`));
  return { wear, back };
}

export function Profiles({ hub, p, onBuild }: { hub: GtaHub; p: GtaProjectView; onBuild: (id: string) => void }) {
  // Under the build's options, so changing one of those looks at the profiles again too.
  const { data } = useQuery({ queryKey: [...optionsKey(hub, p).slice(0, 3), "profiles", ...optionsKey(hub, p).slice(3)], queryFn: () => api.gtaProfiles(p.id), placeholderData: keepPreviousData });
  const [naming, setNaming] = useState<{ profile: GtaProfile | null } | null>(null);
  const [sharing, setSharing] = useState<GtaProfile | null>(null);
  const [pasting, setPasting] = useState(false);
  const [del, setDel] = useState<GtaProfile | null>(null);
  const toast = useUi((s) => s.toast);
  const fail = useFail();
  const reread = useReread();
  const { wear, back } = useWear();
  const busy = useWorking((s) => s.map[`profile:${p.id}`]);
  const list = data?.list ?? [];
  // Cards come, go and make room for each other, and what stands under them moves along.
  const cards = useRef<HTMLUListElement>(null);
  useListMoves(cards, [data ? list.map((x) => x.id).join(" ") || "none" : ""], true);
  const work = (what: string, run: () => Promise<unknown>) => void during(`profile:${p.id}`, what, run);

  return (
    <section className="gprof" aria-labelledby="gprof-h">
      <div className="gprof__top">
        <h3 id="gprof-h" className="gprof__title">Profiles</h3>
        <div className="gline">
          {data?.canGoBack && (
            <button className="btn btn--ghost btn--sm gfade" disabled={!!busy} data-tip="How it was before the last profile" onClick={() => work("Going back", () => back(p.id))}>
              <History size={14} /> Go back
            </button>
          )}
          <button className="btn btn--ghost btn--sm" onClick={() => setPasting(true)}>Use a code</button>
          <button className="btn btn--sm" onClick={() => setNaming({ profile: null })}>
            <Plus size={14} /> Save current settings
          </button>
        </div>
      </div>
      <ul className="gprof__list" ref={cards}>
        {data && !list.length && (
          <li key="none" data-move-key="none" className="gnote gprof__none">Save how {p.name} is set now to switch back any time or send it to a friend</li>
        )}
        {list.map((x) => (
          <li key={x.id} data-move-key={x.id} className="card gprof__card">
            <div className="gprof__head">
              <h4 className="gprof__name">{x.name}</h4>
              <Menu
                label={`${x.name} options`}
                items={[
                  { label: "Rename", icon: <Pencil size={15} />, onSelect: () => setNaming({ profile: x }) },
                  {
                    label: "Save current settings here",
                    icon: <FloppyDisk size={15} />,
                    disabled: x.on,
                    onSelect: () => work("Saving", () => api.gtaProfileSave(p.id, x.name, cardOf(hub), x.id).then(reread).then(() => toast({ title: `${x.name} has your current settings now`, tone: "ok" })).catch(fail("Couldn't save it"))),
                  },
                  "separator",
                  { label: "Delete", icon: <Trash size={15} />, danger: true, onSelect: () => setDel(x) },
                ]}
                trigger={(t) => (
                  <IconButton size="sm" label="More options" {...t}>
                    <DotsThree size={18} weight="bold" />
                  </IconButton>
                )}
              />
            </div>
            <p className="gprof__what">{profileSummary(x)}</p>
            {x.fromCode && <p className="gprof__from">From a friend{x.gpu && ` with ${aCard(x.gpu)}`}</p>}
            <div className="gprof__foot">
              {x.on ? (
                <span className="gprof__on gfade"><CheckCircle size={16} weight="fill" aria-hidden="true" /> In use</span>
              ) : (
                <button className="btn btn--sm gfade" disabled={!!busy} onClick={() => work("Switching", () => wear(x.id, x.name, p.id))}>Use this</button>
              )}
              <button className="btn btn--ghost btn--sm" onClick={() => setSharing(x)}>Share</button>
            </div>
          </li>
        ))}
      </ul>

      <NameProfile
        target={naming}
        build={p.name}
        onClose={() => setNaming(null)}
        onDone={(name) => {
          const x = naming?.profile;
          setNaming(null);
          work("Saving", () => (x ? api.gtaProfileRename(x.id, name) : api.gtaProfileSave(p.id, name, cardOf(hub))).then(reread).then(() => (x ? undefined : toast({ title: `${name} is saved`, tone: "ok" }))).catch(fail("Couldn't save it")));
        }}
      />
      <ShareProfile profile={sharing} build={p.name} onClose={() => setSharing(null)} />
      <UseCode
        hub={hub}
        p={p}
        open={pasting}
        onClose={() => setPasting(false)}
        onAdded={(id, name, build, use) => {
          setPasting(false);
          onBuild(build);
          if (use) work("Switching", () => wear(id, name, build));
          else void reread().then(() => toast({ title: `${name} is in your profiles`, tone: "ok" }));
        }}
      />
      <ConfirmDialog
        open={!!del}
        danger
        title={`Delete “${del?.name ?? ""}”?`}
        description="Your settings stay as they are now"
        confirmLabel="Delete"
        onCancel={() => setDel(null)}
        onConfirm={() => {
          const x = del!;
          setDel(null);
          work("Deleting", () => api.gtaProfileDelete(x.id).then(reread).catch(fail("Couldn't delete it")));
        }}
      />
    </section>
  );
}

function NameProfile({ target, build, onClose, onDone }: { target: { profile: GtaProfile | null } | null; build: string; onClose: () => void; onDone: (name: string) => void }) {
  const [name, setName] = useState("");
  const [seen, setSeen] = useState<typeof target>(null);
  if (target !== seen) {
    setSeen(target);
    if (target) setName(target.profile?.name ?? "");
  }
  const ok = !!name.trim();
  const renaming = !!target?.profile;
  return (
    <Dialog
      open={!!target}
      onClose={onClose}
      title={renaming ? "Rename profile" : "Save current settings"}
      description={renaming ? undefined : `How ${build} looks and runs without your controls. Resolution, upscaling and frame rate count for all your builds`}
      footer={
        <>
          <button className="btn btn--ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" disabled={!ok} onClick={() => onDone(name.trim())}>Save</button>
        </>
      }
    >
      <input className="input gprof__field" autoFocus maxLength={28} placeholder="Smooth" aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && ok && onDone(name.trim())} />
    </Dialog>
  );
}

const FEW = 8;
/** What's in it, the first few until asked for all. */
function Lines({ lines }: { lines: GtaProfileLine[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? lines : lines.slice(0, FEW);
  return (
    <>
      <dl className="gprof__lines">
        {shown.map((l) => (
          <div key={l.key}>
            <dt>{l.label}</dt>
            <dd>{l.value}</dd>
          </div>
        ))}
      </dl>
      {lines.length > shown.length && (
        <button className="btn btn--ghost btn--sm gprof__more" onClick={() => setAll(true)}>Show {lines.length - shown.length} more</button>
      )}
    </>
  );
}

function ShareProfile({ profile, build, onClose }: { profile: GtaProfile | null; build: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ["gta", "options", "code", profile?.id, profile?.name], queryFn: () => api.gtaProfileCode(profile!.id), enabled: !!profile, gcTime: 0 });
  const [copied, setCopied] = useState(false);
  const fail = useFail();
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(t);
  }, [copied]);
  const left = q.data?.leftOut ?? 0;
  return (
    <Dialog open={!!profile} onClose={onClose} title={`Share ${profile?.name ?? ""}`} description={`Send this code to a friend who plays with ${build}`} footer={<button className="btn btn--ghost" onClick={onClose}>Close</button>}>
      {profile && (
        <>
          <div className="gprof__code">
            <input className="input" readOnly aria-label="Code" value={q.data?.code ?? (q.isError ? "Couldn't make the code" : "")} onFocus={(e) => e.target.select()} />
            <button className="btn btn--primary" disabled={!q.data} onClick={() => navigator.clipboard.writeText(q.data!.code).then(() => setCopied(true)).catch(fail("Couldn't copy it"))}>
              {copied ? <Check size={16} weight="bold" /> : <Copy size={16} />} {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <div className="gprof__notes">
            <p className="gnote">They see the name{profile.gpu && ` and that it was made on ${aCard(profile.gpu)}`}</p>
            {left > 0 && <p className="gnote">{left} {left === 1 ? "setting stays" : "settings stay"} out, like memory limits that are different for every card</p>}
          </div>
          <Lines key={profile.id} lines={allLines(profile)} />
        </>
      )}
    </Dialog>
  );
}

function UseCode({ hub, p, open, onClose, onAdded }: { hub: GtaHub; p: GtaProjectView; open: boolean; onClose: () => void; onAdded: (id: string, name: string, build: string, use: boolean) => void }) {
  const [text, setText] = useState("");
  const [asked, setAsked] = useState("");
  const [keep, setKeep] = useState<boolean | null>(null);
  const [was, setWas] = useState(false);
  const [busy, setBusy] = useState(false);
  const note = useId();
  const fail = useFail();
  if (open !== was) {
    setWas(open);
    if (open) {
      setText("");
      setAsked("");
      setKeep(null);
    }
  }
  // Typed by hand it's read once the typing stops.
  useEffect(() => {
    const t = window.setTimeout(() => setAsked(text.trim()), 200);
    return () => window.clearTimeout(t);
  }, [text]);
  const q = useQuery({ queryKey: ["gta", "options", "read", p.id, asked], queryFn: () => api.gtaCodeRead(asked, p.id), enabled: open && !!asked, retry: false, gcTime: 0 });
  const c = asked && asked === text.trim() ? q.data : undefined;
  const pc = useMemo(() => thisPc(hub), [hub]);
  const name = (id: string | null) => hub.projects.find((x) => x.id === id)?.name ?? null;
  const mine = hub.settings.resolution;
  const differs = !!c && c.shared.resolution !== mine;
  const keeping = differs && (keep ?? tooBig(c.shared.resolution, pc.screen));
  const add = (use: boolean) => {
    setBusy(true);
    api
      .gtaCodeAdd(asked, p.id, keeping)
      .then((id) => onAdded(id, c!.name || "From a friend", c!.build, use))
      .catch(fail("Couldn't use the code"))
      .finally(() => setBusy(false));
  };
  const paste = () => navigator.clipboard.readText().then((t) => { setText(t); setAsked(t.trim()); }).catch(fail("Couldn't paste"));
  const here = c ? name(c.build) ?? p.name : p.name;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={c ? c.name || "From a friend" : "Use a code"}
      description={c ? `Settings for ${here}` : "Paste a friend's code to see what's in it before anything changes"}
      footer={
        <>
          <button className="btn btn--ghost" onClick={onClose}>Cancel</button>
          {c && <button className="btn" disabled={busy} onClick={() => add(false)}>Save for later</button>}
          <button className="btn btn--primary" disabled={!c || busy} onClick={() => add(true)}>Use these settings</button>
        </>
      }
    >
      <div className="gprof__code">
        <input className="input" autoFocus placeholder="STELLAR" aria-label="Code" aria-describedby={note} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
        <button className="btn" onClick={() => void paste()}>Paste</button>
      </div>
      <div id={note} role="status" className="gprof__notes">
        {asked && q.isError && !q.isFetching && <p className="gprof__bad">{(q.error as Error).message}</p>}
        {c && codeNotes(c, pc, cardOf(hub), { here, madeFor: name(c.madeFor) }).map((n) => <p key={n} className="gnote">{n}</p>)}
      </div>
      {c && (
        <>
          <Lines key={asked} lines={allLines(keeping ? { ...c, shared: { ...c.shared, resolution: mine } } : c)} />
          {differs && (
            <SettingRow label="Keep my resolution" desc={tooBig(c.shared.resolution, pc.screen) ? "The one in the code is bigger than your screen" : mine ? mine.replace("x", " × ") : "The build's own"}>
              <Switch checked={keeping} label="Keep my resolution" onChange={setKeep} />
            </SettingRow>
          )}
        </>
      )}
    </Dialog>
  );
}
