import type { Chapter, FramePhoto } from "@frame/shared";
import type { ScenePlan } from "@frame/theme-api";

/** kort: opening card (one print + greeting) · vegg: prints in rows · ein: one print with a label. */
export type SceneKind = "kort" | "vegg" | "ein";
export const SCENE_KINDS: SceneKind[] = ["kort", "vegg", "ein"];

export interface Placard {
  kicker: string;
  title: string;
}

export interface PlanData {
  /** Masthead text (null for generic mixes and for the card, which carries its own title). */
  placard: Placard | null;
  /** kort: the greeting; `year` is the coming year in glitter numerals (New Year chapters only). */
  card?: { kicker: string; title: string; line: string; year: number | null };
  /** Rotation per print, degrees. */
  rots: number[];
}

const DWELL: Record<SceneKind, number> = { kort: 1.35, vegg: 1.1, ein: 0.9 };

export interface PlanEnv {
  random: () => number;
  t: (key: string, p?: Record<string, string | number>) => string;
  now: () => Date;
  formatTakenDate: (iso: string, opts?: { withYear?: boolean }) => string;
  /** Most prints in one scene (4, or 5 on the largest frames). */
  maxPerWall?: number;
}

export const isPortrait = (p: FramePhoto) => p.width / p.height < 0.95;

/** New photos from the night and «ein dag som i dag» carry the occasion too, but keep their own titles. */
export const isNewYear = (c: Chapter) => c.info.kind === "occasion" && c.info.occasion === "new_year";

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

/** The year being celebrated: the coming one, or in January the new one. */
export function newYear(now: Date): number {
  return now.getMonth() === 0 ? now.getFullYear() : now.getFullYear() + 1;
}

/** The hour after midnight on 1 January: the big show. */
export const isShowTime = (now: Date) => now.getMonth() === 0 && now.getDate() === 1 && now.getHours() === 0;

/** Under the greeting on the opening card; "" outside 30 December – 1 January. */
export function newYearLine(now: Date): string {
  const md = `${now.getMonth() + 1}-${now.getDate()}`;
  return md === "12-30" ? "I morgon er det nyttårsaftan" : md === "12-31" ? "I dag er det nyttårsaftan" : md === "1-1" ? "Første nyttårsdag" : "";
}

/** The countdown under the clock: days in December, hours and minutes on New Year's Eve; "" otherwise. */
export function countdown(now: Date): string {
  if (now.getMonth() === 0 && now.getDate() <= 3) return "Godt nytt år!";
  if (now.getMonth() !== 11) return "";
  const y = now.getFullYear() + 1;
  const days = 32 - now.getDate();
  if (days > 1) return `${days} dagar til ${y}`;
  const min = (24 - now.getHours()) * 60 - now.getMinutes();
  const h = Math.floor(min / 60);
  if (!h) return `${min} minutt til ${y}`;
  return min % 60 ? `${h} t ${min % 60} min til ${y}` : `${h} ${h === 1 ? "time" : "timar"} til ${y}`;
}

/** Masthead text for a chapter (null for mixes). */
export function placardFor(c: Chapter, env: PlanEnv): Placard | null {
  const info = c.info;
  if (!meaningful(c)) return null;
  if (isNewYear(c)) {
    const span = yearSpan(c.photos);
    return { kicker: span ? `Frå nyttår · ${span}` : "Nyttår", title: info.title ?? env.t("chapter.newYear") };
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
  if (isNewYear(c)) return { kicker: p?.kicker ?? "", title: c.info.title ?? env.t("chapter.newYear"), line: newYearLine(env.now()), year: newYear(env.now()) };
  return { kicker: p?.kicker ?? "", title: p?.title ?? "", line: c.info.kind === "on_this_day" ? "" : (c.info.subtitle && c.info.subtitle !== p?.kicker ? c.info.subtitle : yearSpan(c.photos)), year: null };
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
  // gentle, alternating tilt (never more than ~1.6°)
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
      out.push({ kind: "vegg", photos: wall, dwell: DWELL.vegg, data: { placard, rots: rots(wall.length, rnd) } satisfies PlanData });
      out.push({ kind: "ein", photos: [group[solo]!], dwell: DWELL.ein, data: { placard, rots: [0.6] } satisfies PlanData });
      eins++;
    } else {
      out.push({ kind: "vegg", photos: group, dwell: DWELL.vegg, data: { placard, rots: rots(group.length, rnd) } satisfies PlanData });
    }
  }
  return out;
}
