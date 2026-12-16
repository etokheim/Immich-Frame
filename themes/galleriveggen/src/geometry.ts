/**
 * Galleriveggen geometry: pure functions from photos + viewport to print placements.
 * A print = photo + mat (+ optional frame). Mat and frame are proportional to the print's scale S
 * (S = pixel size of the photo's long-normalised unit), so a uniform scale() maps one hang onto another.
 */
import type { FramePhoto } from "@frame/shared";

export type FrameKind = "none" | "oak" | "black" | "walnut";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Metrics {
  W: number;
  H: number;
  /** Scale unit relative to a 1280×720 design. */
  u: number;
  pad: number;
  head: number;
  /** W/H < 0.95: rows instead of columns. */
  portrait: boolean;
  /** W/H < 1.2: text columns go on top instead of beside. */
  narrow: boolean;
  box: Rect;
  /** Smallest caption size (px): legible at ~2 m on the 11" target screen. */
  label: number;
  dpr: number;
}

/**
 * Mount (mat) per finish, as a fraction of the unit (the mockup's proportions): a generous paper-white
 * mount with a weighted bottom strip, where the pencilled date and ♥ count go on large prints.
 * `none` is a frameless print float-mounted on the same white paper.
 */
const KM: Record<FrameKind, number> = { none: 0.085, oak: 0.085, black: 0.085, walnut: 0.085 };
const KBM: Record<FrameKind, number> = { none: 1.45, oak: 1.45, black: 1.45, walnut: 1.45 };
const KF: Record<FrameKind, number> = { none: 0, oak: 0.024, black: 0.018, walnut: 0.02 };

export function metrics(W: number, H: number, dpr = 1): Metrics {
  const u = Math.max(0.44, Math.min(1.25, Math.min(W / 1280, H / 720)));
  const pad = Math.round(Math.max(16, 40 * u));
  const head = Math.round(Math.max(72, 100 * u));
  const top = head + Math.round(pad * 0.2);
  // base caption size: ≥ 16 CSS px everywhere (legible at ~2 m), ~21 px on the 11" frame (mockup scale)
  const label = Math.round(Math.max(16, 18.5 * u));
  return {
    W,
    H,
    u,
    pad,
    head,
    portrait: W / H < 0.95,
    narrow: W / H < 1.2,
    box: { x: pad, y: top, w: W - 2 * pad, h: H - top - Math.round(pad * 1.15) },
    label,
    dpr,
  };
}

let frameStyle: FrameKind | null = null;
/** Force one finish for a build (tests, overrides); null = the per-photo finish (mockup). */
export function setFrameStyle(kind: FrameKind | null): void {
  frameStyle = kind;
}

export function frameOf(photo: FramePhoto): FrameKind {
  if (frameStyle) return frameStyle;
  // as in the mockup: people in black frames, everything else white float mounts, light oak or black;
  // stable per photo, so a print keeps its frame when it is re-hung
  if (photo.people.length) return "black";
  let h = 0;
  for (let i = 0; i < photo.id.length; i++) h = (h * 33 + photo.id.charCodeAt(i)) >>> 0;
  const kinds: FrameKind[] = ["none", "oak", "black", "none", "black", "oak"];
  return kinds[h % kinds.length]!;
}

export const aspectOf = (p: FramePhoto) => Math.max(0.2, Math.min(5, (p.width || 1) / (p.height || 1)));

export interface Unit {
  uw: number;
  uh: number;
  f: number;
  k: number;
  kb: number;
}

export function unit(p: FramePhoto): Unit {
  const a = aspectOf(p);
  const iw = a >= 1 ? a : 1;
  const ih = a >= 1 ? 1 : 1 / a;
  const fk = frameOf(p);
  const f = KF[fk];
  const k = KM[fk];
  const kb = KBM[fk];
  return { uw: iw + 2 * k + 2 * f, uh: ih + k + k * kb + 2 * f, f, k, kb };
}

export const printAspect = (p: FramePhoto) => {
  const u = unit(p);
  return u.uw / u.uh;
};

export function fitS(p: FramePhoto, bw: number, bh: number): number {
  const u = unit(p);
  return Math.max(1, Math.min(bw / u.uw, bh / u.uh));
}

export function dims(p: FramePhoto, S: number) {
  const u = unit(p);
  return { w: u.uw * S, h: u.uh * S, m: u.k * S, mb: u.k * u.kb * S, f: u.f * S };
}

/** One placed print (centre, scale, rotation in degrees). */
export interface Placed {
  photo: FramePhoto;
  cx: number;
  cy: number;
  S: number;
  rot: number;
  z?: number;
}

function permutations<T>(a: T[]): T[][] {
  if (a.length <= 1) return [a.slice()];
  const out: T[][] = [];
  a.forEach((x, i) => permutations(a.filter((_, j) => j !== i)).forEach((r) => out.push([x, ...r])));
  return out;
}

export interface SalonOpts {
  /** 0..1 strength per photo (engine interest + relevance): the centre slot goes to a strong photo. */
  weight?: (p: FramePhoto) => number;
  /** Fraction of the box the hang may fill (< 1 leaves wall around it). */
  breath?: number;
  /** "base": columns stand on a shared baseline (wall label hangs under it); default: shared centre line. */
  align?: "centre" | "base";
}

/**
 * Salon hang: columns on a shared centre line (rows when the frame is portrait). Tries every photo as
 * the centre piece and every arrangement of the rest, scoring size, symmetry, balance and — when weights
 * are given — how strong the photo in the largest slot is.
 */
export function layoutSalon(photos: FramePhoto[], box: Rect, portrait: boolean | "auto", opts: SalonOpts = {}): Placed[] {
  if (portrait === "auto") {
    // near-square frames: take whichever orientation hangs the prints larger
    const a = layoutSalonDir(photos, box, false, opts);
    const b = layoutSalonDir(photos, box, true, opts);
    const area = (xs: Placed[]) => xs.reduce((s, it) => s + dims(it.photo, it.S).w * dims(it.photo, it.S).h, 0);
    return area(b) > area(a) * 1.08 ? b : a;
  }
  return layoutSalonDir(photos, box, portrait, opts);
}

/** Bounding rectangle of placed prints. */
export function boundsOf(items: Placed[]): Rect {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const it of items) {
    const d = dims(it.photo, it.S);
    x0 = Math.min(x0, it.cx - d.w / 2);
    y0 = Math.min(y0, it.cy - d.h / 2);
    x1 = Math.max(x1, it.cx + d.w / 2);
    y1 = Math.max(y1, it.cy + d.h / 2);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function layoutSalonDir(photos: FramePhoto[], box0: Rect, portrait: boolean, opts: SalonOpts): Placed[] {
  const breath = opts.breath ?? 1;
  const box = { x: box0.x + (box0.w * (1 - breath)) / 2, y: box0.y + (box0.h * (1 - breath)) / 2, w: box0.w * breath, h: box0.h * breath };
  const weight = opts.weight;
  const asp = (p: FramePhoto) => (portrait ? 1 / printAspect(p) : printAspect(p));
  const bw = portrait ? box.h : box.w;
  const bh = portrait ? box.w : box.h;
  const g = 0.065;
  let best: { cols: FramePhoto[][]; hs: number[]; ws: number[]; total: number; scale: number; score: number } | null = null;
  const centres = photos.length <= 5 ? photos : photos.slice(0, 1);
  for (const center of centres) {
    const rest = photos.filter((p) => p !== center);
    const shapes: FramePhoto[][][] = [];
    for (const q of permutations(rest)) {
      if (q.length === 4) shapes.push([[q[0]!, q[1]!], [center], [q[2]!, q[3]!]]);
      else if (q.length === 3) shapes.push([[q[0]!], [center], [q[1]!, q[2]!]]);
      else if (q.length === 2) {
        shapes.push([[q[0]!], [center], [q[1]!]]);
        // three prints: also a lead with a stacked pair beside it (on tall frames: a lead over a pair)
        shapes.push([[center], [q[0]!, q[1]!]]);
      } else if (q.length === 1) shapes.push([[center], [q[0]!]]);
      else shapes.push([[center]]);
    }
    for (const cols of shapes) {
      const hs = cols.map((c) => (c.includes(center) ? 1 : c.length > 1 ? (cols.length === 2 ? 1 : 0.92) : photos.length === 2 ? 1 : 0.7));
      const ws = cols.map((c, k) => (hs[k]! - g * (c.length - 1)) / c.reduce((s, p) => s + 1 / asp(p), 0));
      const total = ws.reduce((a, b) => a + b, 0) + g * 1.4 * (cols.length - 1);
      const scale = Math.min(bh, bw / total);
      const sym = Math.abs(ws[0]! - ws[ws.length - 1]!) / Math.max(...ws);
      const thin = Math.min(...ws) / Math.max(...ws);
      // used area of the box, favouring symmetric hangs and avoiding sliver columns
      const area = (total * scale * scale) / (bw * bh);
      // print areas (unit-relative): avoid a tiny print stranded next to big ones
      const areas = cols.flatMap((c, k) => c.map((p) => ws[k]! * (ws[k]! / asp(p))));
      const small = Math.sqrt(Math.min(...areas) / Math.max(...areas));
      // the photograph in the biggest slot should earn it
      let strong = 1;
      if (weight && photos.length > 2) {
        const flat = cols.flat();
        let ti = 0;
        for (let i = 1; i < areas.length; i++) if (areas[i]! > areas[ti]! * 1.01) ti = i;
        strong = 0.72 + 0.56 * weight(flat[ti]!);
      }
      const score = area * (1 - sym * 0.3) * (0.7 + 0.3 * thin) * (0.62 + 0.38 * small) * strong;
      if (!best || score > best.score) best = { cols, hs, ws, total, scale, score };
    }
  }
  if (!best) return [];
  const { cols, hs, ws, total, scale } = best;
  let x = (bw - total * scale) / 2;
  const out: Placed[] = [];
  const maxH = Math.max(...hs) * scale;
  const base = opts.align === "base" && !portrait;
  cols.forEach((c, k) => {
    const cw = ws[k]! * scale;
    const ch = hs[k]! * scale;
    let y = base ? bh / 2 + maxH / 2 - ch : bh / 2 - ch / 2;
    for (const p of c) {
      const h = cw / asp(p);
      let it = { x, y, w: cw, h };
      if (portrait) it = { x: y, y: x, w: h, h: cw };
      out.push({ photo: p, cx: box.x + it.x + it.w / 2, cy: box.y + it.y + it.h / 2, S: it.w / unit(p).uw, rot: 0 });
      y += h + g * scale;
    }
    x += cw + g * 1.4 * scale;
  });
  return out;
}

/** "Nye bilete": text column + a loose, just-delivered pile of up to 5 prints. */
export function layoutIntro(photos: FramePhoto[], m: Metrics): { items: Placed[]; text: Rect } {
  const box = m.box;
  let tb: Rect;
  let pb: Rect;
  if (!m.narrow) {
    const tw = Math.min(box.w * 0.4, 470 * m.u + 40);
    tb = { x: box.x, y: box.y, w: tw, h: box.h };
    pb = { x: box.x + tw + m.pad * 0.6, y: box.y, w: box.w - tw - m.pad * 0.6, h: box.h };
  } else {
    const th = Math.min(box.h * 0.42, 300 * m.u + 90);
    tb = { x: box.x, y: box.y, w: box.w, h: th };
    pb = { x: box.x, y: box.y + th + m.pad * 0.4, w: box.w, h: box.h - th - m.pad * 0.4 };
  }
  const n = photos.length;
  const spots: Array<[number, number, number, number]> =
    n === 1
      ? [[0, 0, -1.5, 0.92]]
      : n === 2
        ? [
            [-0.2, -0.02, -3.5, 0.66],
            [0.21, 0.03, 3, 0.66],
          ]
        : n === 3
          ? [
              [0.02, 0.02, -1.2, 0.62],
              [-0.3, -0.16, -5, 0.48],
              [0.31, 0.18, 4.5, 0.48],
            ]
          : m.narrow
            ? [
                // tall frames: the pile is wider than high, so the lead is smaller and the others spread out
                [0.0, 0.0, -1, 0.42],
                [-0.335, -0.27, -3.5, 0.38],
                [0.335, -0.28, 3, 0.36],
                [-0.33, 0.29, 2, 0.36],
                [0.335, 0.29, -2.5, 0.38],
              ]
            : [
                // the mockup's delivery pile: a large lead print on top of four tilted ones
                [0.01, 0.03, -1.2, 0.57],
                [-0.3, -0.24, -5, 0.42],
                [0.31, -0.25, 4.5, 0.4],
                [-0.29, 0.26, 3, 0.4],
                [0.3, 0.26, -3.5, 0.42],
              ];
  const items = photos.slice(0, 5).map((p, i) => {
    const s = spots[i % spots.length]!;
    const S = fitS(p, pb.w * s[3], pb.h * s[3] * 1.06);
    const d = dims(p, S);
    let cx = pb.x + pb.w / 2 + s[0] * pb.w;
    let cy = pb.y + pb.h / 2 + s[1] * pb.h;
    cx = Math.min(Math.max(cx, pb.x + d.w / 2 + 6), pb.x + pb.w - d.w / 2 - 6);
    cy = Math.min(Math.max(cy, pb.y + d.h / 2 + 6), pb.y + pb.h - d.h / 2 - 6);
    return { photo: p, cx, cy, S, rot: s[2], z: i === 0 ? 10 : i };
  });
  return { items, text: tb };
}

/**
 * Par: an asymmetric pair — a lead print and a smaller companion with generous wall between them,
 * the companion aligned to the lead's top or bottom line. Side by side on wide frames, stacked
 * (companion tucked to one side) on tall ones, whichever hangs the lead larger.
 */
export function layoutPair(lead: FramePhoto, comp: FramePhoto, m: Metrics, o: { side: "left" | "right"; align: "top" | "bottom" }): Placed[] {
  const box = m.box;
  const A = printAspect(lead);
  const B = printAspect(comp);
  // the companion gets about half the lead's area, whatever the two orientations are. A portrait beside a
  // landscape lead needs nearly the lead's height for that: capping it lower left a postage stamp (≈ 30 %)
  // stranded beside the lead. It still reads as the companion: narrower, smaller, on the lead's line.
  const share = 0.5;
  const rs = Math.max(0.5, Math.min(0.94, Math.sqrt((share * A) / B))); // height ratio side by side
  const rt = Math.max(0.5, Math.min(0.86, Math.sqrt((share * B) / A))); // width ratio stacked
  const gap = Math.max(m.pad * 1.6, m.W * 0.055);
  const HL = Math.min(box.h * 0.94, (box.w * 0.96 - gap) / (A + rs * B));
  const sideArea = HL * HL * A;
  // stacked: lead full width, companion below at rt × width
  const WL = Math.min(box.w * 0.94, (box.h * 0.96 - gap * 0.6) / (1 / A + rt / B));
  const stackArea = (WL * WL) / A;
  if (sideArea >= stackArea * 0.95 || !m.narrow) {
    const wl = HL * A;
    const hc = HL * rs;
    const wc = hc * B;
    const x0 = box.x + (box.w - (wl + gap + wc)) / 2;
    const yl = box.y + (box.h - HL) / 2;
    const leadX = o.side === "left" ? x0 : x0 + wc + gap;
    const compX = o.side === "left" ? x0 + wl + gap : x0;
    const compY = o.align === "top" ? yl : yl + HL - hc;
    return [
      { photo: lead, cx: leadX + wl / 2, cy: yl + HL / 2, S: HL / unit(lead).uh, rot: 0 },
      { photo: comp, cx: compX + wc / 2, cy: compY + hc / 2, S: hc / unit(comp).uh, rot: 0 },
    ];
  }
  const hl = WL / A;
  const wc = WL * rt;
  const hc = wc / B;
  const y0 = box.y + (box.h - (hl + gap * 0.6 + hc)) / 2;
  const xl = box.x + (box.w - WL) / 2;
  const compX = o.side === "left" ? xl + WL - wc : xl;
  const compY = y0 + hl + gap * 0.6;
  return [
    { photo: lead, cx: xl + WL / 2, cy: y0 + hl / 2, S: WL / unit(lead).uw, rot: 0 },
    { photo: comp, cx: compX + wc / 2, cy: compY + hc / 2, S: wc / unit(comp).uw, rot: 0 },
  ];
}

/** Hero: one print with a caption column (or below it when narrow / captions off). */
export function layoutHero(p: FramePhoto, m: Metrics, caption: boolean): { item: Placed; cap: Rect | null } {
  const box = m.box;
  if (!caption) {
    const S = fitS(p, box.w, box.h);
    return { item: { photo: p, cx: box.x + box.w / 2, cy: box.y + box.h / 2, S, rot: 0 }, cap: null };
  }
  if (!m.narrow) {
    // a column wide enough for a two-line title at display size
    const capW = Math.min(Math.max(box.w * 0.34, 270), 460 * m.u + 60);
    const gap = m.pad * 1.3;
    const S = fitS(p, box.w - capW - gap, box.h);
    const d = dims(p, S);
    const x0 = box.x + (box.w - (d.w + gap + capW)) / 2;
    return { item: { photo: p, cx: x0 + d.w / 2, cy: box.y + box.h / 2, S, rot: 0 }, cap: { x: x0 + d.w + gap, y: box.y, w: capW, h: box.h } };
  }
  const capH = Math.max(170, Math.min(box.h * 0.3, 260));
  const gap = m.pad * 0.6;
  const S = fitS(p, box.w, box.h - capH - gap);
  const d = dims(p, S);
  const y0 = box.y + (box.h - (d.h + gap + capH)) / 2;
  const cw = Math.max(d.w, Math.min(box.w, 440));
  return {
    item: { photo: p, cx: box.x + box.w / 2, cy: y0 + d.h / 2, S, rot: 0 },
    cap: { x: box.x + (box.w - cw) / 2, y: y0 + d.h + gap, w: cw, h: capH },
  };
}

/** Diptych: two prints at equal height (side by side), or stacked when that is clearly bigger. */
export function layoutDiptych(ps: FramePhoto[], m: Metrics, caption: boolean): { items: Placed[]; caps: Array<Rect & { photo: FramePhoto }> } {
  const box = m.box;
  const [a, b] = ps as [FramePhoto, FramePhoto];
  const capH = caption ? Math.round(m.label * 3.3 + 10) : 0;
  const gap = Math.max(m.pad * 1.3, 24);
  const sumA = printAspect(a) + printAspect(b);
  const Hside = Math.min(box.h - capH, (box.w - gap) / sumA);
  // stacked variant: equal width
  const sumInv = 1 / printAspect(a) + 1 / printAspect(b);
  const Wstack = Math.min(box.w, (box.h - 2 * capH - gap) / sumInv);
  const areaSide = Hside * Hside * sumA;
  const areaStack = Wstack * Wstack * sumInv;
  const items: Placed[] = [];
  const caps: Array<Rect & { photo: FramePhoto }> = [];
  if (areaStack > areaSide * 1.02) {
    let y = box.y + (box.h - (Wstack * sumInv + gap + 2 * capH)) / 2;
    for (const p of [a, b]) {
      const h = Wstack / printAspect(p);
      items.push({ photo: p, cx: box.x + box.w / 2, cy: y + h / 2, S: Wstack / unit(p).uw, rot: 0 });
      caps.push({ x: box.x + (box.w - Wstack) / 2, y: y + h + 8, w: Wstack, h: capH, photo: p });
      y += h + capH + gap;
    }
    return { items, caps };
  }
  let x = box.x + (box.w - (Hside * sumA + gap)) / 2;
  const y = box.y + (box.h - capH - Hside) / 2;
  for (const p of [a, b]) {
    const w = Hside * printAspect(p);
    items.push({ photo: p, cx: x + w / 2, cy: y + Hside / 2, S: Hside / unit(p).uh, rot: 0 });
    caps.push({ x, y: y + Hside + Math.round(10 * m.u + 6), w, h: capH, photo: p });
    x += w + gap;
  }
  return { items, caps };
}

export interface OtdGroup {
  years: number;
  photos: FramePhoto[];
}

export interface OtdLayout {
  items: Placed[];
  labels: Array<{ x: number; y: number; w: number; years: number; year: number }>;
  title: Rect;
  /** Distance the wall layer pans (0 = everything fits). */
  pan: number;
  /** Labels/prints live in a layer that pans; the title stays put when narrow. */
  titleInPan: boolean;
}

/**
 * "Ein dag som i dag": an exhibition wall grouped by years ago, panned slowly when it is wider than the frame.
 * `labelW` estimates the width of a year label's text (px), so the edge never cuts one mid-word.
 */
export function layoutOtd(groups: OtdGroup[], m: Metrics, allowPan: boolean, labelW?: (years: number) => number): OtdLayout {
  const box = m.box;
  const lh = Math.round(m.label * 2.65 + 22 * m.u + 16);
  let title: Rect;
  let rowY: number;
  let rowH: number;
  let x0: number;
  if (!m.narrow) {
    const tw = Math.min(box.w * 0.36, 400 * m.u + 50);
    title = { x: box.x, y: box.y, w: tw, h: box.h };
    rowY = box.y;
    rowH = box.h;
    x0 = box.x + tw + m.pad * 1.2;
  } else {
    const th = Math.min(box.h * 0.32, 220 * m.u + 70);
    title = { x: box.x, y: box.y, w: box.w, h: th };
    rowY = box.y + th + m.pad * 0.3;
    rowH = box.h - th - m.pad * 0.3;
    x0 = box.x;
  }
  const avail = box.x + box.w - x0;
  const gi = 0.07;
  const gg = Math.max(70 * m.u, m.W * 0.07);
  const sumA = groups.reduce((s, g) => s + g.photos.reduce((t, p) => t + printAspect(p), 0) + gi * (g.photos.length - 1), 0);
  // leave bare wall under the row for the "more" note in case the wall pans
  const full = Math.min((rowH - lh) * 0.92, rowH * 0.8, rowH - lh - (allowPan ? m.label * 2.8 : 0));
  // fit everything when that keeps the prints at ≥ half height; a wall that is only a little too wide
  // would otherwise look accidentally clipped
  const fitPh = (avail - gg * (groups.length - 1)) / sumA;
  const place = (ph: number) => {
    const xs: Array<{ p: FramePhoto; x: number; w: number }> = [];
    const ls: Array<{ x: number; w: number; years: number; year: number }> = [];
    let x = x0;
    for (const g of groups) {
      const gx = x;
      for (const p of g.photos) {
        const w = ph * printAspect(p);
        xs.push({ p, x, w });
        x += w + gi * ph;
      }
      x -= gi * ph;
      ls.push({ x: gx, w: x - gx, years: g.years, year: Number((g.photos[0]?.takenAt ?? "0").slice(0, 4)) });
      x += gg;
    }
    return { xs, ls, end: x - gg + m.pad };
  };
  let ph: number;
  if (m.narrow && allowPan) {
    // tall and square frames (mockup): the most recent year hangs whole, at the largest size that keeps it
    // inside the frame; the older years wait off-frame and pan in. (A row fitted to the frame would shrink
    // to postage stamps; a row sized to the full height showed one print and a cut-off sliver.)
    const g0 = groups[0]?.photos ?? [];
    const firstA = g0.reduce((s, p) => s + printAspect(p), 0) + gi * Math.max(0, g0.length - 1);
    const firstFit = firstA ? (box.x + box.w - x0) / firstA : full;
    ph = Math.min(full, Math.max(fitPh, firstFit, full * 0.5));
  } else {
    ph = Math.min(full, Math.max(fitPh, full * (allowPan ? 0.5 : 0.3)));
  }
  let P = place(ph);
  if (P.end > m.W + 1) {
    // the wall continues off-frame: make the continuation deliberate. Either the frame edge cuts the
    // straddling print between ~30 % and ~60 % of its width (never a sliver, never an almost-whole print)
    // with its year label still legible, or the edge falls on bare wall between two years.
    const P0 = P;
    const ph0 = ph;
    const cutErr = (q: ReturnType<typeof place>) => {
      // a year label that starts on screen must show its whole text («For fem år sid…» reads as clipped)
      for (const l of q.ls) if (l.x < m.W && l.x + (labelW?.(l.years) ?? 0) > m.W - 4) return 1;
      const s = q.xs.find((it) => it.x < m.W && it.x + it.w > m.W);
      // bare wall at the edge: fine when the next year starts off-frame and the last print stands clear
      if (!s) return m.narrow && !q.xs.some((it) => it.x < m.W && it.x + it.w > m.W - m.pad * 0.5) ? 0 : 1;
      const f = (m.W - s.x) / s.w;
      return f >= 0.3 && f <= 0.6 ? 0 : Math.abs(f - 0.45);
    };
    let best = { ph, P, e: cutErr(P) };
    // tall frames keep their large prints: shrink only a little for a clean edge, else re-space (below)
    const kMin = m.narrow ? (ph0 / full) * 0.92 : 0.72;
    for (let k = 1; k >= kMin && best.e > 0; k -= 0.01) {
      const h = Math.min(ph0, full * k);
      const q = place(h);
      if (q.end <= m.W + 1) break;
      const e = cutErr(q);
      if (e < best.e) best = { ph: h, P: q, e };
    }
    ph = best.ph;
    P = best.P;
    if (best.e > 0) {
      // no clean cut at any size: keep the largest prints and start the year that would straddle the
      // edge just off-frame instead (a wider wall gap between two years; the pan brings it in)
      ph = ph0;
      P = P0;
      // the first print (or year label) that does not stand clear of the edge moves off-frame with its year
      const lim = m.W - m.pad * 0.5;
      const it = P.xs.find((q) => q.x + q.w > lim);
      const fromIt = it ? [...P.ls].reverse().find((l) => l.x <= it.x + 0.5) : undefined;
      const lab = P.ls.find((l) => l.x < m.W && l.x + (labelW?.(l.years) ?? 0) > m.W - 4);
      const from = fromIt && lab ? (fromIt.x < lab.x ? fromIt : lab) : (fromIt ?? lab);
      if (from && from.x > x0 + 1) {
        const dx = m.W + m.pad * 0.5 - from.x;
        for (const it of P.xs) if (it.x >= from.x - 0.5) it.x += dx;
        for (const l of P.ls) if (l.x >= from.x - 0.5) l.x += dx;
        P.end += dx;
      }
    }
  }
  // tall frames: the title sits just above the row and the two hang as one group on the optical centre
  let py = rowY + lh + (rowH - lh - ph) / 2;
  if (m.narrow) {
    const slack = Math.max(0, rowH - lh - ph);
    title = { ...title, y: title.y + slack * 0.3 };
    py = rowY + lh + slack * 0.3;
  }
  const items: Placed[] = P.xs.map(({ p, x, w }) => ({ photo: p, cx: x + w / 2, cy: py + ph / 2, S: ph / unit(p).uh, rot: 0 }));
  const labels: OtdLayout["labels"] = P.ls.map((l) => ({ ...l, y: py - lh }));
  return { items, labels, title, pan: Math.max(0, Math.round(P.end - m.W)), titleInPan: !m.narrow };
}
