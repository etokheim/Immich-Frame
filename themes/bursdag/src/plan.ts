import type { Chapter, FramePhoto } from "@frame/shared";
import type { ScenePlan } from "@frame/theme-api";

/** helsing: the greeting (one print + name) · bord: instant prints pinned to the wall · ein: one print with a label. */
export type SceneKind = "helsing" | "bord" | "ein";
export const SCENE_KINDS: SceneKind[] = ["helsing", "bord", "ein"];

export interface Placard {
  kicker: string;
  title: string;
}

export interface Greeting {
  kicker: string;
  /** The name (birthday) or the chapter title. */
  title: string;
  line: string;
  /** Turning age, drawn as a large outlined numeral; null when unknown. */
  age: number | null;
}

export interface PlanData {
  placard: Placard | null;
  greeting?: Greeting;
  /** Rotation per print, degrees. */
  rots: number[];
  /** Pin colour per print (palette index). */
  pins: number[];
}

const DWELL: Record<SceneKind, number> = { helsing: 1.35, bord: 1.1, ein: 0.9 };

export interface PlanEnv {
  random: () => number;
  t: (key: string, p?: Record<string, string | number>) => string;
  now: () => Date;
  formatTakenDate: (iso: string, opts?: { withYear?: boolean }) => string;
  maxPerWall?: number;
}

export const isPortrait = (p: FramePhoto) => p.width / p.height < 0.95;
export const isBirthday = (c: Chapter) => c.info.kind === "birthday" || c.info.occasion === "birthday";
export const meaningful = (c: Chapter) => c.info.kind !== "mix";

/** Turning age from the server's title («Ingrid fyller 7»), or null. */
export function ageOf(c: Chapter): number | null {
  const m = /fyller\s+(\d{1,3})\b/u.exec(c.info.title ?? "");
  return m ? Number(m[1]) : null;
}

export function yearSpan(photos: FramePhoto[]): string {
  const ys = photos.map((p) => Number(p.takenAt?.slice(0, 4))).filter((y) => y > 1800);
  if (!ys.length) return "";
  const a = Math.min(...ys);
  const b = Math.max(...ys);
  return a === b ? String(a) : `${a} – ${b}`;
}

export function placardFor(c: Chapter, env: PlanEnv): Placard | null {
  const info = c.info;
  if (!meaningful(c)) return null;
  if (isBirthday(c)) {
    const name = info.person?.name;
    return { kicker: name ? `Bursdag · ${name}` : "Bursdag", title: info.title ?? (name ? env.t("chapter.birthday", { name }) : "Gratulerer med dagen") };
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

export function greetingFor(c: Chapter, env: PlanEnv): Greeting {
  if (isBirthday(c)) {
    const name = c.info.person?.name ?? c.info.title ?? "";
    const age = ageOf(c);
    return { kicker: "Gratulerer med dagen", title: name, line: age ? `fyller ${age} år` : "har bursdag", age };
  }
  const p = placardFor(c, env);
  const sub = c.info.subtitle && c.info.subtitle !== p?.kicker ? c.info.subtitle : yearSpan(c.photos);
  return { kicker: p?.kicker ?? "", title: p?.title ?? "", line: c.info.kind === "on_this_day" ? "" : sub, age: null };
}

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

function tilts(n: number, rnd: () => number): { rots: number[]; pins: number[] } {
  // a casual hand: alternating tilt up to ~2.2°, a pin colour per print (never the same twice in a row)
  const rots = Array.from({ length: n }, (_, i) => (i % 2 ? 1 : -1) * (0.5 + rnd() * 1.7));
  const pins: number[] = [];
  for (let i = 0; i < n; i++) {
    let c = Math.floor(rnd() * 5);
    if (c === pins[i - 1]) c = (c + 1) % 5;
    pins.push(c);
  }
  return { rots, pins };
}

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
  const one = (p: FramePhoto): ScenePlan => ({ kind: "ein", photos: [p], dwell: DWELL.ein, data: { placard, ...tilts(1, rnd) } satisfies PlanData });
  let rest = photos;
  if (meaningful(chapter)) {
    const i = opener(photos);
    out.push({ kind: "helsing", photos: [photos[i]!], dwell: DWELL.helsing, data: { placard: null, greeting: greetingFor(chapter, env), rots: [-2], pins: [4] } satisfies PlanData });
    rest = photos.filter((_, k) => k !== i);
  }
  if (!rest.length) return out;
  if (rest.length === 1) return [...out, one(rest[0]!)];
  let k = 0;
  for (const size of chunkSizes(rest.length, rnd, max)) {
    const group = rest.slice(k, k + size);
    k += size;
    const asp = group.map((p) => p.width / p.height);
    if (group.length === 2 && Math.max(...asp) / Math.min(...asp) > 3) {
      out.push(...group.map(one));
      continue;
    }
    out.push({ kind: "bord", photos: group, dwell: DWELL.bord, data: { placard, ...tilts(group.length, rnd) } satisfies PlanData });
  }
  return out;
}
