import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Copy, FileDown, FolderOpen, LifeBuoy, RefreshCw, ScrollText } from "@/components/icons";
import { api, isDesktop } from "@/services/api";
import { qk } from "@/hooks/useData";
import { useUi } from "@/stores/ui";
import { Dialog } from "@/components/ui/Dialog";
import { Fold } from "@/components/ui/Fold";
import { EmptyState, Switch } from "@/components/ui/Controls";
import { formatBytes } from "@/utils/format";
import { SkelLines } from "@/components/ui/Skeleton";
import { attempt } from "@/utils/attempt";

const FAQ: { q: string; a: string }[] = [
  {
    q: "A game I own isn't showing up",
    a: "Check its launcher is on in Settings under Library and press F5 to scan again or add it by hand in Library",
  },
  {
    q: "Why does a game open its launcher first?",
    a: "Games start through their own launcher so sign in, cloud saves and updates keep working",
  },
  {
    q: "Why is my playtime different from Steam's?",
    a: "Stellar measures time while a game runs and keeps Steam's own numbers apart without adding them up",
  },
  {
    q: "A session wasn't recorded",
    a: "Some anti cheat launchers hide the game from Stellar but you can add a session by hand on the game's page",
  },
  {
    q: "The same game shows up twice",
    a: "Merge them in Library under Review duplicates and undo it any time on the game's page",
  },
  {
    q: "Does Stellar upload my library?",
    a: "No, everything stays on this PC and online extras are up to you in Settings under Privacy",
  },
];

export function SupportPage() {
  const toast = useUi((s) => s.toast);
  const info = useQuery({ queryKey: qk.appInfo, queryFn: api.appInfo, enabled: isDesktop });
  const [logsOpen, setLogsOpen] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);
  const i = info.data;

  const copyInfo = () => {
    if (!i) return;
    const text = `Stellar ${i.version}\n${i.os} ${i.osVersion} (${i.arch})\nGames: ${i.gameCount}\nSchema: v${i.schemaVersion}`;
    navigator.clipboard.writeText(text).then(() => toast({ title: "Copied app details", tone: "ok" }));
  };

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Help and support</h1>
        </div>
      </div>

      {!isDesktop ? (
        <EmptyState icon={<LifeBuoy size={26} />} title="Support tools run in the desktop app" />
      ) : (
        <div className="help-actions">
          <button className="help-action" onClick={() => setLogsOpen(true)}>
            <span className="help-action__icon" aria-hidden="true">
              <ScrollText size={20} />
            </span>
            <strong>View logs</strong>
            <span>See what Stellar has been doing</span>
          </button>
          <button className="help-action" onClick={() => setDiagOpen(true)}>
            <span className="help-action__icon" aria-hidden="true">
              <FileDown size={20} />
            </span>
            <strong>Export diagnostics</strong>
            <span>A report you can read first</span>
          </button>
          <button className="help-action" onClick={() => attempt(api.startScan(), "Scanning for games")}>
            <span className="help-action__icon" aria-hidden="true">
              <RefreshCw size={20} />
            </span>
            <strong>Rescan library</strong>
            <span>Look for new and removed games</span>
          </button>
          <button className="help-action" onClick={() => i && attempt(api.openPath(i.dataDir))} disabled={!i}>
            <span className="help-action__icon" aria-hidden="true">
              <FolderOpen size={20} />
            </span>
            <strong>Data folder</strong>
            <span>Your database and settings</span>
          </button>
        </div>
      )}

      <div className="help-layout">
        <section aria-labelledby="h-faq">
          <h2 id="h-faq" className="section-title help-title">
            Common questions
          </h2>
          <div className="faq">
            {FAQ.map((f) => (
              <Question key={f.q} q={f.q} a={f.a} />
            ))}
          </div>
        </section>

        {isDesktop && (
          <aside aria-labelledby="h-about">
            <h2 id="h-about" className="section-title help-title">
              This installation
            </h2>
            <div className="help-info">
              {i ? (
                <dl>
                  {[
                    ["Version", i.version],
                    ["Windows", `${i.osVersion} (${i.arch})`],
                    ["Games", String(i.gameCount)],
                    ["Play sessions", String(i.sessionCount)],
                    ["Database", formatBytes(i.dbSizeBytes)],
                    ["Artwork cache", formatBytes(i.cacheSizeBytes)],
                  ].map(([k, v]) => (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <dl role="status" aria-busy="true" aria-label="Loading">
                  {[34, 52, 22, 30, 26, 30].map((w, n) => (
                    <div key={n}>
                      <span className="skel skel--line" style={{ width: `${28 + (n % 3) * 8}%` }} />
                      <span className="skel skel--line" style={{ width: `${w}%` }} />
                    </div>
                  ))}
                </dl>
              )}
              <div className="help-info__actions">
                <button className="btn btn--sm" onClick={copyInfo} disabled={!i}>
                  <Copy size={14} /> Copy details
                </button>
                <button className="btn btn--sm btn--ghost" onClick={() => i && attempt(api.openPath(i.logDir))} disabled={!i}>
                  <FolderOpen size={14} /> Log folder
                </button>
              </div>
            </div>
            <nav className="help-links" aria-label="Legal">
              <Link to="/legal">Legal</Link>
              <Link to="/legal/security">Report a security issue</Link>
              <Link to="/settings/advanced">Reset settings</Link>
            </nav>
          </aside>
        )}
      </div>

      {logsOpen && <LogsDialog onClose={() => setLogsOpen(false)} />}
      {diagOpen && <DiagnosticsDialog onClose={() => setDiagOpen(false)} />}
    </div>
  );
}

function LogsDialog({ onClose }: { onClose: () => void }) {
  const logs = useQuery({ queryKey: ["logs"], queryFn: () => api.readLogs(400) });
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title="Recent logs"
      description="The last 400 lines and they stay on this PC"
      footer={
        <>
          <button className="btn" onClick={() => logs.refetch()}><RefreshCw size={14} /> Refresh</button>
          <button className="btn btn--primary" onClick={onClose}>Close</button>
        </>
      }
    >
      <pre className="log-view" tabIndex={0} aria-label="Log output">
        {logs.isLoading ? <SkelLines count={10} widths={[72, 64, 80, 58, 76, 66, 84, 60, 70, 52]} /> : logs.isError ? (logs.error as Error).message : logs.data || "The log is empty"}
      </pre>
    </Dialog>
  );
}

function DiagnosticsDialog({ onClose }: { onClose: () => void }) {
  const toast = useUi((s) => s.toast);
  const [paths, setPaths] = useState(false);
  const report = useQuery({ queryKey: ["diagnostics", paths], queryFn: () => api.diagnosticsReport(paths) });
  const save = async () => {
    if (!report.data) return;
    const { save } = await import("@tauri-apps/plugin-dialog");
    const p = await save({ defaultPath: `stellar-diagnostics-${new Date().toISOString().slice(0, 10)}.txt`, filters: [{ name: "Text", extensions: ["txt"] }] });
    if (!p) return;
    try {
      await api.writeTextFile(p, report.data);
      toast({ title: "Diagnostics saved", tone: "ok", body: "Nothing was sent and it's yours to share" });
      onClose();
    } catch (e) {
      toast({ title: (e as Error).message, tone: "danger" });
    }
  };
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title="Export diagnostics"
      description="Stellar never sends it anywhere"
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" disabled={!report.data} onClick={save}>Save report</button>
        </>
      }
    >
      <div className="setting">
        <div className="setting__text">
          <div className="setting__label">Include file paths</div>
          <div className="setting__desc">Paths can contain your Windows user name</div>
        </div>
        <Switch label="Include file paths" checked={paths} onChange={setPaths} />
      </div>
      <pre className="log-view" tabIndex={0} aria-label="Report preview">
        {report.isLoading ? <SkelLines count={10} widths={[40, 62, 54, 70, 48, 66, 58, 74, 44, 60]} /> : report.isError ? (report.error as Error).message : report.data}
      </pre>
    </Dialog>
  );
}

function Question({ q, a }: { q: string; a: (typeof FAQ)[number]["a"] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="faq__item" data-open={open || undefined}>
      <button type="button" className="faq__q" aria-expanded={open} onClick={() => setOpen(!open)}>
        {q}
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      <Fold open={open}>
        <p>{a}</p>
      </Fold>
    </div>
  );
}
