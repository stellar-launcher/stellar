import { useState, type ReactNode } from "react";

/** Opens and closes in place by growing its height; the content is drawn only while open or closing. */
export function Fold({ open, children, className = "" }: { open: boolean; children: ReactNode; className?: string }) {
  const [drawn, setDrawn] = useState(open);
  if (open && !drawn) setDrawn(true);
  return (
    <div
      className={`fold ${className}`}
      data-open={open || undefined}
      inert={!open || undefined}
      onTransitionEnd={(e) => {
        if (e.target === e.currentTarget && e.propertyName === "grid-template-rows" && !open) setDrawn(false);
      }}
    >
      <div className="fold__in">{drawn && children}</div>
    </div>
  );
}
