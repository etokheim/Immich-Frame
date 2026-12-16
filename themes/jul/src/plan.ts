import type { Chapter, FramePhoto } from "@frame/shared";
import type { ScenePlan } from "@frame/theme-api";

/** kort: opening card (one print + greeting) · snor: prints on threads · ein: one print with a label. */
export type SceneKind = "kort" | "snor" | "ein";
export const SCENE_KINDS: SceneKind[] = ["kort", "snor", "ein"];

export interface Placard {
  kicker: string;
  title: string;
}

export interface PlanData {
  /** Masthead text (null for generic mixes and for the card, which carries its own title). */
  placard: Placard | null;
  /** kort: the greeting. */
  card?: { kicker: string; title: string; line: string };
  /** Rotation per print, degrees (pivot at the clip). */
  rots: number[];
}

const DWELL: Record<SceneKind, number> = { kort: 1.35, snor: 1.1, ein: 0.9 };

export interface PlanEnv {
  random: () => number;
  t: (key: string, p?: Record<string, string | number>) => string;
  now: () => Date;
  formatTakenDate: (iso: string, opts?: { withYear?: boolean }) => string;
  /** Most prints in one scene (4, or 5 on the largest frames). */
  maxPerWall?: number;
}

export const isPortrait = (p: FramePhoto) => p.width / p.height < 0.95;

/** Christmas chapters: the occasion, or (as a main theme) nothing else is Christmas. */
export const isChristmas = (c: Chapter) => c.info.occasion === "christmas";

/** A chapter deserves a title (a generic mix does not). */
export function meaningful(c: Chapter): boolean {
  return c.info.kind !== "mix";
}

function years(photos: FramePhoto[]): [number, number] | null {
  const ys = photos.map((p) => Number(p.takenAt?.slice(0, 4))).filter((y) => y > 1800);
  if (!ys.length) return null;
  return [Math.min(...ys), Math.max(...ys)];
}

/** «2015 – 2025» or «2019». */
export function yearSpan(photos: FramePhoto[]): string {
  const y = years(photos);
  if (!y) return "";
  return y[0] === y[1] ? String(y[0]) : `${y[0]} – ${y[1]}`;
}

/** Days left to Christmas Eve, as a Nynorsk line; "" outside 1–26 December. */
export function christmasLine(now: Date): string {
  if (now.getMonth() !== 11) return "";
  const d = now.getDate();
  if (d === 24) return "I dag er det julaftan";
  if (d === 25) return "Første juledag";
  if (d === 26) return "Andre juledag";
  if (d > 26) return "";
  const n = 24 - d;
  return n === 1 ? "I morgon er det julaftan" : `${n} dagar att til julaftan`;
}

/**
 * Advent candles lit today (0–4): one per Advent Sunday that has come (the fourth is the last Sunday on or
 * before 24 December), all four from Christmas Eve to Epiphany (6 January). 0 = show no candles.
 */
export function adventCandles(now: Date): number {
  const y = now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
  const day = (m: number, d: number, yy = y) => new Date(yy, m, d).getTime();
  const today = day(now.getMonth(), now.getDate(), now.getFullYear());
  if (now.getMonth() === 0) return now.getDate() <= 6 ? 4 : 0;
  const eve = new Date(y, 11, 24);
  const fourth = day(11, 24 - eve.getDay());
  let lit = 0;
  for (let k = 3; k >= 0; k--) if (today >= fourth - k * 7 * 86_400_000) lit++;
  return today >= day(11, 24) ? 4 : lit;
}

/** Masthead text for a chapter (null for mixes). */
export function placardFor(c: Chapter, env: PlanEnv): Placard | null {
  const info = c.info;
  if (!meaningful(c)) return null;
  if (isChristmas(c)) {
    const span = yearSpan(c.photos);
    return { kicker: span ? `Frå jula · ${span}` : "Jul", title: info.title ?? env.t("chapter.christmas") };
  }
  if (info.kind === "new") {
    const name = info.uploader?.name;
    return { kicker: name ? env.t("chapter.todayFrom", { name }) : env.t("chapter.today"), title: env.t("chapter.new") };
  }
  if (info.kind === "on_this_day") {
    return { kicker: env.t("onThisDay.kicker", { date: env.formatTakenDate(env.now().toISOString().slice(0, 10), { withYear: false }) }), title: env.t("chapter.onThisDay") };
  }
  if (info.album) return { kicker: info.title && info.title !== info.album.name ? info.title : env.t("chapter.fromAlbum"), title: `«${info.album.name}»` };
  return info.title ? { kicker: info.subtitle ?? "", title: info.title } : null;
}

/** The greeting on the opening card. */
export function cardFor(c: Chapter, env: PlanEnv): PlanData["card"] {
  const p = placardFor(c, env);
  if (isChristmas(c)) return { kicker: p?.kicker ?? "", title: c.info.title ?? env.t("chapter.christmas"), line: christmasLine(env.now()) };
  return { kicker: p?.kicker ?? "", title: p?.title ?? "", line: c.info.kind === "on_this_day" ? "" : (c.info.subtitle && c.info.subtitle !== p?.kicker ? c.info.subtitle : yearSpan(c.photos)) };
}

/** Split n photos into scene sizes of 2..max, never leaving a single print alone. */
export function chunkSizes(n: number, rnd: () => number, max = 4): number[] {
  if (n <= max) return [n];
  const out: number[] = [];
  let left = n;
  while (left > 0) {
    if (left <= max) {
      out.push(left);
      break;
    }
    const pool = [3, max, 2, 3].filter((s) => s >= 2 && s <= max && left - s !== 1);
    const s = pool[Math.floor(rnd() * pool.length)] ?? 3;
    out.push(s);
    left -= s;
  }
  return out;
}

function rots(n: number, rnd: () => number): number[] {
  // gentle, alternating tilt around the clip (never more than ~1.6°)
  return Array.from({ length: n }, (_, i) => (i % 2 ? 1 : -1) * (0.35 + rnd() * 1.2));
}

/** The opener: a photo with people if there is one (landscape first), else the first. */
function opener(photos: FramePhoto[]): number {
  const people = photos.findIndex((p) => p.people.length > 0 && !isPortrait(p));
  if (people >= 0) return people;
  const any = photos.findIndex((p) => p.people.length > 0);
  return any >= 0 ? any : 0;
}

export function planChapter(chapter: Chapter, env: PlanEnv): ScenePlan[] {
  const photos = chapter.photos.filter((p) => p.width > 0 && p.height > 0);
  if (!photos.length) return [];
  const rnd = env.random;
  const max = Math.max(3, Math.min(5, env.maxPerWall ?? 4));
  const placard = placardFor(chapter, env);
  const out: ScenePlan[] = [];
  let rest = photos;
  if (meaningful(chapter)) {
    const i = opener(photos);
    out.push({ kind: "kort", photos: [photos[i]!], dwell: DWELL.kort, data: { placard: null, card: cardFor(chapter, env), rots: [-1.1] } satisfies PlanData });
    rest = photos.filter((_, k) => k !== i);
  }
  if (!rest.length) return out;
  if (rest.length === 1) {
    out.push({ kind: "ein", photos: rest, dwell: DWELL.ein, data: { placard, rots: [0.6] } satisfies PlanData });
    return out;
  }
  let k = 0;
  let eins = 0;
  for (const size of chunkSizes(rest.length, rnd, max)) {
    const group = rest.slice(k, k + size);
    k += size;
    // a panorama beside a tall portrait leaves one of them a sliver: give each its own scene
    const asp = group.map((p) => p.width / p.height);
    if (group.length === 2 && Math.max(...asp) / Math.min(...asp) > 3) {
      for (const p of group) out.push({ kind: "ein", photos: [p], dwell: DWELL.ein, data: { placard, rots: [0.6] } satisfies PlanData });
      continue;
    }
    // now and then a portrait with people gets a scene of its own (at most twice per chapter)
    const solo = group.length >= 3 && eins < 2 && rnd() < 0.4 ? group.findIndex((p) => isPortrait(p) && p.people.length > 0) : -1;
    if (solo >= 0) {
      const wall = group.filter((_, j) => j !== solo);
      out.push({ kind: "snor", photos: wall, dwell: DWELL.snor, data: { placard, rots: rots(wall.length, rnd) } satisfies PlanData });
      out.push({ kind: "ein", photos: [group[solo]!], dwell: DWELL.ein, data: { placard, rots: [0.6] } satisfies PlanData });
      eins++;
    } else {
      out.push({ kind: "snor", photos: group, dwell: DWELL.snor, data: { placard, rots: rots(group.length, rnd) } satisfies PlanData });
    }
  }
  return out;
}
