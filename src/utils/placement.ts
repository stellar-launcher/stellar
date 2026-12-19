// Where floating things (tooltips, menus) go: pure maths, so it can be tested without a window.

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
export interface Size {
  width: number;
  height: number;
}
export interface Point {
  left: number;
  top: number;
}

/** Keeps a value between two edges; when the thing is larger than the room it sits at the start. */
export function clamp(v: number, min: number, max: number) {
  return Math.max(min, Math.min(v, Math.max(min, max)));
}

export type TipSide = "top" | "bottom" | "left" | "right";

/** A tooltip beside its element: above by default, flipped when there's no room, kept inside the window. */
export function placeTip(el: Box, tip: Size, view: Size, side: TipSide = "top", gap = 8, margin = 8): Point & { side: TipSide } {
  const fitsAbove = el.top - gap - tip.height >= margin;
  const fitsBelow = el.top + el.height + gap + tip.height <= view.height - margin;
  const fitsLeft = el.left - gap - tip.width >= margin;
  const fitsRight = el.left + el.width + gap + tip.width <= view.width - margin;
  let s = side;
  if (s === "top" && !fitsAbove && fitsBelow) s = "bottom";
  else if (s === "bottom" && !fitsBelow && fitsAbove) s = "top";
  else if (s === "left" && !fitsLeft && fitsRight) s = "right";
  else if (s === "right" && !fitsRight && fitsLeft) s = "left";

  let left: number;
  let top: number;
  if (s === "top" || s === "bottom") {
    left = el.left + el.width / 2 - tip.width / 2;
    top = s === "top" ? el.top - gap - tip.height : el.top + el.height + gap;
  } else {
    left = s === "left" ? el.left - gap - tip.width : el.left + el.width + gap;
    top = el.top + el.height / 2 - tip.height / 2;
  }
  left = clamp(left, margin, view.width - tip.width - margin);
  top = clamp(top, margin, view.height - tip.height - margin);
  return { left: Math.round(left), top: Math.round(top), side: s };
}

/** A menu opened at the pointer, flipped left or up near the window edge. */
export function placeAtPoint(x: number, y: number, menu: Size, view: Size, margin = 8): Point {
  let left = x;
  let top = y;
  if (left + menu.width > view.width - margin) left = x - menu.width;
  if (top + menu.height > view.height - margin) top = y - menu.height;
  left = clamp(left, margin, view.width - menu.width - margin);
  top = clamp(top, margin, view.height - menu.height - margin);
  return { left: Math.round(left), top: Math.round(top) };
}

/** A submenu beside its parent row: to the right, or to the left when there's no room. */
export function placeSubmenu(row: Box, parent: Box, sub: Size, view: Size, inset = 6, margin = 8): Point {
  let left = parent.left + parent.width - 2;
  if (left + sub.width > view.width - margin) left = parent.left - sub.width + 2;
  const top = clamp(row.top - inset, margin, view.height - sub.height - margin);
  left = clamp(left, margin, view.width - sub.width - margin);
  return { left: Math.round(left), top: Math.round(top) };
}
