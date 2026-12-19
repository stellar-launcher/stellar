// GTA VI hub: community compatibility results from PortWatch VI.
import { Chips } from "@/components/ui/Chips";
import { useMemo, useState } from "react";
import { Select } from "@/components/ui/Select";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowSquareOut, ArrowsClockwise, MagnifyingGlass } from "@/components/icons";
import { api } from "@/services/api";
import { useUi } from "@/stores/ui";
import { IconButton, Stat } from "@/components/ui/Controls";
import { relativeTime } from "@/utils/format";
import type { GtaHub } from "@/types";
import { STAGES, Score, gk, parsePort, useLatest, usePort, type PortBuild } from "./shared";
import { ProjectAction } from "./Projects";
import { SkelRows } from "@/components/ui/Skeleton";

type Show = "testing" | "all";
type Sort = "score" | "fps" | "testers" | "stability";

const STAGE_ORDER = ["groundwork", "loads", "boots", "menu", "world", "playable", "complete"];

function Stage({ reached }: { reached: string | null }) {
  const n = Math.max(0, STAGE_ORDER.indexOf(reached ?? "groundwork"));
  const text = STAGES[reached ?? "groundwork"] ?? reached;
  return (
    <span className="gstage" data-tip={`Gets as far as: ${text}`}>
      <span className="gstage__track" aria-hidden="true">
        {STAGE_ORDER.slice(1, 6).map((s, i) => (
          <span key={s} className={i < n ? "is-on" : ""} />
        ))}
      </span>
      <span className="gstage__text">{text}</span>
    </span>
  );
}

export function PortStatusTab({ hub }: { hub: GtaHub }) {
  const q = usePort();
  const qc = useQueryClient();
  const latest = useLatest();
  const [show, setShow] = useState<Show>("testing");
  const [sort, setSort] = useState<Sort>("score");
  const [vendor, setVendor] = useState<string>("any");
  const [minEvidence, setMinEvidence] = useState(true);
  const [search, setSearch] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const inStellar = useMemo(() => Object.fromEntries(hub.projects.filter((p) => p.portwatch).map((p) => [p.portwatch!, p])), [hub.projects]);
  const vendorName: Record<string, string> = { NVIDIA: "nvidia", AMD: "amd", Intel: "intel" };

  const rows = useMemo(() => {
    let b = q.data?.builds ?? [];
    if (show === "testing") b = b.filter((x) => x.status === "testing");
    if (minEvidence) b = b.filter((x) => x.withEvidence >= 5 || inStellar[x.key]);
    if (vendor !== "any") b = b.filter((x) => x.vendors.some((v) => vendorName[v] === vendor));
    if (search.trim()) {
      const s = search.trim().toLowerCase();
      b = b.filter((x) => x.name.toLowerCase().includes(s) || (x.repo ?? "").toLowerCase().includes(s));
    }
    const key = (x: PortBuild) =>
      sort === "fps" ? x.fps ?? -1 : sort === "testers" ? x.testers : sort === "stability" ? (x.crashesPerHour == null ? -99 : -x.crashesPerHour) : x.score ?? -1;
    return [...b].sort((a, c) => key(c) - key(a) || c.testers - a.testers);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data, show, sort, vendor, minEvidence, search, inStellar]);

  const refresh = async () => {
    setRefreshing(true);
    try {
      const v = await api.gtaPortStatus(true);
      qc.setQueryData(gk.port, parsePort(v));
    } catch (e) {
      // The list keeps what it had; say the refresh didn't go through.
      useUi.getState().toast({ title: "Couldn't refresh", body: String((e as Error)?.message ?? e), tone: "danger" });
    }
    setRefreshing(false);
  };

  if (q.isLoading) return <SkelRows count={3} thumb="none" label="Loading community results" />;
  if (q.isError || !q.data) return <p className="faint">{(q.error as Error)?.message}</p>;
  const d = q.data;
  const testing = d.builds.filter((b) => b.status === "testing" && b.score != null).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const leader = testing[0];
  const top3 = testing.slice(0, 3);
  const avg = top3.length ? top3.reduce((s, b) => s + (b.score ?? 0), 0) / top3.length : 0;
  const playable = d.builds.filter((b) => b.status === "testing" && b.reached === "playable").length;

  return (
    <div className="gstack gstack--tight">
      <div className="stats gstats">
        <Stat label="Leading build" value={leader?.name ?? "–"} hint={leader ? `Score ${Math.round(leader.score ?? 0)}, top three average ${Math.round(avg)}` : undefined} />
        <Stat label="Playable now" value={playable} />
        <Stat label="Testers" value={d.testers.toLocaleString()} hint={`${d.reports.toLocaleString()} reports`} />
        <Stat label="Last updated" value={d.updated ? relativeTime(Date.parse(d.updated)) : "–"} hint="From PortWatch VI" />
      </div>

      <div className="gbar">
        <Chips
          label="Builds"
          value={show}
          onChange={setShow}
          options={[
            { value: "testing", label: "In testing" },
            { value: "all", label: "Include retired" },
          ]}
        />
        <Select className="input gselect" value={vendor} onChange={(e) => setVendor(e.target.value)} aria-label="Graphics card">
          <option value="any">Any graphics card</option>
          <option value="nvidia">NVIDIA</option>
          <option value="amd">AMD</option>
          <option value="intel">Intel</option>
        </Select>
        <Select className="input gselect" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort by">
          <option value="score">Best score</option>
          <option value="fps">Highest FPS</option>
          <option value="testers">Most testers</option>
          <option value="stability">Fewest crashes</option>
        </Select>
        <label className="check">
          <input type="checkbox" checked={minEvidence} onChange={(e) => setMinEvidence(e.target.checked)} /> Well tested only
        </label>
        <span className="gbar__spacer" />
        <div className="search gsearch">
          <MagnifyingGlass size={15} aria-hidden="true" />
          <input className="input" type="search" placeholder="Search builds" aria-label="Search builds" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <IconButton outline label="Refresh results" onClick={refresh} disabled={refreshing}>
          <ArrowsClockwise size={16} className={refreshing ? "gspin" : ""} />
        </IconButton>
      </div>

      <div className="card card--flush gport-wrap">
        <table className="table gport">
          <thead>
            <tr>
              <th className="num">#</th>
              <th>Build</th>
              <th>Score</th>
              <th>Gets as far as</th>
              <th className="num">FPS</th>
              <th className="num">Memory</th>
              <th className="num">Crashes an hour</th>
              <th className="num">Testers</th>
              <th><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((b, i) => {
              const p = inStellar[b.key];
              return (
                <tr key={b.key} className={b.status !== "testing" ? "is-retired" : ""}>
                  <td className="num faint">{i + 1}</td>
                  <td>
                    <div className="gport__name">
                      {b.name}
                      {p && <span className="gflag is-ok">In Stellar</span>}
                      {b.status !== "testing" && <span className="gflag">Retired</span>}
                    </div>
                    <div className="gport__sub">{b.repo ?? "Source not public"}{b.vendors.length > 0 && ` · ${b.vendors.join(", ")}`}</div>
                  </td>
                  <td><Score score={b.score} /></td>
                  <td><Stage reached={b.reached} /></td>
                  <td className="num">
                    {b.fps != null ? b.fps.toFixed(0) : "–"}
                    {b.fpsRange && b.fps != null && <div className="gport__sub">{b.fpsRange[0].toFixed(0)}–{b.fpsRange[1].toFixed(0)}</div>}
                  </td>
                  <td className="num">{b.vramGb != null ? `${b.vramGb} GB` : "–"}{b.ramGb != null && <div className="gport__sub">{b.ramGb} GB RAM</div>}</td>
                  <td className="num">{b.crashesPerHour != null ? b.crashesPerHour.toFixed(2) : "–"}</td>
                  <td className="num">{b.testers.toLocaleString()}<div className="gport__sub">{b.withEvidence} with proof</div></td>
                  <td className="gport__act">
                    {p ? (
                      p.installed ? <Link className="btn btn--sm" to={`/gta6/builds/${p.id}`}>Open</Link> : <ProjectAction p={p} latest={latest[p.id]} hub={hub} size="sm" />
                    ) : b.repo ? (
                      <IconButton size="sm" label={`${b.name} on GitHub`} onClick={() => api.openExternal(`https://github.com/${b.repo}`)}><ArrowSquareOut size={15} /></IconButton>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && <p className="faint gpad">No builds match these filters</p>}
      </div>
      <p className="gfoot">
        Player reports from PortWatch VI <button className="glink" onClick={() => api.openExternal("https://portwatch-vi.xyz/lab/")}>Report a test</button>
      </p>
    </div>
  );
}
