import type { Chapter, FramePhoto } from "@frame/shared";
import type { ScenePlan } from "@frame/theme-api";
import { albumPages, aspectOf, type PageSpec } from "./layout.js";

export type SceneKind = "konvolutt" | "stort" | "par" | "album" | "vifte" | "bunke" | "eitt";
export const SCENE_KINDS: SceneKind[] = ["konvolutt", "stort", "par", "album", "vifte", "bunke", "eitt"];

export interface PlanData {
  /** Handwritten chapter label on a strip of tape in the top band (null: none, e.g. generic mixes). */
  label: string | null;
  /** album: the pages of this scene (2 per spread; a spread turns to the next one during the dwell). */
  pages?: PageSpec[];
  /** album: first scene of the chapter (title page). */
  first?: boolean;
  /** Re-lay of photos from the previous scene (the envelope's polaroids, bigger). */
  echo?: boolean;
}

const DWELL: Record<SceneKind, number> = {
  konvolutt: 1.25,
  stort: 1.1,
  par: 1,
  album: 1.5,
  vifte: 1.1,
  bunke: 1.3,
  eitt: 0.9,
};

export interface PlanEnv {
  random: () => number;
  t: (key: string, p?: Record<string, string | number>) => string;
  now: Date;
  /** Most photos in one scene (3 on small frames, 5 on large ones). */
  maxPrints: number;
  /** Album shows two pages side by side (landscape frames). */
  spread: boolean;
  /** «Stort» can tuck a third small print under the big one (large landscape frames). */
  heroPeek?: boolean;
}

const isPortrait = (p: FramePhoto) => aspectOf(p) < 0.95;

function plan(kind: SceneKind, photos: FramePhoto[], data: PlanData, dwell = DWELL[kind]): ScenePlan {
  return { kind, photos, dwell, data };
}

/** Chapters that deserve a label (a mix of everything is not a story). */
export function meaningful(chapter: Chapter): boolean {
  return chapter.info.kind !== "mix";
}

export function labelFor(chapter: Chapter, t: PlanEnv["t"]): string | null {
  const info = chapter.info;
  if (!meaningful(chapter)) return null;
  if (info.kind === "new") return info.uploader ? t("chapter.newFrom", { name: info.uploader.name }) : t("chapter.new");
  if (info.kind === "on_this_day") return t("chapter.onThisDay");
  if (info.album) return info.album.name;
  return info.title?.trim() || null;
}

/** Split `n` photos into scene sizes of 2..max; never strands a single photo unless n is 1. */
export function chunkSizes(n: number, rnd: () => number, max = 4): number[] {
  if (n <= max) return [n];
  const out: number[] = [];
  let left = n;
  let last = 0;
  while (left > 0) {
    if (left <= max) {
      out.push(left);
      break;
    }
    const pool = [max, 3, 3, 2, max - 1].filter((s) => s >= 2 && s <= max && left - s !== 1);
    const varied = pool.filter((s) => s !== last);
    const opts = varied.length && rnd() < 0.6 ? varied : pool;
    const s = opts[Math.floor(rnd() * opts.length)] ?? 3;
    out.push(s);
    left -= s;
    last = s;
  }
  return out;
}

/** Two photos of the same orientation for the pile's turn-over (front and back of one print), or null. */
export function turnPair(group: FramePhoto[]): [number, number] | null {
  for (let i = 0; i < group.length; i++)
    for (let j = i + 1; j < group.length; j++) {
      const a = aspectOf(group[i]!);
      const b = aspectOf(group[j]!);
      if (isPortrait(group[i]!) === isPortrait(group[j]!) && Math.abs(Math.log(a / b)) < 0.25) return [i, j];
    }
  return null;
}

/** Kjøkkenbordet's planScenes. */
export function planChapter(chapter: Chapter, env: PlanEnv): ScenePlan[] {
  const photos = chapter.photos.filter((p) => p.width > 0 && p.height > 0);
  if (!photos.length) return [];
  const max = Math.max(3, Math.min(5, env.maxPrints));
  const label = labelFor(chapter, env.t);
  const kind = chapter.info.kind;
  const out: ScenePlan[] = [];

  if (kind === "on_this_day") {
    if (photos.length >= 3) {
      const pages = albumPages(photos, env.now);
      // up to three spreads (or three single pages) per scene: the page turns during the dwell
      const per = env.spread ? 6 : 3;
      for (let i = 0; i < pages.length; i += per) {
        const ps = pages.slice(i, i + per);
        const turns = env.spread ? Math.ceil(ps.length / 2) - 1 : ps.length - 1;
        out.push(plan("album", ps.flatMap((p) => p.photos), { label: null, pages: ps, first: i === 0 }, DWELL.album + 0.55 * turns));
      }
      return out;
    }
    return photos.length === 1 ? [plan("eitt", photos, { label })] : [plan("par", photos, { label })];
  }

  if (kind === "new" && photos.length >= 2) {
    // the envelope they came in, then the same photos laid out bigger, then the rest
    const intro = photos.slice(0, Math.min(photos.length, max));
    out.push(plan("konvolutt", intro, { label: null }));
    if (intro.length >= 3) out.push(plan("stort", intro.slice(0, 3), { label, echo: true }));
    else out.push(plan("par", intro, { label, echo: true }));
    const rest = photos.slice(intro.length);
    if (rest.length) out.push(...generic(rest, label, env, max, out[out.length - 1]!.kind as SceneKind));
    return out;
  }

  return generic(photos, label, env, max, null);
}

function generic(photos: FramePhoto[], label: string | null, env: PlanEnv, max: number, prev: SceneKind | null): ScenePlan[] {
  const rnd = env.random;
  if (photos.length === 1) return [plan("eitt", photos, { label })];
  const out: ScenePlan[] = [];
  let i = 0;
  let last = prev;
  for (const size of chunkSizes(photos.length, rnd, max)) {
    let group = photos.slice(i, i + size);
    i += size;
    const opts: SceneKind[] = [];
    if (size === 2) opts.push("par");
    if (size === 3) opts.push("stort", "vifte", "bunke");
    if (size === 4) opts.push(env.heroPeek ? "stort" : "vifte", "vifte", "bunke");
    if (size >= 5) opts.push("vifte");
    const tp = turnPair(group);
    const able = opts.filter((k) => k !== "bunke" || tp);
    const ok = able.filter((k) => k !== last);
    const pool = ok.length ? ok : able;
    const pick = pool[Math.floor(rnd() * pool.length)] ?? opts[0]!;
    if (pick === "bunke" && tp) {
      // front and back of the top print first, the loose prints after
      const [a, b] = tp;
      group = [group[a]!, group[b]!, ...group.filter((_, k) => k !== a && k !== b)];
    }
    out.push(plan(pick, group, { label }));
    last = pick;
  }
  return out;
}
