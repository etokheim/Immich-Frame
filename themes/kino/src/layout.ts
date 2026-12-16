/**
 * Kino layout: pure geometry (CSS px) for every scene kind, ported from sketch B and tightened for the
 * decision 0006 viewports. No DOM access, so it is unit-tested.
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
  /** 1 % of the short side. */
  u: number;
  /** Gutter between tiles. */
  g: number;
  /** Outer margin. */
  m: number;
  /** Tile corner radius. */
  r: number;
  port: boolean;
  /** Height of the caption band under multi-photo scenes (0 with captions off). */
  cap: number;
}

export interface PhotoShape {
  width: number;
  height: number;
  /** People in the photo: a hero then crops less, so faces near the edges survive. */
  people?: readonly unknown[];
}

export interface SceneLayout {
  tiles: Rect[];
  /** Text column (title scenes) or null. */
  text: Rect | null;
  /** Caption anchor: left edge, baseline area under the group (or over the hero). */
  caption: Rect | null;
  /** Caption sits over the photo (hero) rather than in the dark band. */
  captionOver: boolean;
  radius: number;
  /** Tiles overlap on purpose (prints layered on a table). */
  overlap: boolean;
  /** One full-bleed tile. */
  fullBleed: boolean;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const sum = (a: number[]) => a.reduce((s, v) => s + v, 0);
export const aspect = (p: PhotoShape) => p.width / Math.max(1, p.height);

export function metrics(W: number, H: number, captions = true): Metrics {
  const mn = Math.min(W, H);
  const u = mn / 100;
  return {
    W,
    H,
    u,
    g: Math.max(5, Math.round(mn * 0.012)),
    m: Math.max(14, Math.round(mn * 0.045)),
    r: clamp(Math.round(mn * 0.012), 4, 12),
    port: W / H < 0.95,
    cap: captions ? Math.round(clamp(u * 8.6, 60, 96)) : 0,
  };
}

/** Justified row/column of photos at near-natural aspect, centred in `box`, scaled up by at most `maxS`. */
export function justify(box: Rect, ps: PhotoShape[], g: number, mode: "row" | "col" | "auto", maxS: number): Rect[] {
  const A = ps.map((p) => clamp(aspect(p), 0.62, 1.9));
  const n = A.length;
  const rowH = Math.min(box.h, (box.w - g * (n - 1)) / sum(A));
  const colW = Math.min(box.w, (box.h - g * (n - 1)) / sum(A.map((a) => 1 / a)));
  const useRow = mode === "row" || (mode !== "col" && rowH * rowH * sum(A) >= colW * colW * sum(A.map((a) => 1 / a)));
  const R: Rect[] = [];
  if (useRow) {
    let h = rowH;
    let ws = A.map((a) => a * h);
    const sy = Math.min(maxS, box.h / h);
    const sx = Math.min(maxS, (box.w - g * (n - 1)) / sum(ws));
    h *= sy;
    ws = ws.map((w) => w * sx);
    let x = box.x + (box.w - sum(ws) - g * (n - 1)) / 2;
    const y = box.y + (box.h - h) / 2;
    for (const w of ws) {
      R.push({ x, y, w, h });
      x += w + g;
    }
  } else {
    let w = colW;
    let hs = A.map((a) => w / a);
    const sx = Math.min(maxS, box.w / w);
    const sy = Math.min(maxS, (box.h - g * (n - 1)) / sum(hs));
    w *= sx;
    hs = hs.map((h) => h * sy);
    let y = box.y + (box.h - sum(hs) - g * (n - 1)) / 2;
    const x = box.x + (box.w - w) / 2;
    for (const h of hs) {
      R.push({ x, y, w, h });
      y += h + g;
    }
  }
  return R;
}

/** One large tile whose size follows its aspect, plus a stack (landscape) or a row (portrait). */
export function mosaic(box: Rect, ps: PhotoShape[], g: number, port: boolean): Rect[] {
  const n = ps.length;
  const big = ps[0]!;
  const R: Rect[] = [];
  if (!port) {
    const bw = Math.round(clamp(box.h * aspect(big) * 0.95, box.w * 0.46, box.w * 0.64));
    R.push({ x: box.x, y: box.y, w: bw, h: box.h });
    const rx = box.x + bw + g;
    const rw = box.w - bw - g;
    if (n === 2) R.push({ x: rx, y: box.y, w: rw, h: box.h });
    if (n === 3) {
      const h1 = Math.round((box.h - g) / 2);
      R.push({ x: rx, y: box.y, w: rw, h: h1 }, { x: rx, y: box.y + h1 + g, w: rw, h: box.h - h1 - g });
    }
    if (n >= 4) {
      const h1 = Math.round((box.h - g) * 0.56);
      const w2 = Math.round((rw - g) / 2);
      const y2 = box.y + h1 + g;
      R.push({ x: rx, y: box.y, w: rw, h: h1 }, { x: rx, y: y2, w: w2, h: box.h - h1 - g }, { x: rx + w2 + g, y: y2, w: rw - w2 - g, h: box.h - h1 - g });
    }
  } else {
    const bh = Math.round(clamp(box.w / aspect(big), box.h * 0.46, box.h * 0.6));
    R.push({ x: box.x, y: box.y, w: box.w, h: bh });
    const k = n - 1;
    const ry = box.y + bh + g;
    const rh = box.h - bh - g;
    const w = (box.w - g * (k - 1)) / k;
    for (let i = 0; i < k; i++) R.push({ x: box.x + i * (w + g), y: ry, w, h: rh });
  }
  return R.slice(0, n);
}

/** Text column left (landscape) or band on top (portrait), photos in the rest. */
export function textSplit(mm: Metrics): { text: Rect; photos: Rect } {
  const { W, H, m } = mm;
  if (!mm.port) {
    const tw = Math.round(clamp(W * 0.36, 220, 540));
    const tx = Math.round(m * 1.4);
    return { text: { x: tx, y: m, w: tw - tx, h: H - 2 * m }, photos: { x: tw + Math.round(m * 0.6), y: m, w: W - tw - Math.round(m * 1.6), h: H - 2 * m } };
  }
  const th = Math.round(H * 0.3);
  return {
    text: { x: Math.round(m * 1.2), y: m, w: W - Math.round(m * 2.4), h: th - Math.round(m * 0.5) },
    photos: { x: m, y: th + Math.round(m * 0.4), w: W - 2 * m, h: H - th - Math.round(m * 1.4) },
  };
}

/** Hero: cover the frame unless that would crop more than ~16 % along an axis; then the photo floats in the dark. */
export function hero(mm: Metrics, p: PhotoShape): { rect: Rect; full: boolean } {
  const { W, H } = mm;
  const a = aspect(p);
  const contain = Math.min(W / a, H);
  const cover = Math.max(W / a, H);
  const h = Math.min(cover, contain * (p.people?.length ? 1.08 : 1.19));
  const w = h * a;
  const x = (W - w) / 2;
  const y = (H - h) / 2;
  const rect = { x: Math.max(0, x), y: Math.max(0, y), w: Math.min(W, w), h: Math.min(H, h) };
  const full = rect.w >= W - 0.5 && rect.h >= H - 0.5;
  if (!full) {
    // floating: leave room for the caption and a margin
    const box = { x: mm.m, y: mm.m, w: W - 2 * mm.m, h: H - 2 * mm.m - mm.cap };
    const [r] = justify(box, [p], 0, "row", 1.6);
    return { rect: r!, full: false };
  }
  return { rect, full };
}

export function layoutScene(kind: string, ps: PhotoShape[], mm: Metrics): SceneLayout {
  const { W, H, m, g, cap } = mm;
  const band: Rect = { x: m, y: m, w: W - 2 * m, h: H - 2 * m - cap };
  const out: SceneLayout = { tiles: [], text: null, caption: null, captionOver: false, radius: mm.r, overlap: false, fullBleed: false };
  const capUnder = (rs: Rect[]) => {
    if (!cap || !rs.length) return null;
    const left = Math.min(...rs.map((r) => r.x));
    const right = Math.max(...rs.map((r) => r.x + r.w));
    const bottom = Math.max(...rs.map((r) => r.y + r.h));
    return { x: left, y: bottom + Math.round(cap * 0.2), w: Math.max(200, right - left), h: Math.round(cap * 0.8) };
  };
  switch (kind) {
    case "heilskjerm": {
      const h = hero(mm, ps[0]!);
      out.tiles = [h.rect];
      out.fullBleed = h.full;
      out.radius = h.full ? 0 : mm.r;
      if (cap) {
        if (h.full) {
          out.caption = { x: Math.round(m * 1.3), y: H - m - cap, w: Math.min(W - 2 * m, Math.max(320, W * 0.6)), h: cap };
          out.captionOver = true;
        } else out.caption = capUnder(out.tiles);
      }
      break;
    }
    case "kinosplitt":
      out.tiles = justify(band, ps, g * 2, mm.port ? "col" : "row", mm.port ? 1.6 : 1.25);
      out.caption = capUnder(out.tiles);
      break;
    case "triptyk":
      out.tiles = justify(band, ps, g * 2, mm.port ? "col" : W / H > 1.2 ? "row" : "auto", 1.3);
      out.caption = capUnder(out.tiles);
      break;
    case "mosaikk":
      out.tiles = mosaic(band, ps, g, mm.port);
      out.caption = capUnder(out.tiles);
      break;
    case "nye-bilete": {
      const s = textSplit(mm);
      out.text = s.text;
      const b = s.photos;
      if (ps.length === 1) out.tiles = justify(b, ps, g, "auto", 1.3);
      else {
        const bh = Math.round((b.h - g) * 0.64);
        out.tiles.push({ x: b.x, y: b.y, w: b.w, h: bh });
        const k = ps.length - 1;
        const w = (b.w - g * (k - 1)) / k;
        for (let i = 0; i < k; i++) out.tiles.push({ x: b.x + i * (w + g), y: b.y + bh + g, w, h: b.h - bh - g });
      }
      break;
    }
    case "ein-dag-som-i-dag": {
      const s = textSplit(mm);
      out.text = s.text;
      // a calm justified group: an overlapping inset left one small print stranded in the dark
      out.tiles = justify(s.photos, ps, g * 2, "auto", 1.25);
      break;
    }
    case "kapittel": {
      const s = textSplit(mm);
      out.text = s.text;
      out.tiles = ps.length >= 3 ? mosaic(s.photos, ps, g, mm.port) : justify(s.photos, ps, g * 2, "auto", 1.3);
      break;
    }
    default:
      out.tiles = justify(band, ps, g * 2, "auto", 1.3);
      out.caption = capUnder(out.tiles);
  }
  out.tiles = out.tiles.map((r) => ({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) }));
  if (out.caption) {
    out.caption.x = Math.round(Math.max(m * 0.6, out.caption.x));
    out.caption.w = Math.round(Math.min(W - out.caption.x - m * 0.6, out.caption.w));
  }
  return out;
}

/** Where the engine's status cluster (unread badge, «Pausa» pill) sits in a scene, as chrome vars. */
export interface BadgeSpot {
  top: number;
  right: number;
  height: number;
  /** "gutter": dark wall above the photos; "margin": dark wall beside them; "over": on a photo, inset. */
  where: "gutter" | "margin" | "over";
}

/**
 * Kino has no clock to anchor the badge to, so it takes the top-right corner of each scene, but only where
 * that corner is dark wall. A pill squeezed into the thin gutter touched the top-right photo's edge (and sat
 * on the edge of full-bleed photos), which read as a fault. When no clear corner is tall or wide enough it
 * sits wholly inside the top-right photo instead (a deliberate chip), never across a photo edge.
 * `tiles` are the photo rects, `text` the glyph boxes of the scene's words; `bw` the cluster's width.
 */
export function badgeSpot(tiles: Rect[], text: Rect[], fullBleed: boolean, mm: Metrics, bw = 92): BadgeSpot {
  const { W, H, m } = mm;
  const H0 = 36;
  const obstacles = [...tiles, ...text];
  const edge = Math.max(10, Math.round(m * 0.6));
  if (!fullBleed) {
    // 1) the strip above the photos and words in the badge's columns (a pill ≥ 25 px tall, ≥ 2 px clear)
    const x0 = W - edge - bw;
    const above = obstacles.filter((r) => r.x < W - edge + 4 && r.x + r.w > x0 - 4);
    const free = above.length ? Math.min(...above.map((r) => r.y)) : H;
    if (free >= 30) {
      const height = Math.min(H0, free - 5);
      const top = Math.max(2, Math.min(Math.round((free - height) / 2), edge));
      return { top, right: edge, height, where: "gutter" };
    }
    // 2) dark wall beside the photos at the top of the frame
    const beside = obstacles.filter((r) => r.y < m + H0 + 6);
    const right = beside.length ? Math.max(...beside.map((r) => r.x + r.w)) : 0;
    if (W - right >= bw + 2 * 8) return { top: m, right: Math.max(8, Math.round((W - right - bw) / 2)), height: H0, where: "margin" };
  }
  // 3) on the top-right photo that can hold it, wholly inside it
  const inset = Math.max(12, Math.round(m * 0.5));
  const dist = (r: Rect) => W - (r.x + r.w) + r.y;
  const roomy = tiles.filter((r) => r.w >= bw + 2 * inset && r.h >= H0 + 2 * inset);
  const tr = roomy.length ? roomy.reduce((a, r) => (dist(r) < dist(a) ? r : a)) : { x: 0, y: 0, w: W, h: H };
  return { top: Math.round(tr.y + inset), right: Math.round(W - (tr.x + tr.w) + inset), height: H0, where: "over" };
}
