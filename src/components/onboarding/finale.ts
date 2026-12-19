// The welcome's finale: the stage fades and each fan cover glides to its library tile.

/** For anything moving on screen: starts gently, settles gently. */
const GLIDE = "cubic-bezier(0.62, 0, 0.28, 1)";
const FADE_MS = 620;
const SINK_MS = 760;
const MOVE_MS = 1000;
/** The whole wave of covers takes at most this long to set off, however many there are. */
const WAVE_MS = 320;

/** Waits until the library's tiles are in place and no page change is still animating. */
async function libraryReady(ids: number[], limit = 1400) {
  const start = performance.now();
  for (;;) {
    const settled = !document.documentElement.dataset.vt;
    const any = ids.some((id) => document.querySelector(`[data-ctx="game"][data-ctx-id="${id}"]`));
    if ((settled && any) || performance.now() - start > limit) return;
    await new Promise((r) => setTimeout(r, 40));
  }
}

/** Where a game's cover sits in the library if on screen: its tile's art or a list row's picture. */
function target(id: number) {
  const wrap = document.querySelector<HTMLElement>(`[data-ctx="game"][data-ctx-id="${id}"]`);
  if (!wrap) return null;
  const el = wrap.querySelector<HTMLElement>(".tile__art") ?? wrap.querySelector<HTMLElement>("img") ?? wrap;
  const r = el.getBoundingClientRect();
  const main = document.getElementById("main")?.getBoundingClientRect();
  const view = { top: main?.top ?? 0, bottom: main?.bottom ?? window.innerHeight };
  // Mostly in view: at least two thirds of it inside the page area.
  const seen = Math.min(r.bottom, view.bottom) - Math.max(r.top, view.top);
  if (r.width < 4 || seen < r.height * 0.66) return null;
  return { el, rect: r, radius: parseFloat(getComputedStyle(el).borderTopLeftRadius) || 10 };
}

/** Runs the finale: `overlay` is the welcome's layer, `fan` holds the cards; resolves when the covers have landed. */
export async function flyIntoLibrary(overlay: HTMLElement, fan: HTMLElement | null) {
  const cards = fan ? [...fan.querySelectorAll<HTMLElement>(".ob-card[data-id]")] : [];
  // The fan may have been scaled down as a whole to make room for the look picker.
  const fk = Number(fan?.dataset.k) || 1;
  await libraryReady(cards.map((c) => Number(c.dataset.id)));
  overlay.style.pointerEvents = "none";

  const flyers = cards
    .map((card) => {
      const inner = card.querySelector<HTMLElement>(".ob-card__in");
      if (!inner) return null;
      const style = getComputedStyle(card);
      const s = (parseFloat(style.getPropertyValue("--s")) || 1) * fk;
      const rot = parseFloat(style.getPropertyValue("--r")) || 0;
      const op = parseFloat(style.opacity) || 1;
      const box = card.getBoundingClientRect();
      // The card's own box, unrotated: its size times its scale, around the same middle.
      const w = card.offsetWidth * s;
      const h = card.offsetHeight * s;
      const cx = (box.left + box.right) / 2;
      const cy = (box.top + box.bottom) / 2;
      const to = target(Number(card.dataset.id));
      const k = to ? to.rect.width / w : 1;
      const el = inner.cloneNode(true) as HTMLElement;
      el.classList.add("ob-flyer");
      Object.assign(el.style, {
        left: `${cx - w / 2}px`,
        top: `${cy - h / 2}px`,
        width: `${w}px`,
        height: `${h}px`,
        opacity: String(op),
        transform: `rotate(${rot}deg)`,
        // Sized so it lands with the tile's own corners.
        borderRadius: `${to ? to.radius / k : 12}px`,
      });
      return { el, op, rot, to, k, dx: to ? (to.rect.left + to.rect.right) / 2 - cx : 0, dy: to ? (to.rect.top + to.rect.bottom) / 2 - cy : 0 };
    })
    .filter((f): f is NonNullable<typeof f> => !!f);
  for (const f of flyers) document.body.appendChild(f.el);
  if (fan) fan.style.visibility = "hidden";
  // Each game's real tile waits, hidden, until its cover lands on it: never the same game twice.
  for (const f of flyers) if (f.to) f.to.el.style.opacity = "0";
  // Other games on screen wait too, so the library fills as one wave.
  const flown = new Set(flyers.map((f) => f.to?.el.closest<HTMLElement>('[data-ctx="game"]')).filter(Boolean));
  const others = [...document.querySelectorAll<HTMLElement>('[data-ctx="game"]')]
    .filter((wrap) => !flown.has(wrap))
    .map((wrap) => ({ wrap, rect: wrap.getBoundingClientRect() }))
    .filter(({ rect }) => rect.width > 4 && rect.bottom > 0 && rect.top < window.innerHeight);
  for (const o of others) o.wrap.style.opacity = "0";

  // Beat one: the welcome goes down and fades while the covers hold still, gone before it stops.
  const drop = Math.round(window.innerHeight * 0.24);
  const sink = overlay.animate([{ transform: "translateY(0px)" }, { transform: `translateY(${drop}px)` }], { duration: SINK_MS, easing: GLIDE, fill: "forwards" });
  const fade = overlay.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, easing: "cubic-bezier(0.4, 0, 0.6, 1)", fill: "forwards" });
  await Promise.all([sink.finished.catch(() => {}), fade.finished.catch(() => {})]);

  // Beat two: the library fills in reading order as a wave, the covers setting off in turn.
  const going = flyers.filter((f) => f.to);
  const slots = [
    ...going.map((f) => ({ rect: f.to!.rect, fly: f as (typeof going)[number] | null, wrap: null as HTMLElement | null })),
    ...others.map((o) => ({ rect: o.rect, fly: null, wrap: o.wrap })),
  ].sort((a, b) => Math.round(a.rect.top - b.rect.top) || a.rect.left - b.rect.left);
  const step = slots.length > 1 ? Math.min(34, (WAVE_MS + 160) / (slots.length - 1)) : 0;
  const moves: Animation[] = [];
  const rises: Promise<void>[] = [];
  slots.forEach((slot, i) => {
    const f = slot.fly;
    if (f) {
      moves.push(
        f.el.animate(
          [
            { transform: `translate(0px, 0px) rotate(${f.rot}deg) scale(1)`, opacity: f.op },
            { transform: `translate(${f.dx}px, ${f.dy}px) rotate(0deg) scale(${f.k})`, opacity: 1 },
          ],
          { duration: MOVE_MS, delay: i * step, easing: GLIDE, fill: "forwards" },
        ),
      );
      return;
    }
    const wrap = slot.wrap!;
    const a = wrap.animate(
      [
        { opacity: 0, transform: "translateY(14px) scale(0.96)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 700, delay: i * step + MOVE_MS * 0.5, easing: "cubic-bezier(0.16, 1, 0.3, 1)", fill: "both" },
    );
    // Held at its end until the tile is shown again, so it never blinks out in between.
    rises.push(
      a.finished
        .catch(() => {})
        .then(() => {
          wrap.style.opacity = "";
          a.cancel();
        }),
    );
  });
  // Games whose tile is further down the library: they settle away softly where they are.
  const away = flyers
    .filter((f) => !f.to)
    .map((f) =>
      f.el.animate(
        [
          { transform: `rotate(${f.rot}deg) scale(1)`, opacity: f.op },
          { transform: `rotate(${f.rot}deg) scale(0.94)`, opacity: 0 },
        ],
        { duration: 600, easing: "ease-out", fill: "forwards" },
      ),
    );
  await Promise.all([...[...moves, ...away].map((a) => a.finished.catch(() => {})), ...rises]);

  return () => {
    // Landed: the real tiles come back under the copies, which fade into them and go.
    for (const f of flyers) {
      if (f.to) f.to.el.style.opacity = "";
      const a = f.el.animate([{ opacity: f.to ? 1 : 0 }, { opacity: 0 }], { duration: 260, easing: "ease-out", fill: "forwards" });
      a.finished.catch(() => {}).finally(() => f.el.remove());
    }
  };
}
