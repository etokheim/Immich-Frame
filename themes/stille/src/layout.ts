/**
 * Stille layout: pure functions from one photo + viewport to the photo rect, the words and the clock.
 * The photo is shown whole (contained, never cropped) with generous margins. The clock never moves within a
 * viewport: it sits in the bottom-right corner (or, on narrow frames, the top-right corner) and the photo
 * keeps clear of it. Words sit under the photo, left-aligned to it; an upright or square photo on a wide frame
 * gets a column beside it instead, its words resting on the clock.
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
  /** Scale unit relative to a 1280×720 design. */
  u: number;
  /** Outer margin. */
  m: number;
  /** Font sizes (CSS px). */
  fs: { meta: number; title: number; kicker: number; display: number; time: number; day: number };
  /** Clock block (estimate, CSS px) and its fixed place for this viewport (right-aligned at x + w). */
  clock: Rect & { corner: "bottom" | "top" };
}

/** What the scene has to say: nothing, a caption (with or without a title), or chapter words. */
export interface Words {
  kind: "none" | "caption" | "words";
  /** Characters of the serif line (caption title or chapter title), for wrapping estimates. */
  titleLen: number;
  /** Characters of the kicker/meta lines. */
  lineLen: number;
  hasKicker?: boolean;
  hasTitle?: boolean;
}

export interface StLayout {
  photo: Rect;
  /** Words block (left/top corner and width; height is the estimate used for the layout). */
  text: Rect | null;
  side: boolean;
  /** Title lines the layout planned for (CSS clamps to this). */
  titleLines: number;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** Usable width from which the clock moves from the top corner to the bottom corner. */
const WIDE_FOOT = 600;
/** Room left of the clock for the engine's unread badge and «Pausa» pill (both can show at once). */
export const BADGE_ROOM = 240;

export function metrics(W: number, H: number): Metrics {
  const u = clamp(Math.min(W / 1280, H / 720), 0.5, 1.3);
  const m = Math.round(Math.max(20, Math.min(W, H) * 0.055));
  const fs = {
    meta: Math.max(18, Math.round(20 * u)),
    title: Math.max(25, Math.round(32 * u)),
    kicker: Math.max(15, Math.round(15.5 * u)),
    display: Math.max(32, Math.round(54 * u)),
    time: Math.max(26, Math.round(36 * u)),
    day: Math.max(16, Math.round(17 * u)),
  };
  const cw = Math.round(Math.max(fs.time * 2.7, fs.day * 9.5));
  const ch = Math.round(fs.time * 1.05 + fs.day * 1.45 + 2);
  const bottom = W - 2 * m >= WIDE_FOOT;
  const clock = bottom
    ? { x: W - m - cw, y: Math.round(H - m * 0.75 - ch), w: cw, h: ch, corner: "bottom" as const }
    : { x: W - m - cw, y: Math.round(m * 0.55), w: cw, h: ch, corner: "top" as const };
  return { W, H, u, m, fs, clock };
}

/** Lines a serif line of `len` characters needs at `fs` px in `w` px (Cormorant italic ≈ 0.45 em/char). */
export function lines(len: number, fs: number, w: number, max = 2): number {
  if (len <= 0 || w <= 0) return len > 0 ? max : 0;
  return clamp(Math.ceil((len * fs * 0.45) / w), 1, max);
}

/** Height of the words block for a given width. */
export function wordsHeight(words: Words, M: Metrics, w: number): { h: number; titleLines: number } {
  const f = M.fs;
  if (words.kind === "none") return { h: 0, titleLines: 0 };
  const meta = words.lineLen > 0 ? f.meta * 1.4 : 0;
  if (words.kind === "caption") {
    const tl = words.hasTitle ? lines(words.titleLen, f.title, w) : 0;
    return { h: Math.round(tl * f.title * 1.12 + (tl && meta ? 4 : 0) + meta), titleLines: tl };
  }
  const tl = words.hasTitle === false ? 0 : lines(words.titleLen, f.display, w, 3);
  const kicker = words.hasKicker ? f.kicker * 1.3 + 10 : 0;
  // the sub line may wrap once in a narrow column
  const subLines = words.lineLen * f.meta * 0.52 > w ? 2 : 1;
  return { h: Math.round(kicker + tl * f.display * 1.04 + (meta ? 10 + meta * subLines : 0)), titleLines: tl };
}

export function layout(aspect: number, M: Metrics, words: Words): StLayout {
  const { W, H, m, clock } = M;
  const a = clamp(aspect || 1.5, 0.25, 6);
  const gap = Math.round(m * 0.5);

  // an upright or square photo on a wide frame: words in a column beside it, resting on the clock
  if (W / H >= 1.15 && a < 1.1 && clock.corner === "bottom") {
    const cw = Math.round(clamp(W * 0.27, 260, 420));
    const maxW = W - 2 * m - gap * 2 - cw;
    let h = H - 2 * m;
    let w = h * a;
    if (w > maxW) {
      w = maxW;
      h = w / a;
    }
    const groupW = w + gap * 2 + cw;
    const x = Math.round((W - groupW) / 2);
    const y = Math.round((H - h) / 2);
    const photo = { x, y, w: Math.round(w), h: Math.round(h) };
    const tx = photo.x + photo.w + gap * 2;
    const tw = Math.min(cw, W - m - tx);
    const { h: th, titleLines } = wordsHeight(words, M, tw);
    // the column's words end just above the clock when they share its corner, else at the photo's lower edge
    const bottom = tx + tw > clock.x - BADGE_ROOM ? Math.min(photo.y + photo.h, clock.y - gap) : photo.y + photo.h;
    const text = words.kind === "none" ? null : { x: tx, y: Math.round(bottom - th), w: tw, h: th };
    return { photo, text, side: true, titleLines };
  }

  const top = clock.corner === "top" ? Math.round(clock.y + clock.h + m * 0.45) : m;
  // the words' width: under the photo, left-aligned to it, never into the clock's corner
  const textWidth = (photoX: number) => (clock.corner === "bottom" ? clock.x - BADGE_ROOM - photoX : W - m - photoX);
  // first guess: a full-width photo
  let wh = wordsHeight(words, M, textWidth(m));
  const bottomReserve = clock.corner === "bottom" ? clock.h + Math.round(m * 0.25) : 0;
  const place = (footH: number) => {
    const avail = H - top - m - Math.max(footH ? footH + gap : 0, bottomReserve);
    let w = W - 2 * m;
    let h = w / a;
    if (h > avail) {
      h = avail;
      w = h * a;
    }
    const groupH = h + (footH ? gap + footH : 0);
    const free = H - top - m - Math.max(groupH, h + bottomReserve);
    const y = Math.round(top + Math.max(0, free * 0.45));
    return { x: Math.round((W - w) / 2), y, w: Math.round(w), h: Math.round(h) };
  };
  let photo = place(wh.h);
  // narrower photo: the words wrap differently; settle once
  const tw0 = textWidth(photo.x);
  const wh2 = wordsHeight(words, M, Math.max(160, tw0));
  if (wh2.h !== wh.h) {
    wh = wh2;
    photo = place(wh.h);
  }
  const tx = clock.corner === "bottom" ? Math.min(photo.x, Math.max(m, clock.x - BADGE_ROOM - 360)) : photo.x;
  const tw = Math.max(160, textWidth(tx));
  const text = words.kind === "none" ? null : { x: tx, y: photo.y + photo.h + gap, w: tw, h: wh.h };
  return { photo, text, side: false, titleLines: wh.titleLines };
}
