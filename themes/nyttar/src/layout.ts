/**
 * Nyttår geometry: pure functions (unit-tested). Prints are taped to the night sky in justified rows, each
 * with a strip of glitter tape across its top edge; the opening card pairs one print with the greeting.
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
  /** Vertical room above a print for its tape. */
  hang: number;
}

export function metrics(W: number, H: number, captions = true): Metrics {
  const u = Math.max(0.42, Math.min(1, Math.min(W / 1480, H / 1040)));
  const pad = Math.round(16 + 30 * u);
  // kicker + title on the left, clock + day + countdown on the right
  const head = Math.round(pad * 0.6 + 74 + 64 * u);
  const cap = captions ? Math.round(Math.max(30, 38 * u + 8)) : 0;
  const hang = Math.round(10 + 10 * u);
  return { W, H, u, pad, head, cap, hang };
}

/** Mat width for a photo height (cream paper border). */
export function matOf(photoH: number): number {
  return Math.max(7, Math.min(22, photoH * 0.045));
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

export interface Layout {
  prints: Placed[];
  /** Union of the print boxes (unrotated), for labels. */
  bounds: Rect;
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
  const tilt = ph * 0.03;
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
  /** Most rows to consider. */
  maxRows?: number;
  /** Cap on the photo height, e.g. a fraction of the box. */
  maxPh?: number;
  /** Rotation per print in degrees (deterministic, from the plan). */
  rots?: number[];
}

/**
 * Hang `aspects` in 1..maxRows rows inside `box`. Picks the split with the largest photo height (ties:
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
      // rows of very different width look like a wrapped line: 2 + 2 rather than 1 + 3
      const wide = rows.map((r, i) => rowWidth(r, hs[i]!, o.gap));
      const flush = Math.min(...wide) / Math.max(...wide);
      const score = area * Math.pow(even, 1.2) * Math.pow(flush, 0.5) * (1 - 0.04 * (split.length - 1));
      if (!best || score > best.score * 1.01) best = { rows, hs, score };
    }
  }
  const { rows, hs } = best!;
  const vgap = o.gap * 0.6;
  const blockH = hs.reduce((s, h) => s + o.hang + h + 2 * matOf(h) + o.cap, 0) + vgap * (rows.length - 1);
  // a little above centre, so the prints stay with the masthead rather than drifting to the floor
  let y = box.y + Math.max(0, (box.h - blockH) * 0.42);
  const prints: Placed[] = [];
  let idx = 0;
  rows.forEach((r, ri) => {
    const ph = hs[ri]!;
    const m = matOf(ph);
    const rowH = o.hang + ph + 2 * m + o.cap;
    const tilt = ph * 0.03;
    const widths = r.map((a) => a * ph + 2 * m);
    const rowW = widths.reduce((s, w) => s + w, 0) + (o.gap + tilt) * (r.length - 1);
    let x = box.x + (box.w - rowW) / 2;
    r.forEach((a, j) => {
      const w = widths[j]!;
      const top = y + o.hang;
      prints.push({ i: idx, x, y: top, w, h: ph + 2 * m + o.cap, pw: a * ph, ph, m, mb: m + o.cap, row: ri, rot: o.rots?.[idx] ?? 0 });
      idx++;
      x += w + o.gap + tilt;
    });
    y += rowH + vgap;
  });
  const l = Math.min(...prints.map((p) => p.x));
  const t = Math.min(...prints.map((p) => p.y));
  const r = Math.max(...prints.map((p) => p.x + p.w));
  const b = Math.max(...prints.map((p) => p.y + p.h));
  return { prints, bounds: { x: l, y: t, w: r - l, h: b - t } };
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

/** Moves a layout sideways. */
export function shiftX(l: Layout, dx: number): void {
  for (const p of l.prints) p.x += dx;
  l.bounds.x += dx;
}

/** Moves a layout down by dy. */
export function shift(l: Layout, dy: number): void {
  for (const p of l.prints) p.y += dy;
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
  const opts = { gap: 0, cap: m.cap, hang: m.hang, maxRows: 1, rots: [rot] };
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
  // centre print and text together
  const block = m.hang + b.h + gap + textH;
  const want = box.y + m.hang + Math.max(0, (box.h - block) / 2);
  shift(layout, want - b.y);
  const ty = b.y + b.h + gap;
  return { layout, text: { x: box.x, y: ty, w: box.w, h: Math.max(0, box.y + box.h - ty) }, side: "below" };
}
