import { useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Switch } from "@/components/ui/Controls";
import { DiscordLogo } from "@/components/icons";
import { NAV } from "@/app/nav";
import { DEFAULT_NAV, useSetting, useSettings } from "@/stores/settings";

/** One row's height plus the gap under it, in step with .nav-editor in games.css. */
const PITCH = 46;

/** The sidebar's items as one draggable list; Alt and the arrow keys move the focused row, and Discord always sits last. */
export function SidebarEditor() {
  const set = useSettings((s) => s.set);
  const order = useSetting("navOrder");
  const hidden = useSetting("navHidden");
  const ids = order.filter((id) => NAV[id]);
  const [drag, setDrag] = useState<{ id: string; from: number; dy: number } | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const startY = useRef(0);

  const target = drag ? Math.max(0, Math.min(ids.length - 1, drag.from + Math.round(drag.dy / PITCH))) : -1;
  // Where each row sits while one is dragged: the dragged row under the pointer, the rest shifted aside.
  const shift = (i: number) => {
    if (!drag) return 0;
    if (i === drag.from) return drag.dy;
    if (drag.from < target && i > drag.from && i <= target) return -PITCH;
    if (drag.from > target && i < drag.from && i >= target) return PITCH;
    return 0;
  };

  const moveTo = (from: number, to: number) => {
    if (from === to) return;
    const next = [...ids];
    const [id] = next.splice(from, 1);
    next.splice(to, 0, id);
    set("navOrder", next);
  };

  const down = (e: ReactPointerEvent<HTMLLIElement>, id: string, i: number) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    startY.current = e.clientY;
    setDrag({ id, from: i, dy: 0 });
  };
  const move = (e: ReactPointerEvent<HTMLLIElement>) => {
    if (!drag) return;
    const max = (ids.length - 1 - drag.from) * PITCH;
    const min = -drag.from * PITCH;
    setDrag({ ...drag, dy: Math.max(min - 12, Math.min(max + 12, e.clientY - startY.current)) });
  };
  const up = () => {
    if (!drag) return;
    const { from, dy } = drag;
    const to = target;
    // The dragged row settles into its new place from where the pointer left it, instead of jumping.
    const left = from * PITCH + dy - to * PITCH;
    setDrag(null);
    moveTo(from, to);
    requestAnimationFrame(() => {
      const row = list.current?.querySelector<HTMLElement>(`[data-id="${ids[from]}"]`);
      row?.animate([{ transform: `translateY(${left}px)` }, { transform: "none" }], { duration: 220, easing: "cubic-bezier(0.23, 1, 0.32, 1)" });
    });
  };
  const key = (e: KeyboardEvent<HTMLLIElement>, i: number) => {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const to = e.key === "ArrowUp" ? i - 1 : i + 1;
    if (to < 0 || to >= ids.length) return;
    moveTo(i, to);
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-id="${ids[i]}"]`)?.focus());
  };

  return (
    <div className="nav-editor">
      <ol ref={list} className="nav-editor__list" aria-label="Sidebar items, drag or press Alt and an arrow key to move one" style={{ height: (ids.length + 1) * PITCH - 6 }}>
        {ids.map((id, i) => {
          const n = NAV[id];
          const isHidden = hidden.includes(id);
          return (
            <li
              key={id}
              data-id={id}
              className="nav-editor__row"
              data-hidden={isHidden || undefined}
              data-dragging={drag?.id === id || undefined}
              data-moving={!!drag || undefined}
              tabIndex={0}
              aria-label={`${n.label}${isHidden ? ", hidden" : ""}`}
              style={{ top: i * PITCH, transform: `translateY(${shift(i)}px)` }}
              onPointerDown={(e) => down(e, id, i)}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={up}
              onKeyDown={(e) => key(e, i)}
            >
              <n.icon size={18} aria-hidden="true" />
              <span className="nav-editor__label">{n.label}</span>
              <Switch
                checked={!isHidden}
                label={`Show ${n.label} in the sidebar`}
                disabled={id === "library" && !isHidden}
                onChange={(on) => set("navHidden", on ? hidden.filter((x) => x !== id) : [...hidden, id])}
              />
            </li>
          );
        })}
        <li className="nav-editor__row" data-fixed="" data-hidden={hidden.includes("discord") || undefined} style={{ top: ids.length * PITCH }}>
          <DiscordLogo size={18} aria-hidden="true" />
          <span className="nav-editor__label">Discord</span>
          <Switch
            checked={!hidden.includes("discord")}
            label="Show Discord in the sidebar"
            onChange={(on) => set("navHidden", on ? hidden.filter((x) => x !== "discord") : [...hidden, "discord"])}
          />
        </li>
      </ol>
      <button
        type="button"
        className="btn btn--sm btn--ghost"
        onClick={() => {
          set("navOrder", DEFAULT_NAV);
          set("navHidden", []);
        }}
      >
        Reset sidebar
      </button>
    </div>
  );
}
