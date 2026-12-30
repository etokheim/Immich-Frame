/**
 * Fireworks and glitter, painted once on small canvases. A live burst is a few of those canvases scaled and
 * faded by the compositor (transform/opacity only, decision 0006); the same sprites, drawn still, light the
 * sky, so the wall is festive under motion «ingen» too.
 */
export type RGB = [number, number, number];
export type Rnd = () => number;

export function seeded(seed: number): Rnd {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
}

const rgba = ([r, g, b]: RGB, a: number) => `rgba(${r},${g},${b},${a.toFixed(3)})`;
const mix = (a: RGB, b: RGB, t: number): RGB => [0, 1, 2].map((i) => Math.round(a[i]! + (b[i]! - a[i]!) * t)) as RGB;

/** Shell colours: [tail, tip]. Gold comes up most often. */
export const SHELLS: Array<[RGB, RGB]> = [
  [[255, 178, 74], [255, 238, 190]],
  [[255, 84, 150], [255, 208, 226]],
  [[86, 158, 255], [214, 236, 255]],
  [[64, 214, 178], [220, 255, 240]],
  [[182, 116, 255], [240, 222, 255]],
];
const ORDER = [0, 1, 0, 2, 0, 4, 3];
export const shellAt = (i: number) => ORDER[i % ORDER.length]!;

const SIZE = 448;
export interface Sprite {
  /** Streaks with bright tips. */
  rays: HTMLCanvasElement;
  /** Loose sparks around and beyond the tips (the crackle afterwards). */
  sparks: HTMLCanvasElement;
}

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D | null] {
  const c = Object.assign(document.createElement("canvas"), { width: w, height: h });
  return [c, c.getContext("2d")];
}

function glowDot(x: CanvasRenderingContext2D, px: number, py: number, r: number, c: RGB, a: number) {
  const g = x.createRadialGradient(px, py, 0, px, py, r);
  g.addColorStop(0, `rgba(255,255,255,${a.toFixed(3)})`);
  g.addColorStop(0.25, rgba(c, a * 0.8));
  g.addColorStop(1, rgba(c, 0));
  x.fillStyle = g;
  x.fillRect(px - r, py - r, 2 * r, 2 * r);
}

function paint(shell: number): Sprite {
  const rnd = seeded(977 + shell * 131);
  const [tail, tip] = SHELLS[shell]!;
  const other = SHELLS[(shell + 1) % SHELLS.length]![1];
  const [rays, x] = canvas(SIZE, SIZE);
  const [sparks, y] = canvas(SIZE, SIZE);
  if (!x || !y) return { rays, sparks };
  const c = SIZE / 2;
  x.globalCompositeOperation = y.globalCompositeOperation = "lighter";
  x.lineCap = "round";
  // directions spread over a sphere and seen from the side: a shell, not a wheel
  const n = 96;
  for (let i = 0; i < n; i++) {
    const z = rnd() * 2 - 1;
    const a = i * 2.39996 + rnd() * 0.12;
    const inner = i % 4 === 0;
    const r = c * (inner ? 0.38 : 0.74) * Math.sqrt(1 - z * z * 0.8) * (0.8 + rnd() * 0.24);
    const ex = c + Math.cos(a) * r;
    const ey = c + Math.sin(a) * r + r * r * 0.0011;
    const sx = c + Math.cos(a) * r * 0.16;
    const sy = c + Math.sin(a) * r * 0.16;
    const g = x.createLinearGradient(sx, sy, ex, ey);
    const col = inner ? other : tail;
    g.addColorStop(0, rgba(col, 0));
    g.addColorStop(0.55, rgba(col, 0.32));
    g.addColorStop(1, rgba(mix(col, tip, 0.6), 0.95));
    x.strokeStyle = g;
    x.lineWidth = 1.1 + rnd() * 1.1;
    x.beginPath();
    x.moveTo(sx, sy);
    x.quadraticCurveTo(c + Math.cos(a) * r * 0.6, c + Math.sin(a) * r * 0.6 - r * 0.03, ex, ey);
    x.stroke();
    glowDot(x, ex, ey, 5 + rnd() * 5, col, 0.9);
  }
  for (let i = 0; i < 150; i++) {
    const a = rnd() * Math.PI * 2;
    const r = c * (0.35 + 0.58 * Math.sqrt(rnd()));
    glowDot(y, c + Math.cos(a) * r, c + Math.sin(a) * r, 2 + rnd() * 4.5, rnd() < 0.3 ? [255, 236, 190] : tip, 0.5 + rnd() * 0.5);
  }
  return { rays, sparks };
}

const cache = new Map<number, Sprite>();
export function sprite(shell: number): Sprite {
  let s = cache.get(shell);
  if (!s) cache.set(shell, (s = paint(shell)));
  return s;
}

/** Burnt-out shells, ready to fire again: an hour of fireworks must not make thousands of canvases. */
const spent = new Map<number, HTMLElement[]>();

const copy = (src: HTMLCanvasElement, cls: string): HTMLCanvasElement => {
  const [c, x] = canvas(SIZE, SIZE);
  c.className = cls;
  x?.drawImage(src, 0, 0);
  return c;
};

export type Animate = (el: Element, k: Keyframe[], o: KeyframeAnimationOptions) => Promise<unknown>;
export interface Burst {
  x: number;
  y: number;
  size: number;
  shell: number;
  /** When the shell opens, ms from now. */
  at: number;
  /** Height it climbs before it opens (0: no rocket trail). */
  climb?: number;
  /** Overall strength (distant bursts are fainter). */
  power?: number;
}

function shell(i: number): HTMLElement {
  const el = document.createElement("div");
  el.className = "ny-burst";
  const s = sprite(i);
  const part = (cls: string) => Object.assign(document.createElement("i"), { className: cls });
  el.append(part("ny-trail"), part("ny-flash"), copy(s.rays, "ny-rays"), copy(s.sparks, "ny-sparks"));
  return el;
}

/** Fires one shell into `layer`; it leaves by itself when it has burnt out. */
export function fire(layer: HTMLElement, b: Burst, animate: Animate): Promise<unknown> {
  const el = spent.get(b.shell)?.pop() ?? shell(b.shell);
  el.style.cssText = `left:${(b.x - b.size / 2).toFixed(0)}px;top:${(b.y - b.size / 2).toFixed(0)}px;width:${b.size.toFixed(0)}px;height:${b.size.toFixed(0)}px;--c:${SHELLS[b.shell]![0].join(",")}`;
  const [trail, flash, rays, sparks] = [...el.children] as HTMLElement[] as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
  const p = b.power ?? 1;
  const runs: Promise<unknown>[] = [];
  if (b.climb) {
    const ms = Math.min(700, b.at);
    runs.push(
      animate(
        trail,
        [
          { opacity: 0, transform: `translateY(${b.climb.toFixed(0)}px) scaleY(.5)` },
          { opacity: 0.9 * p, offset: 0.2 },
          { opacity: 0.7 * p, transform: "translateY(12px) scaleY(1)", offset: 0.9 },
          { opacity: 0, transform: "translateY(0) scaleY(.2)" },
        ],
        { duration: ms, delay: b.at - ms, easing: "cubic-bezier(.2,.6,.4,1)", fill: "both" },
      ),
    );
  }
  runs.push(
    animate(flash, [{ opacity: 0, transform: "scale(.1)" }, { opacity: p, transform: "scale(.6)", offset: 0.15 }, { opacity: 0, transform: "scale(1.1)" }], { duration: 620, delay: b.at, easing: "ease-out", fill: "both" }),
    animate(
      rays,
      [
        { opacity: 0, transform: "scale(.04)", easing: "cubic-bezier(.08,.75,.25,1)" },
        { opacity: p, transform: "scale(.3)", offset: 0.06, easing: "cubic-bezier(.08,.75,.25,1)" },
        { opacity: p, transform: "scale(.94)", offset: 0.5, easing: "ease-in" },
        { opacity: 0, transform: "translateY(5%) scale(1)" },
      ],
      { duration: 1700, delay: b.at, fill: "both" },
    ),
    animate(
      sparks,
      [
        { opacity: 0, transform: "scale(.55)" },
        { opacity: 0, transform: "scale(.86)", offset: 0.25 },
        { opacity: p, transform: "scale(.95)", offset: 0.4 },
        { opacity: 0.35 * p, offset: 0.5 },
        { opacity: 0.95 * p, transform: "translateY(3%) scale(1)", offset: 0.6 },
        { opacity: 0.3 * p, offset: 0.7 },
        { opacity: 0.7 * p, transform: "translateY(7%) scale(1.02)", offset: 0.8 },
        { opacity: 0, transform: "translateY(12%) scale(1.03)" },
      ],
      { duration: 2300, delay: b.at, fill: "both" },
    ),
  );
  layer.appendChild(el);
  const done = () => {
    for (const a of el.getAnimations({ subtree: true })) a.cancel();
    el.remove();
    const list = spent.get(b.shell) ?? [];
    if (list.length < 6) list.push(el);
    spent.set(b.shell, list);
  };
  return Promise.all(runs).then(done, done);
}

/** Tileable glitter: small facets around one hue, a few of them catching the light. */
export function glitterTile(base: RGB, seed: number, size = 144): string | null {
  try {
    const rnd = seeded(seed);
    const [c, x] = canvas(size, size);
    if (!x) return null;
    x.fillStyle = rgba(mix(base, [0, 0, 0], 0.25), 1);
    x.fillRect(0, 0, size, size);
    for (let i = 0; i < (size * size) / 5; i++) {
      const v = rnd();
      const col = v < 0.5 ? mix(base, [20, 8, 30], v * 0.9) : mix(base, [255, 255, 255], v > 0.94 ? 0.95 : (v - 0.5) * 0.9);
      const w = 1 + rnd() * 1.8;
      const px = rnd() * size;
      const py = rnd() * size;
      x.fillStyle = rgba(col, 0.9);
      for (const ox of [0, -size]) for (const oy of [0, -size]) x.fillRect(px + ox, py + oy, w, w);
    }
    return c.toDataURL("image/png");
  } catch {
    return null;
  }
}

/** The still sky: midnight blue to plum, stars, smoke, fireworks at full bloom, hills, a village and the fjord. */
export function paintSky(c: HTMLCanvasElement, W: number, H: number): void {
  c.width = Math.round(W);
  c.height = Math.round(H);
  const x = c.getContext("2d");
  if (!x) return;
  const rnd = seeded(20261231);
  const u = Math.min(W, H);
  const shore = H * 0.9;
  const g = x.createLinearGradient(0, 0, 0, shore);
  g.addColorStop(0, "#080c26");
  g.addColorStop(0.5, "#1a1742");
  g.addColorStop(0.82, "#3d2355");
  g.addColorStop(1, "#6a3560");
  x.fillStyle = g;
  x.fillRect(0, 0, W, H);
  for (let i = 0; i < (W * H) / 7000; i++) {
    x.fillStyle = `rgba(225,230,255,${(0.12 + rnd() * 0.55).toFixed(2)})`;
    const r = 0.5 + rnd() * 0.9;
    x.beginPath();
    x.arc(rnd() * W, rnd() * H * 0.75, r, 0, 7);
    x.fill();
  }
  x.globalCompositeOperation = "lighter";
  // [x, y, size, shell, strength]: along the edges and between the rows, where the prints leave sky
  const shells: Array<[number, number, number, number, number]> = [
    [0.03, 0.36, 0.5, 1, 0.8],
    [0.965, 0.42, 0.52, 0, 0.8],
    [0.53, 0.09, 0.44, 2, 0.62],
    [0.7, 0.78, 0.34, 4, 0.42],
    [0.03, 0.74, 0.4, 0, 0.7],
    [0.4, 0.72, 0.3, 3, 0.4],
  ];
  for (const [fx, fy, s, shell, a] of shells) {
    const d = u * s;
    const cx = W * fx;
    const cy = H * fy;
    const smoke = x.createRadialGradient(cx, cy, 0, cx, cy, d * 0.8);
    smoke.addColorStop(0, rgba(SHELLS[shell]![0], 0.2 * a));
    smoke.addColorStop(1, rgba(SHELLS[shell]![0], 0));
    x.fillStyle = smoke;
    x.fillRect(cx - d, cy - d, 2 * d, 2 * d);
    const sp = sprite(shell);
    x.globalAlpha = a;
    x.drawImage(sp.rays, cx - d / 2, cy - d / 2, d, d);
    x.globalAlpha = a * 0.6;
    x.drawImage(sp.sparks, cx - d * 0.55, cy - d * 0.53, d * 1.1, d * 1.1);
    x.globalAlpha = 1;
  }
  x.globalCompositeOperation = "source-over";
  // two ridges, then the village along the shore
  const ridge = (base: number, amp: number, col: string, step: number) => {
    x.fillStyle = col;
    x.beginPath();
    x.moveTo(0, shore);
    let up = rnd() < 0.5;
    for (let px = 0; px <= W + step; px += step * (0.6 + rnd() * 0.8)) {
      x.lineTo(px, shore - base - (up ? amp * (0.6 + rnd() * 0.4) : amp * rnd() * 0.35));
      up = !up;
    }
    x.lineTo(W + step, shore);
    x.fill();
  };
  ridge(H * 0.03, H * 0.11, "#2a1c47", W * 0.11);
  ridge(H * 0.012, H * 0.055, "#150f2e", W * 0.075);
  const water = x.createLinearGradient(0, shore, 0, H);
  water.addColorStop(0, "#2b1b45");
  water.addColorStop(1, "#0b0b22");
  x.fillStyle = water;
  x.fillRect(0, shore, W, H - shore);
  for (let i = 0; i < W / 26; i++) {
    const px = rnd() * W;
    const lit = rnd();
    const col: RGB = lit < 0.8 ? [255, 206, 128] : [255, 150, 120];
    const py = shore - 3 - rnd() * H * 0.022;
    x.fillStyle = rgba(col, 0.95);
    x.fillRect(px, py, 2, 2);
    glowDot(x, px + 1, py + 1, 7, col, 0.35);
    const r = x.createLinearGradient(0, shore, 0, shore + (H - shore) * 0.7);
    r.addColorStop(0, rgba(col, 0.4));
    r.addColorStop(1, rgba(col, 0));
    x.fillStyle = r;
    x.fillRect(px, shore, 2, (H - shore) * 0.7);
  }
  x.globalCompositeOperation = "lighter";
  for (const [fx, , s, shell, a] of shells) {
    for (let i = 0; i < 16; i++) {
      const w = u * s * (0.1 + rnd() * 0.25);
      x.fillStyle = rgba(SHELLS[shell]![0], 0.16 * a);
      x.fillRect(W * fx - w / 2 + (rnd() - 0.5) * u * s * 0.5, shore + 2 + rnd() * (H - shore), w, 1.4);
    }
  }
  x.globalCompositeOperation = "source-over";
  const v = x.createRadialGradient(W / 2, H * 0.45, u * 0.35, W / 2, H * 0.45, Math.hypot(W, H) * 0.62);
  v.addColorStop(0, "rgba(6,6,24,0)");
  v.addColorStop(1, "rgba(6,6,24,.42)");
  x.fillStyle = v;
  x.fillRect(0, 0, W, H);
}
