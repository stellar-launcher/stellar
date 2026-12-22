import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { calmMotion } from "@/utils/motion";
import { createPortal } from "react-dom";
import { X } from "@/components/icons";

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface Props {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children?: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  role?: "dialog" | "alertdialog";
  /** Edge to edge at the top, above the title. */
  hero?: ReactNode;
  className?: string;
}

/** How long a dialog takes to fade away (components.css, dialog-out). */
const CLOSE_MS = 140;

/** Modal dialog with focus trap, Escape to close and focus restore; it keeps showing its last content while it fades out. */
export function Dialog(props: Props) {
  const { open, onClose } = props;
  const shown = useRef(props);
  if (open) shown.current = props;
  const { title, description, children, footer, wide, hero, className, role = "dialog" } = open ? props : shown.current;
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  useEffect(() => {
    if (open || !mounted) return;
    const t = window.setTimeout(() => setMounted(false), CLOSE_MS);
    return () => window.clearTimeout(t);
  }, [open, mounted]);
  const ref = useRef<HTMLDivElement>(null);
  useGlideHeight(ref, open);
  const titleId = useId();
  const descId = useId();
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const el = ref.current;
    const first = el?.querySelector<HTMLElement>("[data-autofocus]") ?? el?.querySelectorAll<HTMLElement>(FOCUSABLE)[1] ?? el;
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      // A dropdown open over it gets the key first, and of two dialogs only the one on top.
      if (document.querySelector(".menu:not(.is-closing)")) return;
      const all = document.querySelectorAll(".dialog-backdrop:not(.is-closing) > .dialog");
      if (all.length && all[all.length - 1] !== el) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        close.current();
      }
      if (e.key === "Tab" && el) {
        const items = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)];
        if (!items.length) return;
        const a = items[0];
        const b = items[items.length - 1];
        if (e.shiftKey && document.activeElement === a) {
          e.preventDefault();
          b.focus();
        } else if (!e.shiftKey && document.activeElement === b) {
          e.preventDefault();
          a.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      prev?.focus?.();
    };
  }, [open]);

  // Enter in a text field presses the main button, like a form.
  const onEnter = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const t = e.target;
    if (e.key !== "Enter" || e.defaultPrevented || e.nativeEvent.isComposing || !(t instanceof HTMLInputElement)) return;
    if (!["text", "number", "url"].includes(t.type) || t.getAttribute("role") === "combobox") return;
    const main = ref.current?.querySelector<HTMLButtonElement>(".dialog__footer .btn--primary:not(:disabled)");
    if (!main) return;
    e.preventDefault();
    main.click();
  };

  if (!open && !mounted) return null;
  return createPortal(
    <div className={`dialog-backdrop ${open ? "" : "is-closing"}`} onMouseDown={(e) => open && e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        className={`dialog ${wide ? "dialog--wide" : ""} ${className ?? ""}`}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        onKeyDown={onEnter}
      >
        {hero}
        <div className="dialog__header">
          <h2 id={titleId} className="dialog__title">
            {title}
          </h2>
          <button className="close-x" onClick={onClose} aria-label="Close dialog">
            <X size={20} />
          </button>
        </div>
        <div className="dialog__body">
          {description && (
            <p id={descId} className="muted">
              {description}
            </p>
          )}
          {children}
        </div>
        {footer && <div className="dialog__footer">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/** Starts a form afresh each time its dialog opens, from how things are now. */
export function useFresh(open: boolean, start: () => void) {
  const [was, setWas] = useState(open);
  if (open === was) return;
  setWas(open);
  if (open) start();
}

interface ConfirmProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({ open, title, description, confirmLabel = "Confirm", danger, onConfirm, onCancel }: ConfirmProps) {
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      title={title}
      description={description}
      role="alertdialog"
      footer={
        <>
          <button className="btn" onClick={onCancel} data-autofocus>
            Cancel
          </button>
          <button className={`btn ${danger ? "btn--danger" : "btn--primary"}`} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </>
      }
    />
  );
}

/** How long a dialog takes to grow or shrink to what's in it now. */
const GLIDE_MS = 300;

/** Glides the dialog to its new height when its content changes size, except at first or with Reduce motion. */
function useGlideHeight(ref: React.RefObject<HTMLDivElement | null>, open: boolean) {
  useEffect(() => {
    const el = ref.current;
    if (!open || !el || typeof ResizeObserver === "undefined") return;
    let last = el.offsetHeight;
    let gliding: Animation | null = null;
    const still = () => calmMotion();
    const ro = new ResizeObserver(() => {
      if (gliding) return;
      const now = el.offsetHeight;
      const from = last;
      last = now;
      if (Math.abs(now - from) < 3 || still()) return;
      // Runs before the new size is drawn: the old height is the first frame, so nothing jumps.
      gliding = el.animate([{ height: `${from}px` }, { height: `${now}px` }], { duration: GLIDE_MS, easing: "cubic-bezier(0.62, 0, 0.28, 1)" });
      const end = () => {
        gliding = null;
        last = el.offsetHeight;
      };
      gliding.finished.then(end, end);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      gliding?.cancel();
    };
  }, [ref, open]);
}
