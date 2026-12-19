import { CheckCircle2, Info, AlertTriangle, XCircle, X } from "@/components/icons";
import { useUi } from "@/stores/ui";

const ICONS = { info: Info, ok: CheckCircle2, warn: AlertTriangle, danger: XCircle };

export function Toasts() {
  const toasts = useUi((s) => s.toasts);
  const dismiss = useUi((s) => s.dismissToast);
  return (
    <div className="toasts" aria-live="polite" aria-relevant="additions">
      {toasts.map((t) => {
        const Icon = ICONS[t.tone ?? "info"];
        return (
          <div key={t.id} className="toast-slot" data-leaving={t.leaving || undefined}>
          <div className="toast" role={t.tone === "danger" ? "alert" : "status"}>
            <Icon size={18} aria-hidden="true" style={{ color: `var(--${t.tone === "ok" ? "ok" : t.tone === "warn" ? "warn" : t.tone === "danger" ? "danger" : "text-2"})`, flexShrink: 0, marginTop: 2 }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="toast__title">{t.title}</div>
              {t.body && <div className="toast__body">{t.body}</div>}
              {t.action && (
                <button
                  className="btn btn--sm toast__action"
                  onClick={() => {
                    t.action!.run();
                    dismiss(t.id);
                  }}
                >
                  {t.action.label}
                </button>
              )}
            </div>
            <button className="close-x close-x--sm" aria-label="Dismiss notification" onClick={() => dismiss(t.id)}>
              <X size={14} />
            </button>
          </div>
          </div>
        );
      })}
    </div>
  );
}
