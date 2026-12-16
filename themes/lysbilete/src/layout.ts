/**
 * Lysbilete layout: pure functions from photos + viewport to rects. The clock keeps a dark band at the
 * top right; below it either one projected slide (contained, never cropped, caption under it) or the light
 * table with square slide mounts (a landscape or upright window, the year pencilled on the mount).
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Metrics {
  W: number;
  H: number;
  u: number;
  m: number;
  /** Top of the content area (below the clock band). */
  top: number;
  fs: { date: number; meta: number; count: number; kicker: number; title: number; sub: number; time: number; day: number };
  clock: { w: number; h: number };
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export function metrics(W: number, H: number): Metrics {
  const u = clamp(Math.min(W / 1280, H / 720), 0.5, 1.3);
  const m = Math.round(Math.max(18, Math.min(W, H) * 0.045));
  const fs = {
    date: Math.max(26, Math.round(38 * u)),
    meta: Math.max(17, Math.round(20 * u)),
    count: 15,
    kicker: Math.max(15, Math.round(15.5 * u)),
    title: Math.max(32, Math.round(56 * u)),
    sub: Math.max(17, Math.round(20 * u)),
    time: Math.max(24, Math.round(32 * u)),
    day: Math.max(16, Math.round(17 * u)),
  };
  const clock = { w: Math.round(Math.max(fs.time * 2.7, fs.day * 9.5)), h: Math.round(fs.time * 1.05 + fs.day * 1.45) };
  const top = Math.round(m * 0.45 + clock.h + m * 0.4);
  return { W, H, u, m, top, fs, clock };
}

export interface ProjLayout {
  photo: Rect;
  /** Light spilling past the slide's edges. */
  beam: Rect;
  caption: Rect | null;
  /** Room for the «3 av 12» count on the caption line. */
  count: boolean;
}

export function projLayout(aspect: number, M: Metrics, caption: boolean): ProjLayout {
  const { W, H, m, top, fs } = M;
  const a = clamp(aspect || 1.5, 0.25, 6);
  const gap = Math.round(m * 0.45);
  const capH = caption ? Math.round(fs.date * 1.12 + 4) : 0;
  const avail = H - top - m - (capH ? capH + gap : 0);
  let w = W - 2 * m;
  let h = w / a;
  if (h > avail) {
    h = avail;
    w = h * a;
  }
  const groupH = h + (capH ? gap + capH : 0);
  const y = Math.round(top + Math.max(0, (H - top - m - groupH) * 0.42));
  const photo = { x: Math.round((W - w) / 2), y, w: Math.round(w), h: Math.round(h) };
  const sx = photo.w * 0.09;
  const sy = photo.h * 0.12;
  const beam = { x: Math.round(photo.x - sx), y: Math.round(photo.y - sy), w: Math.round(photo.w + 2 * sx), h: Math.round(photo.h + 2 * sy) };
  // left-aligned to the slide; a narrow slide's caption may run on to the right
  const cw = Math.round(Math.min(W - 2 * m, Math.max(photo.w, 460)));
  const cx = Math.round(clamp(photo.x, m, W - m - cw));
  const capRect = caption ? { x: cx, y: photo.y + photo.h + gap, w: cw, h: capH } : null;
  return { photo, beam, caption: capRect, count: cw >= 560 };
}

export interface Mount {
  rect: Rect;
  /** Window inside the mount (mount coordinates). */
  win: Rect;
  /** Label baseline area inside the mount (mount coordinates). */
  label: Rect;
  rot: number;
}

export interface TableLayout {
  table: Rect;
  head: Rect | null;
  mounts: Mount[];
  /** Label font size (px). */
  labelFs: number;
}

/** Window of a 5×5 cm mount: 36×24 mm landscape, turned for upright slides, square for square ones. */
export function windowOf(aspect: number, s: number): Rect {
  const a = aspect || 1.5;
  const [fw, fh] = a > 1.12 ? [0.72, 0.48] : a < 0.89 ? [0.48, 0.72] : [0.6, 0.6];
  const w = s * fw;
  const h = s * fh;
  return { x: Math.round((s - w) / 2), y: Math.round((s - h) / 2 - s * 0.05), w: Math.round(w), h: Math.round(h) };
}

export function tableLayout(aspects: number[], M: Metrics, head: { lines: number } | null): TableLayout {
  const { W, H, m, top, fs } = M;
  const n = Math.max(1, aspects.length);
  const table = { x: m, y: top, w: W - 2 * m, h: H - top - m };
  const pad = Math.round(m * 0.9);
  const headH = head ? Math.round(fs.kicker * 1.3 + 8 + fs.title * 1.02 * head.lines + 8 + fs.sub * 1.35) : 0;
  const gap = Math.round(m * 0.8);
  const innerW = table.w - 2 * pad;
  const innerH = table.h - 2 * pad - (headH ? headH + Math.round(pad * 0.6) : 0);
  // the column count that gives the largest mounts, preferring full rows
  let best = { cols: 1, rows: n, s: 0, score: -1 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const s = Math.min((innerW - (cols - 1) * gap) / cols, (innerH - (rows - 1) * gap) / rows);
    const score = s * (n % cols === 0 ? 1 : 0.86);
    if (score > best.score) best = { cols, rows, s, score };
  }
  const s = Math.floor(clamp(best.s, 60, Math.min(W, H) * 0.5));
  const gridW = best.cols * s + (best.cols - 1) * gap;
  const gridH = best.rows * s + (best.rows - 1) * gap;
  const gy0 = table.y + pad + (headH ? headH + Math.round(pad * 0.6) : 0);
  const gx = Math.round(table.x + (table.w - gridW) / 2);
  // a little above the middle of what is left under the head
  const gy = Math.round(gy0 + Math.max(0, (table.y + table.h - pad - gy0 - gridH) * 0.4));
  const ROT = [-0.9, 0.7, -0.4, 1, -0.6, 0.5];
  const mounts = aspects.map((a, i) => {
    const c = i % best.cols;
    const r = Math.floor(i / best.cols);
    // a last, shorter row is centred
    const inRow = r === best.rows - 1 ? n - r * best.cols : best.cols;
    const rowOff = ((best.cols - inRow) * (s + gap)) / 2;
    const win = windowOf(a, s);
    const labelTop = win.y + win.h;
    return {
      rect: { x: Math.round(gx + rowOff + c * (s + gap)), y: gy + r * (s + gap), w: s, h: s },
      win,
      label: { x: Math.round(s * 0.08), y: labelTop, w: Math.round(s * 0.84), h: s - labelTop },
      rot: ROT[i % ROT.length]!,
    };
  });
  const headRect = head ? { x: table.x + pad, y: table.y + Math.round(pad * 0.8), w: table.w - 2 * pad, h: headH } : null;
  return { table, head: headRect, mounts, labelFs: Math.max(16, Math.round(s * 0.085)) };
}
