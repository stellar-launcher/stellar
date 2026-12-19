// Fills the README pictures from the demo library (capture/data.js).
(function () {
  const data = window.__STELLAR_DATA__;
  const games = data.games.filter((g) => g.coverUrl);
  const byTitle = (t) => data.games.find((g) => g.title === t);
  const icon = (id) => `<svg><use href="/website/assets/icons.svg#${id}" /></svg>`;
  let s = 3;
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);

  // Launcher marks, bare.
  document.querySelector("[data-marks]").innerHTML = ["steam", "epic", "xbox", "ea", "ubisoft", "gog", "battlenet", "riot"].map(icon).join("");

  // The wall: covers from every launcher, a few lifted.
  const order = [4, 1, 11, 15, 6, 0, 17, 2, 21, 13, 19, 8, 3, 9, 14, 5, 22, 10, 7, 12, 16, 18, 20, 23];
  const lifted = new Set([7, 14]);
  document.querySelector("[data-wall]").innerHTML = order
    .map((i, n) => `<img src="${games[i % games.length].coverUrl}" class="${lifted.has(n) ? "up" : ""}" style="--row:${Math.floor(n / 6)}" alt="" />`)
    .join("");

  // Game art.
  for (const el of document.querySelectorAll("[data-hero]")) el.src = byTitle(el.dataset.hero).heroUrl;

  // A frame-rate graph that holds steady around 144.
  document.querySelector("[data-graph]").innerHTML = Array.from({ length: 36 }, () => `<i style="height:${62 + r() * 30}%"></i>`).join("");

  // The month of play as one smooth curve: hours a day, weekends higher, one big Saturday.
  const hours = [0.8, 1.2, 0.6, 1.4, 1.1, 2.6, 2.2, 1.0, 0.7, 1.5, 1.2, 1.9, 3.1, 2.4, 0.9, 1.3, 0.8, 1.6, 2.0, 4.6, 3.2, 1.4, 1.0, 1.2, 0.9, 2.2, 2.8, 1.6, 1.1, 1.5];
  const W = 660, H = 250, top = 40, bottom = 230;
  const pts = hours.map((h, i) => [(i / (hours.length - 1)) * W, bottom - (h / 5) * (bottom - top)]);
  // Catmull-Rom through every day, as cubic curves.
  let d = `M ${pts[0][0]} ${pts[0][1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C ${c1[0].toFixed(1)} ${c1[1].toFixed(1)}, ${c2[0].toFixed(1)} ${c2[1].toFixed(1)}, ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  document.querySelector("[data-line]").setAttribute("d", d);
  const peak = hours.indexOf(Math.max(...hours));
  const [px, py] = pts[peak];
  const dot = document.querySelector("[data-dot]");
  dot.setAttribute("cx", px);
  dot.setAttribute("cy", py);
  const label = document.querySelector("[data-peak]");
  label.style.left = `${px}px`;
  label.style.top = `${24 + py - 22}px`;

  // GTA VI: the logo from the store listing. It comes on black: cut it out and trim the edges.
  const im = new Image();
  im.crossOrigin = "anonymous";
  im.onload = () => {
    const c = document.createElement("canvas");
    c.width = im.naturalWidth;
    c.height = im.naturalHeight;
    const x = c.getContext("2d");
    x.drawImage(im, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height);
    const p = d.data;
    let x0 = c.width, y0 = c.height, x1 = 0, y1 = 0;
    for (let i = 0; i < p.length; i += 4) {
      const m = Math.max(p[i], p[i + 1], p[i + 2]);
      if (m < 40) p[i + 3] = Math.round((p[i + 3] * Math.max(0, m - 12)) / 28);
      if (p[i + 3] > 20) {
        const px = (i / 4) % c.width, py = Math.floor(i / 4 / c.width);
        x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
      }
    }
    x.putImageData(d, 0, 0);
    const t = document.createElement("canvas");
    t.width = x1 - x0 + 1;
    t.height = y1 - y0 + 1;
    t.getContext("2d").drawImage(c, x0, y0, t.width, t.height, 0, 0, t.width, t.height);
    for (const el of document.querySelectorAll("[data-gta-logo]")) el.src = t.toDataURL("image/png");
  };
  im.src = data.gtaInfo.logo;
})();
