import { useLayoutEffect, useRef } from "react";
import { calmMotion } from "@/utils/motion";

/** Text whose digits roll to their new value. React renders an empty span and this fills it. */
export function RollingNumber({ value, className }: { value: string | number; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const roll = useRef<((text: string) => void) | null>(null);
  const text = String(value);
  useLayoutEffect(() => {
    if (!ref.current) return;
    roll.current ??= roller(ref.current);
    roll.current(text);
  }, [text]);
  return <span ref={ref} className={className ? `roll ${className}` : "roll"} aria-label={text} role="text" />;
}

const MS = 560;
const STAGGER = 45;
const EASE = "cubic-bezier(0.23, 1, 0.32, 1)";
/** A gentle spring as an easing curve: the new digit settles with an overshoot of about 3%. */
const SPRING = (() => {
  const zeta = 0.75;
  const w = 5.2 / zeta;
  const wd = w * Math.sqrt(1 - zeta * zeta);
  const pts: string[] = [];
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    const x = 1 - Math.exp(-zeta * w * t) * (Math.cos(wd * t) + ((zeta * w) / wd) * Math.sin(wd * t));
    pts.push(i === 40 ? "1" : x.toFixed(4));
  }
  return `linear(${pts.join(", ")})`;
})();
/** How far a digit travels, as a share of its own height: all the way out of its window. */
const TRAVEL = 1.05;
/** How far it tips as it rolls, for a little depth. */
const TILT = 35;

type DigitSlot = { kind: "digit"; node: HTMLSpanElement; digit: number; face: HTMLSpanElement };
type CharSlot = { kind: "char"; node: HTMLSpanElement; char: string };
type Slot = DigitSlot | CharSlot;

const numberOf = (text: string) => Number(text.replace(/\D/g, "") || 0);

function face(d: number) {
  const f = document.createElement("span");
  f.className = "roll__face";
  f.textContent = String(d);
  return f;
}

function digitSlot(d: number): DigitSlot {
  const node = document.createElement("span");
  node.className = "roll__col";
  node.setAttribute("aria-hidden", "true");
  // An invisible 0 gives every digit the same width and the line its baseline.
  const size = document.createElement("span");
  size.className = "roll__size";
  size.textContent = "0";
  const f = face(d);
  node.append(size, f);
  return { kind: "digit", node, digit: d, face: f };
}

function charSlot(char: string): CharSlot {
  const node = document.createElement("span");
  node.className = "roll__char";
  node.setAttribute("aria-hidden", "true");
  node.textContent = char;
  return { kind: "char", node, char };
}

/** Swaps a digit for another: the old one rolls out of its window, the new one rolls in. */
function swap(slot: DigitSlot, d: number, dir: number, delay: number) {
  const old = slot.face;
  const next = face(d);
  slot.node.append(next);
  slot.face = next;
  slot.digit = d;
  const still = "translateY(0) rotateX(0deg)";
  const away = `translateY(${-dir * TRAVEL * 100}%) rotateX(${dir * TILT}deg)`;
  const from = `translateY(${dir * TRAVEL * 100}%) rotateX(${-dir * TILT}deg)`;
  const out = old.animate([{ transform: still, filter: "blur(0px)" }, { transform: away, filter: "blur(2.5px)" }], { duration: MS * 0.8, delay, easing: EASE, fill: "forwards" });
  const gone = () => old.remove();
  out.finished.then(gone, gone);
  next.animate([{ transform: from, filter: "blur(2.5px)" }, { transform: still, filter: "blur(0px)" }], { duration: MS, delay, easing: SPRING, fill: "backwards" });
}

function roller(el: HTMLElement) {
  el.textContent = "";
  let slots: Slot[] = []; // right to left
  let value: number | null = null;
  return (text: string) => {
    const moving = value !== null && !calmMotion();
    const next = numberOf(text);
    const dir = value === null || next === value ? 1 : Math.sign(next - value);
    const fresh: Slot[] = [];
    [...text].reverse().forEach((c, i) => {
      const prev = slots[i];
      const isDigit = c >= "0" && c <= "9";
      if (isDigit && prev?.kind === "digit") {
        fresh.push(prev);
        const d = +c;
        if (d === prev.digit) return;
        if (!moving) {
          prev.face.textContent = c;
          prev.digit = d;
          return;
        }
        swap(prev, d, dir, i * STAGGER);
      } else if (!isDigit && prev?.kind === "char" && prev.char === c) {
        fresh.push(prev);
      } else if (isDigit) {
        // A new place: it fades in where it stands.
        const slot = digitSlot(+c);
        if (moving) slot.face.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MS, delay: i * STAGGER, easing: "ease-out", fill: "backwards" });
        fresh.push(slot);
      } else {
        fresh.push(charSlot(c));
      }
    });
    // Put the row back together, touching only what changed.
    const wanted = fresh.map((s) => s.node).reverse();
    slots.forEach((s) => {
      if (!wanted.includes(s.node)) s.node.remove();
    });
    wanted.forEach((node, i) => {
      if (el.children[i] !== node) el.insertBefore(node, el.children[i] ?? null);
    });
    slots = fresh;
    value = next;
  };
}
