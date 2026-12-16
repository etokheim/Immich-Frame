/**
 * Bursdag geometry: pure functions (unit-tested). Instant prints pinned to a paper wall under a pennant
 * garland, in justified rows (one photo height per row) with a little tilt. The row solver is shared in
 * spirit with Jul's threads; here the "hang" is just the room for the pin.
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
  /** Type/spacing unit: 1 at 1480×1040, smaller on small frames (≥ 0.42). */
  u: number;
  pad: number;
  /** Height of the masthead band (chapter title left, clock right). */
  head: number;
  /** Caption strip under a print's photo (0 = no captions). */
  cap: number;
  /** Vertical room above a print for its thread and clip. */
  hang: number;
  /** Thread sag at the middle of the wall. */
  sag: number;
}

export function metrics(W: number, H: number, captions = true): Metrics {
  const u = Math.max(0.42, Math.min(1, Math.min(W / 1480, H / 1040)));
  const pad = Math.round(16 + 30 * u);
  // the garland band, then kicker + title on the left and the clock on the right
  const head = Math.round(garlandH(W, u) + 50 + 72 * u);
  const cap = captions ? Math.round(Math.max(30, 38 * u + 8)) : 0;
  return { W, H, u, pad, head, cap, hang: Math.round(10 + 6 * u), sag: 0 };
}

/** Height of the pennant garland band at the top (string sag + pennants). */
export function garlandH(W: number, u: number): number {
  return Math.round(Math.min(W * 0.05, 30 + 30 * u) + 18);
}

export interface Pennant {
  x: number;
  y: number;
  /** Rotation in degrees (follows the string). */
  rot: number;
  w: number;
  h: number;
  color: number;
}

/** Pennants along a sagging string across the top of the wall: (W, u) → string path and pennants. */
export function garland(W: number, u: number): { path: string; pennants: Pennant[]; h: number } {
  const h = garlandH(W, u);
  const sag = h * 0.42;
  const y0 = 4;
  const n = Math.max(7, Math.round(W / (64 + 30 * u)));
  const pennants: Pennant[] = [];
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const x = t * W;
    const y = y0 + 4 * sag * t * (1 - t);
    const slope = (4 * sag * (1 - 2 * t)) / W;
    pennants.push({ x, y, rot: (Math.atan(slope) * 180) / Math.PI, w: (W / n) * 0.64, h: h - sag - 6, color: i % 6 });
  }
  return { path: `M-10 ${y0} Q${W / 2} ${y0 + 2 * sag} ${W + 10} ${y0}`, pennants, h };
}

/** Instant-print border for a photo height (white card). */
export function matOf(photoH: number): number {
  return Math.max(8, Math.min(24, photoH * 0.05));
}

export interface Placed {
  /** Index into the input aspects. */
  i: number;
  /** Outer (mat) box, unrotated. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Photo box size inside the mat. */
  pw: number;
  ph: number;
  m: number;
  /** Bottom mat (m + caption strip). */
  mb: number;
  row: number;
  rot: number;
}

export interface Thread {
  /**
   * "line": a quadratic curve across the wall, from (x0, y0) with control (cx, cy) to (x1, y1).
   * "nail": a ribbon from (x0, y0) up to a nail at (cx, cy) and down to (x1, y1) (single prints).
   */
  kind: "line" | "nail";
  x0: number;
  y0: number;
  cx: number;
  cy: number;
  x1: number;
  y1: number;
}

export interface Layout {
  prints: Placed[];
  threads: Thread[];
  /** Union of the print boxes (unrotated), for labels. */
  bounds: Rect;
}

/** y of the thread at x (the curve is symmetric, so x maps to t directly). */
export function threadY(t: Thread, x: number): number {
  const s = Math.max(0, Math.min(1, (x - t.x0) / (t.x1 - t.x0)));
  return (1 - s) * (1 - s) * t.y0 + 2 * (1 - s) * s * t.cy + s * s * t.y1;
}

/** All ways to split n items, in order, into 1..maxRows non-empty rows. */
export function partitions(n: number, maxRows: number): number[][] {
  const out: number[][] = [];
  const rec = (left: number, acc: number[]) => {
    if (left === 0) {
      out.push(acc);
      return;
    }
    if (acc.length >= maxRows) return;
    for (let k = 1; k <= left; k++) rec(left - k, [...acc, k]);
  };
  rec(n, []);
  return out;
}

interface RowFit {
  rows: number[][];
  /** Photo height per row. */
  hs: number[];
  score: number;
}

/** Outer width of a row of photos at photo height ph. */
function rowWidth(r: number[], ph: number, gap: number): number {
  const m = matOf(ph);
  const tilt = ph * 0.045;
  return r.reduce((s, a) => s + a * ph + 2 * m, 0) + (gap + tilt) * (r.length - 1) + tilt;
}

/** Largest photo height ≤ maxPh at which a row fits the width. */
function fitRow(r: number[], w: number, gap: number, maxPh: number): number {
  if (rowWidth(r, maxPh, gap) <= w) return maxPh;
  let lo = 0;
  let hi = maxPh;
  for (let k = 0; k < 26; k++) {
    const mid = (lo + hi) / 2;
    if (rowWidth(r, mid, gap) <= w) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Justified rows: each row as tall as its width allows (capped), then all rows scaled together until the
 * block fits the height. Rows may differ in height, so a panorama does not shrink its whole scene.
 */
function solveRows(rows: number[][], box: Rect, gap: number, cap: number, hang: number, maxPh: number, uniform = false): number[] {
  const fitted = rows.map((r) => fitRow(r, box.w, gap, maxPh));
  // uniform: every row at the height of the tightest one (a calmer grid than a banner over a strip)
  const natural = uniform ? fitted.map(() => Math.min(...fitted)) : fitted;
  const total = (f: number) => natural.reduce((s, h) => s + hang + h * f + 2 * matOf(h * f) + cap, 0) + gap * 0.6 * (rows.length - 1);
  if (total(1) <= box.h) return natural;
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 26; k++) {
    const mid = (lo + hi) / 2;
    if (total(mid) <= box.h) lo = mid;
    else hi = mid;
  }
  return natural.map((h) => h * lo);
}

export interface RowOptions {
  gap: number;
  cap: number;
  hang: number;
  sag: number;
  /** Most rows (threads) to consider. */
  maxRows?: number;
  /** Cap on the photo height, e.g. a fraction of the box. */
  maxPh?: number;
  /** Rotation per print in degrees (deterministic, from the plan). */
  rots?: number[];
  /** Threads span the whole wall (W) rather than just the row. */
  wallW: number;
  /** Hang a single print from a nail with a ribbon instead of a thread across the wall. */
  nail?: boolean;
}

/**
 * Hang `aspects` on 1..maxRows threads inside `box`. Picks the split with the largest photo height (ties:
 * fewer rows), centres rows horizontally and the whole block vertically.
 */
export function hangRows(aspects: number[], box: Rect, o: RowOptions): Layout {
  const n = aspects.length;
  let best: RowFit | null = null;
  for (const split of partitions(n, Math.min(o.maxRows ?? 2, n))) {
    let k = 0;
    const rows = split.map((c) => aspects.slice(k, (k += c)));
    for (const uniform of split.length > 1 ? [false, true] : [false]) {
      const hs = solveRows(rows, box, o.gap, o.cap, o.hang, o.maxPh ?? box.h, uniform);
      // photo area, discounted when rows differ a lot in height (a postage stamp under a banner) and per row
      const area = rows.reduce((s, r, i) => s + r.reduce((t, a) => t + a, 0) * hs[i]! * hs[i]!, 0);
      const even = Math.min(...hs) / Math.max(...hs, 1);
      const score = area * Math.pow(even, 1.2) * (1 - 0.04 * (split.length - 1));
      if (!best || score > best.score * 1.01) best = { rows, hs, score };
    }
  }
  const { rows, hs } = best!;
  const vgap = o.gap * 0.6;
  const blockH = hs.reduce((s, h) => s + o.hang + h + 2 * matOf(h) + o.cap, 0) + vgap * (rows.length - 1);
  // a little above centre, so the prints stay with the masthead rather than drifting to the floor
  let y = box.y + Math.max(0, (box.h - blockH) * 0.42);
  const prints: Placed[] = [];
  const threads: Thread[] = [];
  let idx = 0;
  rows.forEach((r, ri) => {
    const ph = hs[ri]!;
    const m = matOf(ph);
    const rowH = o.hang + ph + 2 * m + o.cap;
    const tilt = ph * 0.045;
    const widths = r.map((a) => a * ph + 2 * m);
    const rowW = widths.reduce((s, w) => s + w, 0) + (o.gap + tilt) * (r.length - 1);
    let x = box.x + (box.w - rowW) / 2;
    const ty = y + o.hang - o.sag - 8;
    const line: Thread = { kind: "line", x0: -12, y0: ty, cx: o.wallW / 2, cy: ty + o.sag * 2, x1: o.wallW + 12, y1: ty };
    if (!o.nail) threads.push(line);
    r.forEach((a, j) => {
      const w = widths[j]!;
      // the clip sits on the thread at the print's centre; the print hangs just below it
      const top = o.nail ? y + o.hang : threadY(line, x + w / 2) + 6;
      prints.push({ i: idx, x, y: top, w, h: ph + 2 * m + o.cap, pw: a * ph, ph, m, mb: m + o.cap, row: ri, rot: o.rots?.[idx] ?? 0 });
      if (o.nail) threads.push({ kind: "nail", x0: x + w * 0.2, y0: top + 3, cx: x + w / 2, cy: top - o.hang + 8, x1: x + w * 0.8, y1: top + 3 });
      idx++;
      x += w + o.gap + tilt;
    });
    y += rowH + vgap;
  });
  const l = Math.min(...prints.map((p) => p.x));
  const t = Math.min(...prints.map((p) => p.y));
  const r = Math.max(...prints.map((p) => p.x + p.w));
  const b = Math.max(...prints.map((p) => p.y + p.h));
  return { prints, threads, bounds: { x: l, y: t, w: r - l, h: b - t } };
}

/** Content box under the masthead. */
export function contentBox(m: Metrics): Rect {
  return { x: m.pad, y: m.head, w: m.W - 2 * m.pad, h: m.H - m.head - m.pad * 0.8 };
}

export interface CardLayout {
  layout: Layout;
  text: Rect;
  /** Text column beside the print (landscape) or under it (portrait/square). */
  side: "right" | "below";
}

/** Moves a layout down by dy. */
export function shiftX(l: Layout, dx: number): void {
  for (const p of l.prints) p.x += dx;
  for (const t of l.threads) {
    if (t.kind === "line") continue;
    t.x0 += dx;
    t.x1 += dx;
    t.cx += dx;
  }
  l.bounds.x += dx;
}

export function shift(l: Layout, dy: number): void {
  for (const p of l.prints) p.y += dy;
  for (const t of l.threads) {
    t.y0 += dy;
    t.y1 += dy;
    t.cy += dy;
  }
  l.bounds.y += dy;
}

/**
 * One print and a text block: the opening card (greeting) and the single-print scene (label). Landscape
 * frames put the text in a column on the right (`col` = its share of the width); portrait and square frames
 * put it under the print, and the pair is centred vertically. `textH` is the room the text needs below.
 */
export function cardLayout(aspect: number, m: Metrics, textH: number, col = 0.4, rot = -1.1, underMast = false): CardLayout {
  // the opening card has no masthead title, so its print may rise into the band; a labelled single print
  // stays under the chapter title (`underMast`)
  const top = underMast ? m.head : Math.round(m.head * 0.55);
  const box: Rect = { x: m.pad, y: top, w: m.W - 2 * m.pad, h: m.H - top - m.pad * 0.8 };
  const opts = { gap: 0, cap: m.cap, hang: m.hang, sag: m.sag, maxRows: 1, wallW: m.W, rots: [rot] };
  if (m.W / m.H >= 1.15) {
    const colW = Math.max(240 * m.u + 120, box.w * col);
    const pbox: Rect = { x: box.x, y: box.y, w: box.w - colW - m.pad, h: box.h };
    const layout = hangRows([aspect], pbox, { ...opts, maxPh: pbox.h * 0.86 });
    const tx = pbox.x + pbox.w + m.pad;
    return { layout, text: { x: tx, y: m.head, w: box.x + box.w - tx, h: m.H - m.head - m.pad }, side: "right" };
  }
  // the clock keeps the top band on portrait and square frames
  box.y = m.head;
  box.h = m.H - m.head - m.pad * 0.8;
  const gap = m.pad * 0.75;
  const pbox: Rect = { x: box.x, y: box.y, w: box.w, h: box.h - textH - gap };
  const layout = hangRows([aspect], pbox, { ...opts, maxPh: pbox.h * 0.92 });
  const b = layout.bounds;
  // centre print (with its thread above) and text together
  const block = m.hang + b.h + gap + textH;
  const want = box.y + m.hang + Math.max(0, (box.h - block) / 2);
  shift(layout, want - b.y);
  const ty = b.y + b.h + gap;
  return { layout, text: { x: box.x, y: ty, w: box.w, h: Math.max(0, box.y + box.h - ty) }, side: "below" };
}

/** Total photo area of a layout (for choosing between compositions). */
export function photoArea(l: Layout): number {
  return l.prints.reduce((s, p) => s + p.pw * p.ph, 0);
}

/**
 * Three prints as one large print beside a column of two (wide frames): fills a landscape wall far better
 * than three in a row. The column prints share a width. `side` puts the large print left or right.
 */
export function heroColumn(aspects: number[], box: Rect, o: { gap: number; cap: number; hang: number; rots?: number[]; side?: "left" | "right" }): Layout | null {
  if (aspects.length !== 3) return null;
  const [a0, a1, a2] = aspects as [number, number, number];
  const outerH = (ph: number) => o.hang + ph + 2 * matOf(ph) + o.cap;
  // column width cw (photo width) → column height; hero photo height hh ≤ box height
  const colH = (cw: number) => outerH(cw / a1) + outerH(cw / a2) + o.gap * 0.6;
  const colOuterW = (cw: number) => cw + 2 * Math.max(matOf(cw / a1), matOf(cw / a2));
  const fitsCol = (cw: number) => colH(cw) <= box.h;
  let lo = 0;
  let hi = box.w;
  for (let k = 0; k < 26; k++) {
    const mid = (lo + hi) / 2;
    if (fitsCol(mid)) lo = mid;
    else hi = mid;
  }
  let cw = lo;
  // hero as tall as the box allows (and the width left over)
  const heroPh = (cwNow: number) => {
    const wLeft = box.w - colOuterW(cwNow) - o.gap * 1.4;
    const ok = (h: number) => outerH(h) <= box.h && a0 * h + 2 * matOf(h) <= wLeft;
    let lo = 0;
    let hi = box.h;
    for (let k = 0; k < 26; k++) {
      const mid = (lo + hi) / 2;
      if (ok(mid)) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  let hh = heroPh(cw);
  // balance: shrink the column if the hero is squeezed far below the column's photos
  for (let k = 0; k < 30 && hh < 1.25 * Math.max(cw / a1, cw / a2) && cw > 40; k++) {
    cw *= 0.95;
    hh = heroPh(cw);
  }
  if (hh < 40 || cw < 40) return null;
  const m0 = matOf(hh);
  const heroW = a0 * hh + 2 * m0;
  const heroOuterH = hh + 2 * m0 + o.cap;
  const colW = colOuterW(cw);
  const totalW = heroW + o.gap * 1.4 + colW;
  const x0 = box.x + (box.w - totalW) / 2;
  const heroX = o.side === "right" ? x0 + colW + o.gap * 1.4 : x0;
  const colX = o.side === "right" ? x0 : x0 + heroW + o.gap * 1.4;
  const blockH = Math.max(o.hang + heroOuterH, colH(cw));
  const y0 = box.y + Math.max(0, (box.h - blockH) * 0.42);
  const prints: Placed[] = [{ i: 0, x: heroX, y: y0 + o.hang + (blockH - o.hang - heroOuterH) / 2, w: heroW, h: heroOuterH, pw: a0 * hh, ph: hh, m: m0, mb: m0 + o.cap, row: 0, rot: o.rots?.[0] ?? 0 }];
  let y = y0 + Math.max(0, (blockH - colH(cw)) / 2);
  for (const [i, a] of [[1, a1], [2, a2]] as const) {
    const ph = cw / a;
    const m = matOf(ph);
    const w = cw + 2 * m;
    prints.push({ i, x: colX + (colW - w) / 2, y: y + o.hang, w, h: ph + 2 * m + o.cap, pw: cw, ph, m, mb: m + o.cap, row: i, rot: o.rots?.[i] ?? 0 });
    y += outerH(ph) + o.gap * 0.6;
  }
  const l = Math.min(...prints.map((p) => p.x));
  const t = Math.min(...prints.map((p) => p.y));
  const r = Math.max(...prints.map((p) => p.x + p.w));
  const b = Math.max(...prints.map((p) => p.y + p.h));
  return { prints, threads: [], bounds: { x: l, y: t, w: r - l, h: b - t } };
}
