import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Dialog } from "@/components/ui/Dialog";
import { api, isDesktop } from "@/services/api";
import { qk } from "@/hooks/useData";
import { PlatformBadge } from "@/components/game/PlatformBadge";
import { formatBytes } from "@/utils/format";
import { EmptyState } from "@/components/ui/Controls";
import { CheckCircle2 } from "@/components/icons";
import { attempt } from "@/utils/attempt";

export function useDuplicates() {
  return useQuery({ queryKey: qk.duplicates, queryFn: api.findDuplicates, enabled: isDesktop });
}

/** Lets the user merge the same game installed through several platforms, choosing which launcher to use. */
export function DuplicatesDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data = [] } = useDuplicates();
  const qc = useQueryClient();
  const refresh = () => {
    qc.invalidateQueries({ queryKey: qk.duplicates });
    qc.invalidateQueries({ queryKey: qk.games });
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide
      title="Possible duplicates"
      description="Merge games you have in more than one launcher without uninstalling anything"
      footer={<button className="btn" onClick={onClose}>Done</button>}
    >
      {data.length === 0 ? (
        <EmptyState icon={<CheckCircle2 size={28} />} title="No duplicates">Every game in your library appears once</EmptyState>
      ) : (
        data.map((grp) => (
          <div key={grp.key} className="card" style={{ padding: 16 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <strong>{grp.games[0].title}</strong>
              <button className="btn btn--sm btn--ghost" onClick={() => attempt(api.dismissDuplicate(grp.key)).then(refresh)}>
                Keep separate
              </button>
            </div>
            <div className="rows">
              {grp.games.map((g) => (
                <div className="row" key={g.id} style={{ minHeight: 44 }}>
                  <span style={{ flex: 1 }}>
                    <PlatformBadge platform={g.source} />
                  </span>
                  <span className="muted" style={{ width: 120 }}>{g.installed ? "Installed" : "Not installed"}</span>
                  <span className="muted" style={{ width: 90 }}>{formatBytes(g.installSize)}</span>
                  <button
                    className="btn btn--sm"
                    onClick={() => attempt(api.mergeGames(g.id, grp.games.map((x) => x.id))).then(refresh)}
                    aria-label={`Merge and launch ${g.title} with ${g.source}`}
                  >
                    Merge and play with this
                  </button>
                </div>
              ))}
            </div>
          </div>
        ))
      )}
    </Dialog>
  );
}
