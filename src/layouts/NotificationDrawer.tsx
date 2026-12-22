import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Bell, BellOff, CheckCheck, Gamepad2, RefreshCw, Tag, Trash2, AlertTriangle, Sparkles, Info, Settings } from "@/components/icons";
import { useNotifications, qk } from "@/hooks/useData";
import { useUi } from "@/stores/ui";
import { api } from "@/services/api";
import { attempt } from "@/utils/attempt";
import { relativeTime } from "@/utils/format";
import type { AppNotification, NotificationCategory } from "@/types";

const ICON: Record<NotificationCategory, typeof Bell> = {
  newGames: Gamepad2,
  wishlist: Tag,
  scan: RefreshCw,
  launch: AlertTriangle,
  appUpdates: Sparkles,
  system: Info,
};

/** Today, Yesterday, then Earlier: enough to scan without reading every timestamp. */
function groupByDay(items: AppNotification[]) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const today = start.getTime();
  const yesterday = today - 86_400_000;
  const groups: { label: string; items: AppNotification[] }[] = [
    { label: "Today", items: [] },
    { label: "Yesterday", items: [] },
    { label: "Earlier", items: [] },
  ];
  for (const n of items) {
    const t = new Date(n.createdAt).getTime();
    groups[t >= today ? 0 : t >= yesterday ? 1 : 2].items.push(n);
  }
  return groups.filter((g) => g.items.length);
}

/** Floating panel under the bell in the title bar. */
export function NotificationDrawer() {
  const open = useUi((s) => s.notificationsOpen);
  const setOpen = useUi((s) => s.setNotificationsOpen);
  const { data = [] } = useNotifications();
  const qc = useQueryClient();
  const nav = useNavigate();
  const ref = useRef<HTMLDivElement>(null);
  // Stay on screen a moment after closing so the panel can fade out.
  const [shown, setShown] = useState(open);
  useEffect(() => {
    if (open) return setShown(true);
    const t = window.setTimeout(() => setShown(false), 140);
    return () => window.clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    // A click anywhere else closes it; the bell toggles it itself.
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t || ref.current?.contains(t) || t.closest("[data-notif-trigger]")) return;
      setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open, setOpen]);

  if (!open && !shown) return null;
  const refresh = () => qc.invalidateQueries({ queryKey: qk.notifications });
  const unread = data.filter((n) => !n.read);
  const go = (path: string) => {
    nav(path);
    setOpen(false);
  };

  return (
    <aside className={`notifs ${open ? "" : "is-closing"}`} role="dialog" aria-label="Notifications" tabIndex={-1} ref={ref}>
      <div className="notifs__in" data-morph="height">
        <header className="notifs__head">
          <h2 className="notifs__title">
            Notifications
            {unread.length > 0 && <span className="notifs__count">{unread.length} new</span>}
          </h2>
          <div className="notifs__actions">
            <button className="icon-btn icon-btn--sm" aria-label="Mark all as read" data-tip="Mark all as read" disabled={!unread.length} onClick={() => void attempt(api.markNotificationsRead(null)).then(refresh)}>
              <CheckCheck size={18} />
            </button>
            <button className="icon-btn icon-btn--sm" aria-label="Clear all" data-tip="Clear all" disabled={!data.length} onClick={() => void attempt(api.clearNotifications()).then(refresh)}>
              <Trash2 size={16} />
            </button>
            <button className="icon-btn icon-btn--sm" aria-label="Notification settings" data-tip="Notification settings" onClick={() => go("/settings/notifications")}>
              <Settings size={16} />
            </button>
          </div>
        </header>

        <div className="notifs__body">
          {data.length === 0 ? (
            <div className="notifs__empty" role="status">
              <BellOff size={26} aria-hidden="true" />
              <strong>You're all caught up</strong>
              <span>New games, price drops and updates show up here</span>
            </div>
          ) : (
            groupByDay(data).map((g) => (
              <section key={g.label} className="notifs__group" aria-label={g.label}>
                <h3 className="notifs__label">{g.label}</h3>
                <ul>
                  {g.items.map((n) => {
                    const Icon = ICON[n.category] ?? Bell;
                    return (
                      <li key={n.id}>
                        <button
                          className="notif"
                          data-unread={!n.read || undefined}
                          data-link={n.link ? "" : undefined}
                          onClick={() => {
                            void api.markNotificationsRead([n.id]).then(refresh, () => {});
                            if (n.link) go(n.link);
                          }}
                        >
                          <span className="notif__icon" aria-hidden="true">
                            <Icon size={18} />
                          </span>
                          <span className="notif__text">
                            <span className="notif__title">
                              {n.title}
                              {!n.read && <span className="sr-only"> (unread)</span>}
                            </span>
                            {n.body && <span className="notif__body">{n.body}</span>}
                          </span>
                          <span className="notif__time">{relativeTime(n.createdAt)}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))
          )}
        </div>
      </div>
    </aside>
  );
}
