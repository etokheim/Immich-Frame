/**
 * Kjøkkenbordet geometry: pure functions (no DOM), unit-tested. Everything is in CSS px of the stage.
 *
 * The table keeps a slim band at the top for the clock and the chapter label (chrome kept clear of the
 * prints); every print, including its rotation, is fitted inside the box below it.
 */
import type { FramePhoto } from "@frame/shared";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Mode = "wide" | "square" | "tall";
export type Style = "polaroid" | "print" | "glossy";
export type Deco = "tape" | "corners" | "clip" | null;

export interface Metrics {
  W: number;
  H: number;
  u: number;
  pad: number;
  /** Height of the clock band at the top (no prints in it). */
  head: number;
  timeFs: number;
  dayFs: number;
  mode: Mode;
  /** Frames ≥ 1200×800: room for one more print per scene. */
  large: boolean;
  /** Frames under 700 px in either direction: fewer prints per scene. */
  small: boolean;
  /** Where prints may lie. */
  box: Rect;
}

export function metrics(W: number, H: number): Metrics {
  const u = Math.max(0.42, Math.min(1.25, Math.min(W / 1280, H / 800)));
  const pad = Math.round(Math.max(14, 30 * u));
  const timeFs = Math.round(Math.max(26, 36 * u));
  const dayFs = Math.round(Math.max(17, 20 * u));
  const head = Math.round(pad * 0.5 + timeFs * 1.2 + Math.max(10, pad * 0.45));
  const ar = W / H;
  const mode: Mode = ar >= 1.2 ? "wide" : ar >= 0.86 ? "square" : "tall";
  const box = { x: pad, y: head, w: W - 2 * pad, h: H - head - Math.round(pad * 0.8) };
  return { W, H, u, pad, head, timeFs, dayFs, mode, large: W >= 1200 && H >= 800, small: Math.min(W, H) < 700, box };
}

export const aspectOf = (p: FramePhoto) => (p.width > 0 && p.height > 0 ? p.width / p.height : 1.5);

/** Print styles: side border (sig), extra bottom strip (beta) as fractions of the width; crop range. */
export const STYLES: Record<Style, { sig: number; beta: number; amin: number; amax: number }> = {
  // polaroid: thinner border than the sketch (review: larger photos), still a proper writing strip
  polaroid: { sig: 0.05, beta: 0.165, amin: 0.78, amax: 1.25 },
  print: { sig: 0.034, beta: 0.085, amin: 0.6, amax: 1.75 },
  glossy: { sig: 0, beta: 0, amin: 0.6, amax: 1.8 },
};

export interface PrintGeom {
  style: Style;
  /** Outer size. */
  w: number;
  h: number;
  /** Side border. */
  s: number;
  /** Photo window. */
  pw: number;
  ph: number;
  /** Bottom strip under the photo (incl. nothing of the side border). */
  b: number;
  /** Photo window aspect (after cropping into the style's range). */
  a: number;
}

/** Largest print of `style` that fits a bw×bh box (unrotated). */
export function geom(aspect: number, style: Style, bw: number, bh: number, forced?: number): PrintGeom {
  const S = STYLES[style];
  const a = forced ?? Math.max(S.amin, Math.min(S.amax, aspect));
  const k = (1 - 2 * S.sig) / a + S.sig + S.beta;
  const w = Math.max(40, Math.min(bw, bh / k));
  const s = w * S.sig;
  const pw = w - 2 * s;
  const ph = pw / a;
  const h = w * k;
  return { style, w, h, s, pw, ph, b: h - s - ph, a };
}

/** Axis-aligned bounds of a w×h box rotated by `rot` degrees. */
export function rotatedSize(w: number, h: number, rot: number): { w: number; h: number } {
  const r = (Math.abs(rot) * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return { w: w * c + h * s, h: w * s + h * c };
}

export interface Slot {
  photo: FramePhoto;
  style: Style;
  cx: number;
  cy: number;
  rot: number;
  z: number;
  g: PrintGeom;
  deco: Deco;
  /** Which side of the strip the handwritten date sits on. */
  capSide: "left" | "right" | "centre";
}

export interface SlotSpec {
  photo: FramePhoto;
  style: Style;
  cx: number;
  cy: number;
  bw: number;
  bh: number;
  rot: number;
  z?: number;
  deco?: Deco;
  capSide?: Slot["capSide"];
  /** Force the photo window aspect (pile prints share one size). */
  aspect?: number;
}

/** Resolve a spec into a slot whose rotated bounds lie inside `box` (shrunk, then nudged in). */
export function place(spec: SlotSpec, box: Rect): Slot {
  let g = geom(aspectOf(spec.photo), spec.style, spec.bw, spec.bh, spec.aspect);
  let r = rotatedSize(g.w, g.h, spec.rot);
  // tape across the corners hangs over the print's sides: keep it on the table as well (room on both sides)
  const overOf = (w: number) => (spec.deco === "corners" ? Math.min(40, w * 0.075) : 0);
  const k = Math.min(1, (box.w - 2 * overOf(g.w)) / r.w, box.h / r.h);
  if (k < 1) {
    g = geom(aspectOf(spec.photo), spec.style, g.w * k * 0.999, g.h * k * 0.999, spec.aspect);
    r = rotatedSize(g.w, g.h, spec.rot);
  }
  const over = overOf(g.w);
  const cx = Math.max(box.x + r.w / 2 + over, Math.min(box.x + box.w - r.w / 2 - over, spec.cx));
  const cy = Math.max(box.y + r.h / 2, Math.min(box.y + box.h - r.h / 2, spec.cy));
  return { photo: spec.photo, style: spec.style, cx, cy, rot: spec.rot, z: spec.z ?? 2, g, deco: spec.deco ?? null, capSide: spec.capSide ?? "centre" };
}

export function boundsOf(slots: Slot[]): Rect {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const s of slots) {
    const r = rotatedSize(s.g.w, s.g.h, s.rot);
    x0 = Math.min(x0, s.cx - r.w / 2);
    y0 = Math.min(y0, s.cy - r.h / 2);
    x1 = Math.max(x1, s.cx + r.w / 2);
    y1 = Math.max(y1, s.cy + r.h / 2);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Centre a group in the box (keeps the arrangement; the table should not look left-heavy). */
export function centre(slots: Slot[], box: Rect, axes: "x" | "y" | "xy" = "xy"): void {
  if (!slots.length) return;
  const b = boundsOf(slots);
  const dx = axes.includes("x") ? box.x + (box.w - b.w) / 2 - b.x : 0;
  const dy = axes.includes("y") ? box.y + (box.h - b.h) / 2 - b.y : 0;
  for (const s of slots) {
    s.cx += dx;
    s.cy += dy;
  }
}

/** Shrink a group about each print's centre until no two rotated bounds intersect (stacked layouts). */
export function separate(slots: Slot[], gap = 6): void {
  for (let it = 0; it < 24; it++) {
    let hit = false;
    for (let i = 0; i < slots.length; i++)
      for (let j = i + 1; j < slots.length; j++) if (overlaps(slots[i]!, slots[j]!, -gap)) hit = true;
    if (!hit) return;
    for (const s of slots) s.g = geom(aspectOf(s.photo), s.style, s.g.w * 0.96, s.g.h * 0.96, s.g.a);
  }
}

/** True when the rotated bounds of a and b intersect by more than `tol` px. */
export function overlaps(a: Slot, b: Slot, tol = 2): boolean {
  const ra = rotatedSize(a.g.w, a.g.h, a.rot);
  const rb = rotatedSize(b.g.w, b.g.h, b.rot);
  const ix = Math.min(a.cx + ra.w / 2, b.cx + rb.w / 2) - Math.max(a.cx - ra.w / 2, b.cx - rb.w / 2);
  const iy = Math.min(a.cy + ra.h / 2, b.cy + rb.h / 2) - Math.max(a.cy - ra.h / 2, b.cy - rb.h / 2);
  return ix > tol && iy > tol;
}

const styleFor = (p: FramePhoto, i: number): Style => (p.people.length ? "polaroid" : i % 2 ? "glossy" : "print");

// ------------------------------------------------------------------ scenes

/**
 * «Eitt stort og nokre små»: the strongest photo as one big taped print, up to two small ones beside it
 * (below it on tall frames) and, on large frames, a third glossy peeking from under the big one.
 */
export function layoutHero(big: FramePhoto, smalls: FramePhoto[], m: Metrics): { slots: Slot[]; overlap: boolean } {
  const B = m.box;
  const peek = smalls.length >= 3 && m.mode === "wide" && m.large ? smalls[2]! : null;
  const side = smalls.slice(0, 2);
  const slots: Slot[] = [];
  if (m.mode === "tall") {
    const bigH = side.length ? B.h * 0.58 : B.h * 0.92;
    const hero = place({ photo: big, style: "print", cx: B.x + B.w / 2, cy: B.y + bigH / 2, bw: B.w * 0.99, bh: bigH, rot: -1.4, deco: "corners", capSide: "left", z: 4 }, B);
    slots.push(hero);
    const top = hero.cy + rotatedSize(hero.g.w, hero.g.h, hero.rot).h / 2 + B.h * 0.025;
    const rest = { x: B.x, y: top, w: B.w, h: B.y + B.h - top };
    side.forEach((p, i) => {
      const n = side.length;
      const cx = rest.x + (rest.w * (i + 0.5)) / n;
      slots.push(place({ photo: p, style: p.people.length || n === 1 ? "polaroid" : "print", cx, cy: rest.y + rest.h / 2, bw: (rest.w / n) * 0.9, bh: rest.h * 0.96, rot: i ? 4 : -3.5, deco: i ? "clip" : null, z: 3 }, B));
    });
    centre(slots, B, "y");
    return { slots, overlap: false };
  }
  const n = side.length;
  const frac = n === 0 ? 0.92 : m.mode === "square" ? 0.6 : peek ? 0.56 : 0.62;
  const leftX = peek ? B.x + B.w * 0.165 : B.x;
  const g0 = geom(aspectOf(big), "print", B.w * frac, B.h * 0.97);
  const r0 = rotatedSize(g0.w, g0.h, -1.6);
  const hero = place({ photo: big, style: "print", cx: n ? leftX + r0.w / 2 : B.x + B.w / 2, cy: B.y + B.h / 2, bw: B.w * frac, bh: B.h * 0.97, rot: -1.6, deco: "corners", capSide: "left", z: 4 }, B);
  slots.push(hero);
  if (n) {
    const gap = Math.max(14, B.w * 0.025);
    const x0 = hero.cx + r0.w / 2 + gap;
    const col = { x: x0, y: B.y, w: B.x + B.w - x0, h: B.h };
    side.forEach((p, i) => {
      const cy = n === 1 ? col.y + col.h / 2 : col.y + (col.h * (i ? 0.75 : 0.25));
      slots.push(
        place(
          { photo: p, style: p.people.length ? "polaroid" : i ? "print" : "polaroid", cx: col.x + col.w / 2, cy, bw: col.w * 0.94, bh: (col.h / Math.max(1, n)) * 0.94, rot: i ? -4 : 5, deco: i ? null : "clip", z: 3 },
          { x: col.x, y: B.y, w: col.w, h: B.h },
        ),
      );
    });
  }
  if (peek) {
    slots.unshift(place({ photo: peek, style: "glossy", cx: B.x + B.w * 0.1, cy: B.y + B.h * 0.25, bw: B.w * 0.2, bh: B.h * 0.36, rot: -8, capSide: "left", z: 1 }, B));
  }
  if (!peek) centre(slots, B, "x");
  return { slots, overlap: !!peek };
}

/** One photo on its own: a large taped print (1-photo chapters). */
export function layoutSingle(p: FramePhoto, m: Metrics): Slot[] {
  const B = m.box;
  const style: Style = p.people.length && aspectOf(p) < 1.3 ? "polaroid" : "print";
  return [place({ photo: p, style, cx: B.x + B.w / 2, cy: B.y + B.h / 2, bw: B.w * 0.86, bh: B.h * 0.97, rot: -1.2, deco: "tape", capSide: style === "print" ? "right" : "centre", z: 3 }, B)];
}

/** «Portrettpar»: two prints side by side (stacked and staggered on tall frames). */
export function layoutPair(a: FramePhoto, b: FramePhoto, m: Metrics): Slot[] {
  const B = m.box;
  const portraits = aspectOf(a) < 1 && aspectOf(b) < 1;
  const style: Style = portraits ? "polaroid" : "print";
  const stack = m.mode === "tall" || (m.mode === "square" && !portraits);
  let slots: Slot[];
  if (stack) {
    slots = [
      place({ photo: a, style, cx: B.x + B.w * 0.42, cy: B.y + B.h * 0.26, bw: B.w * (portraits ? 0.62 : 0.86), bh: B.h * 0.49, rot: -3, z: 2 }, B),
      place({ photo: b, style, cx: B.x + B.w * 0.58, cy: B.y + B.h * 0.75, bw: B.w * (portraits ? 0.62 : 0.86), bh: B.h * 0.49, rot: 2.6, z: 3 }, B),
    ];
    // the two prints share the height: pull them together, never over each other
    const [t, u] = slots as [Slot, Slot];
    const gap = Math.max(14, B.h * 0.025);
    const ht = rotatedSize(t.g.w, t.g.h, t.rot).h;
    const hu = rotatedSize(u.g.w, u.g.h, u.rot).h;
    if (ht + hu + gap > B.h) {
      const k = (B.h - gap) / (ht + hu);
      t.g = geom(aspectOf(t.photo), style, t.g.w * k, t.g.h * k, t.g.a);
      u.g = geom(aspectOf(u.photo), style, u.g.w * k, u.g.h * k, u.g.a);
    }
    const ht2 = rotatedSize(t.g.w, t.g.h, t.rot).h;
    const hu2 = rotatedSize(u.g.w, u.g.h, u.rot).h;
    const y0 = B.y + (B.h - (ht2 + hu2 + gap)) / 2;
    t.cy = y0 + ht2 / 2;
    u.cy = y0 + ht2 + gap + hu2 / 2;
    // a gentle stagger around the centre line
    const wt = rotatedSize(t.g.w, t.g.h, t.rot).w;
    const wu = rotatedSize(u.g.w, u.g.h, u.rot).w;
    const off = Math.min(B.w * 0.06, (B.w - Math.max(wt, wu)) / 2);
    t.cx = B.x + B.w / 2 - off * 0.6;
    u.cx = B.x + B.w / 2 + off * 0.6;
    separate(slots);
  } else {
    const bw = B.w * 0.47;
    slots = [
      place({ photo: a, style, cx: B.x + B.w * 0.26, cy: B.y + B.h * 0.485, bw, bh: B.h * 0.96, rot: -3, z: 2 }, B),
      place({ photo: b, style, cx: B.x + B.w * 0.74, cy: B.y + B.h * 0.515, bw, bh: B.h * 0.96, rot: 1.6, z: 3 }, B),
    ];
    // close the gap between them to a hand's width, then centre the pair
    const [l, r] = slots as [Slot, Slot];
    let rl = rotatedSize(l.g.w, l.g.h, l.rot);
    let rr = rotatedSize(r.g.w, r.g.h, r.rot);
    const gap = Math.max(18, B.w * 0.035);
    // two rotated prints plus the gap must still lie on the table
    if (rl.w + rr.w + gap > B.w) {
      const k = (B.w - gap) / (rl.w + rr.w);
      l.g = geom(aspectOf(l.photo), style, l.g.w * k * 0.999, l.g.h * k * 0.999, l.g.a);
      r.g = geom(aspectOf(r.photo), style, r.g.w * k * 0.999, r.g.h * k * 0.999, r.g.a);
      rl = rotatedSize(l.g.w, l.g.h, l.rot);
      rr = rotatedSize(r.g.w, r.g.h, r.rot);
    }
    const mid = (l.cx + rl.w / 2 + r.cx - rr.w / 2) / 2;
    l.cx = mid - gap / 2 - rl.w / 2;
    r.cx = mid + gap / 2 + rr.w / 2;
    centre(slots, B, "x");
  }
  return slots;
}

/** «Vifte»: prints dealt in an arc, the centre one on top and taped; a zig-zag cascade on tall frames. */
export function layoutFan(photos: FramePhoto[], m: Metrics): Slot[] {
  const B = m.box;
  const n = photos.length;
  const mid = (n - 1) / 2;
  if (m.mode === "tall") {
    const rowH = B.h / (0.62 * (n - 1) + 1);
    return photos.map((p, i) =>
      place(
        {
          photo: p,
          style: styleFor(p, i),
          cx: B.x + B.w * (i % 2 ? 0.66 : 0.34),
          cy: B.y + rowH / 2 + i * rowH * 0.62,
          bw: B.w * 0.64,
          bh: rowH * 0.98,
          rot: (i % 2 ? 5 : -5) + (i - mid) * 0.6,
          z: 2 + i,
          deco: i === Math.round(mid) ? "tape" : null,
          capSide: i % 2 ? "left" : "right",
        },
        B,
      ),
    );
  }
  // overlap ~22 %: total width = w·(1 + 0.78·(n − 1))
  const step = n >= 5 ? 0.66 : n === 4 ? 0.7 : 0.76;
  const bw = (B.w * 0.97) / (1 + step * (n - 1));
  const bh = B.h * (n >= 5 ? 0.76 : 0.8);
  const slots = photos.map((p, i) => {
    const d = i - mid;
    return place(
      {
        photo: p,
        style: styleFor(p, i),
        cx: B.x + B.w / 2 + d * bw * step,
        cy: B.y + B.h * (0.47 + 0.04 * d * d),
        bw,
        bh,
        rot: d * 6.5,
        z: 10 - Math.round(Math.abs(d) * 2),
        deco: Math.abs(d) < 0.6 ? "tape" : null,
        capSide: d < 0 ? "left" : "right",
      },
      B,
    );
  });
  centre(slots, B, "xy");
  return slots;
}

export interface StackLayout {
  top: Slot;
  /** Blank prints under the top one (paper backs; no photo). */
  under: Array<{ dx: number; dy: number; rot: number }>;
  smalls: Slot[];
}

/** «Bunken»: a pile with one big print on top (it later turns over to the next photo) and up to two loose ones. */
export function layoutStack(top: FramePhoto, aspect: number, smalls: FramePhoto[], m: Metrics): StackLayout {
  const B = m.box;
  const n = smalls.length;
  const a = Math.max(0.68, Math.min(1.6, aspect));
  let topSlot: Slot;
  const out: Slot[] = [];
  if (m.mode === "tall" || (m.mode === "square" && a < 1)) {
    const h = n ? B.h * 0.58 : B.h * 0.9;
    topSlot = place({ photo: top, style: "print", cx: B.x + B.w / 2, cy: B.y + h / 2 + B.h * 0.015, bw: B.w * 0.9, bh: h * 0.94, rot: -1.5, aspect: a, z: 5, capSide: "right" }, B);
    const ty = topSlot.cy + rotatedSize(topSlot.g.w, topSlot.g.h, topSlot.rot).h / 2 + B.h * 0.035;
    const rest = { x: B.x, y: ty, w: B.w, h: B.y + B.h - ty };
    smalls.forEach((p, i) => {
      out.push(place({ photo: p, style: p.people.length ? "polaroid" : "print", cx: rest.x + (rest.w * (i + 0.5)) / n, cy: rest.y + rest.h / 2, bw: (rest.w / n) * 0.88, bh: rest.h * 0.95, rot: i ? 4 : -5, deco: i ? null : "tape", z: 3 }, B));
    });
  } else {
    const frac = n ? 0.58 : 0.84;
    const g0 = geom(a, "print", B.w * frac, B.h * 0.9, a);
    const r0 = rotatedSize(g0.w * 1.06, g0.h * 1.06, -1.5);
    topSlot = place({ photo: top, style: "print", cx: n ? B.x + r0.w / 2 + B.w * 0.01 : B.x + B.w / 2, cy: B.y + B.h / 2, bw: B.w * frac, bh: B.h * 0.9, rot: -1.5, aspect: a, z: 5, capSide: "right" }, B);
    if (n) {
      const x0 = topSlot.cx + r0.w / 2 + Math.max(16, B.w * 0.03);
      const col = { x: x0, y: B.y, w: B.x + B.w - x0, h: B.h };
      smalls.forEach((p, i) => {
        out.push(
          place(
            { photo: p, style: p.people.length ? "polaroid" : "print", cx: col.x + col.w / 2, cy: n === 1 ? col.y + col.h / 2 : col.y + col.h * (i ? 0.74 : 0.27), bw: col.w * 0.94, bh: (col.h / n) * 0.92, rot: i ? -4 : 5, deco: i ? null : "tape", z: 3 },
            col,
          ),
        );
      });
    }
  }
  const all = [topSlot, ...out];
  if (m.mode !== "tall") centre(all, B, "x");
  else centre(all, B, "y");
  const w = topSlot.g.w;
  const h = topSlot.g.h;
  return { top: topSlot, under: [{ dx: w * 0.035, dy: h * 0.04, rot: 5.5 }, { dx: -w * 0.03, dy: -h * 0.028, rot: -4 }], smalls: out };
}

export interface EnvelopeLayout {
  env: { cx: number; cy: number; w: number; h: number; rot: number };
  slots: Slot[];
}

/** «Nye bilete»: the kraft envelope they came in and the new polaroids spread out beside (or above) it. */
export function layoutEnvelope(photos: FramePhoto[], m: Metrics): EnvelopeLayout {
  const B = m.box;
  const n = photos.length;
  const EA = 1.45;
  let env: EnvelopeLayout["env"];
  let area: Rect;
  if (m.mode === "wide") {
    const w = Math.min(B.w * 0.36, B.h * 0.6 * EA);
    env = { cx: B.x + w / 2 + B.w * 0.01, cy: B.y + B.h * 0.6, w, h: w / EA, rot: -5 };
    const x0 = B.x + w + B.w * 0.05;
    area = { x: x0, y: B.y, w: B.x + B.w - x0, h: B.h };
  } else {
    const w = Math.min(B.w * (m.mode === "tall" ? 0.7 : 0.56), B.h * (m.mode === "tall" ? 0.3 : 0.34) * EA);
    const h = w / EA;
    env = { cx: B.x + B.w * 0.5, cy: B.y + B.h - h / 2 - B.h * 0.02, w, h, rot: -4 };
    area = { x: B.x, y: B.y, w: B.w, h: B.h - h - B.h * 0.05 };
  }
  // rows: up to 3 per row on wide areas, 2 otherwise
  const perRow = area.w / area.h > 1.45 && n > 2 ? 3 : n <= 1 ? 1 : 2;
  const rows: FramePhoto[][] = [];
  for (let i = 0; i < n; i += perRow) rows.push(photos.slice(i, i + perRow));
  const rh = area.h / rows.length;
  const slots: Slot[] = [];
  let k = 0;
  rows.forEach((row, r) => {
    const cw = area.w / perRow;
    // a shorter last row is centred under the one above
    const off = ((perRow - row.length) * cw) / 2;
    row.forEach((p, c) => {
      const rot = [-6, 5, 8, 4, -5][k % 5]!;
      slots.push(place({ photo: p, style: "polaroid", cx: area.x + off + cw * (c + 0.5), cy: area.y + rh * (r + 0.5), bw: cw * 0.9, bh: rh * 0.92, rot, z: 4 + k }, B));
      k++;
    });
  });
  return { env, slots };
}

// ------------------------------------------------------------------ album (Ein dag som i dag)

/** One album page: a title page or a year group, up to two photos. */
export interface PageSpec {
  title: boolean;
  /** Years ago (label «For N år sidan · YYYY»). */
  years: number;
  year: number;
  photos: FramePhoto[];
}

export interface AlbumLayout {
  /** Album outer rect (centre, size); pages are pw × ph. */
  cx: number;
  cy: number;
  w: number;
  h: number;
  pw: number;
  ph: number;
  spread: boolean;
}

/** Page aspect (w/h) of the album. */
export const PAGE_ASPECT = 0.76;

export function albumSpread(m: Metrics): boolean {
  return m.box.w / m.box.h >= 1.25;
}

export function layoutAlbum(m: Metrics): AlbumLayout {
  const B = m.box;
  const spread = albumSpread(m);
  const w = spread ? Math.min(B.w * 0.95, B.h * 0.95 * PAGE_ASPECT * 2) : Math.min(B.w * 0.92, B.h * 0.95 * PAGE_ASPECT);
  const h = spread ? w / (2 * PAGE_ASPECT) : w / PAGE_ASPECT;
  return { cx: B.x + B.w / 2, cy: B.y + B.h / 2, w, h, pw: spread ? w / 2 : w, ph: h, spread };
}

export interface PagePhoto {
  photo: FramePhoto;
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
}

export interface PageLayout {
  photos: PagePhoto[];
  /** Font sizes and baselines for the page's handwriting. */
  title?: { y: number; fs: number; subY: number; subFs: number };
  label: { y: number; fs: number };
}

/** Photos on a page: equal widths, heights by aspect, shrunk together to fit, staggered left/right. */
export function layoutPage(spec: PageSpec, pw: number, ph: number): PageLayout {
  const out: PagePhoto[] = [];
  let top: number;
  let title: PageLayout["title"];
  let label: PageLayout["label"];
  const fsL = Math.max(22, pw * 0.085);
  if (spec.title) {
    const fs = Math.max(30, pw * 0.11);
    title = { y: ph * 0.06, fs, subY: ph * 0.06 + fs * 1.12, subFs: Math.max(21, pw * 0.066) };
    top = title.subY + title.subFs * 1.5;
    label = { y: 0, fs: fsL };
  } else {
    label = { y: ph * 0.05, fs: fsL };
    top = label.y + fsL * 1.55;
  }
  const bottom = spec.title ? ph - Math.max(fsL * 1.9, ph * 0.12) : ph * 0.95;
  if (spec.title) label.y = bottom + (ph - bottom - fsL) * 0.4;
  const n = spec.photos.length;
  const gap = ph * 0.045;
  let wt = pw * (n > 1 ? 0.7 : 0.84);
  const sum = (w: number) => spec.photos.reduce((a, p) => a + w / Math.max(0.6, Math.min(1.8, aspectOf(p))), 0) + gap * (n - 1);
  const k = Math.min(1, (bottom - top) / Math.max(1, sum(wt)));
  wt *= k;
  let y = top + (bottom - top - sum(wt)) / 2;
  spec.photos.forEach((p, i) => {
    const a = Math.max(0.6, Math.min(1.8, aspectOf(p)));
    const h = wt / a;
    const x = pw / 2 + (n > 1 ? (i % 2 ? 1 : -1) * pw * 0.06 : 0);
    out.push({ photo: p, x: x - wt / 2, y, w: wt, h, rot: (i % 2 ? 2 : -2.2) * (spec.title ? 0.6 : 1) });
    y += h + gap;
  });
  return { photos: out, title, label };
}

/** Group photos by years ago (newest first) into pages of at most two photos. */
export function albumPages(photos: FramePhoto[], now: Date): PageSpec[] {
  const groups = new Map<number, FramePhoto[]>();
  const sorted = photos.slice().sort((a, b) => (b.takenAt ?? "").localeCompare(a.takenAt ?? ""));
  for (const p of sorted) {
    const y = yearsAgo(p, now);
    if (!groups.has(y)) groups.set(y, []);
    groups.get(y)!.push(p);
  }
  const pages: PageSpec[] = [];
  for (const [years, ps] of groups) {
    for (let i = 0; i < ps.length; i += 2) {
      const chunk = ps.slice(i, i + 2);
      pages.push({ title: false, years, year: Number((chunk[0]!.takenAt ?? "").slice(0, 4)) || now.getFullYear() - years, photos: chunk });
    }
  }
  if (pages[0]) pages[0].title = true;
  return pages;
}

export function yearsAgo(p: FramePhoto, now: Date): number {
  if (!p.takenAt) return 0;
  const [y, mo, d] = p.takenAt.slice(0, 10).split("-").map(Number) as [number, number, number];
  let n = now.getFullYear() - y;
  if (mo > now.getMonth() + 1 || (mo === now.getMonth() + 1 && d > now.getDate())) n--;
  return Math.max(0, n);
}

/** Font size for a single handwritten line of `len` characters in a `w` wide strip (Caveat ≈ 0.42 em/glyph). */
export function fitHand(len: number, w: number, max: number): number {
  return Math.min(max, (w * 0.92) / (Math.max(4, len) * 0.43));
}
