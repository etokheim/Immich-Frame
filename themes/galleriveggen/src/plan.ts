import type { Chapter, FramePhoto } from "@frame/shared";
import type { ScenePlan } from "@frame/theme-api";
import { aspectOf } from "./geometry.js";

export type SceneKind = "salong" | "par" | "diptyk" | "hovud" | "ein-dag-som-i-dag" | "nye-bilete";
export const SCENE_KINDS: SceneKind[] = ["nye-bilete", "salong", "par", "diptyk", "hovud", "ein-dag-som-i-dag"];

export interface PlanData {
  /** Chapter title for the masthead placard (null for generic mixes: they carry no title at all). */
  placard: { kicker: string; title: string } | null;
  /** One frame finish for the whole chapter (calmer than mixing finishes on one wall). */
  frame?: "none" | "oak" | "black" | "walnut";
  /** Hero/diptych follow-up of photos from the previous scene (re-hang continuity). */
  echo?: boolean;
  /** Hero echo: the theme picks the most interesting of these once they are decoded. */
  heroFrom?: FramePhoto[];
  /** par: which side the lead print hangs on, and whether the small one aligns to the top or bottom line. */
  lead?: "left" | "right";
  align?: "top" | "bottom";
}

const DWELL: Record<SceneKind, number> = {
  salong: 1.15,
  par: 1,
  diptyk: 1,
  hovud: 0.85,
  "ein-dag-som-i-dag": 2.2,
  "nye-bilete": 1.1,
};

const isPortrait = (p: FramePhoto) => aspectOf(p) < 0.95;

function plan(kind: SceneKind, photos: FramePhoto[], data: PlanData): ScenePlan {
  return { kind, photos, dwell: DWELL[kind], data };
}

export interface PlanEnv {
  random: () => number;
  t: (key: string, p?: Record<string, string | number>) => string;
  /** Most prints on one salon wall (4, or 5 on the largest frames). */
  maxPerWall?: number;
}

/**
 * Split `n` photos into hang sizes of 2..max. Mixes sizes (a quiet pair now and then gives the wall room to
 * breathe) and never leaves a single photo alone unless the chapter has only one.
 */
export function chunkSizes(n: number, rnd: () => number, max = 4): number[] {
  if (n <= max) return n === 4 && max === 4 && rnd() < 0.3 ? [2, 2] : [n];
  const out: number[] = [];
  let left = n;
  let last = 0;
  while (left > 0) {
    if (left <= max) {
      out.push(left);
      break;
    }
    // weighted towards 3 and the maximum, with pairs for breathing room; never leave 1 behind,
    // and avoid the same size three times running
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

/** Chapters that deserve a title (a mix of everything is not a story: no card, no masthead text). */
export function meaningful(chapter: Chapter): boolean {
  return chapter.info.kind !== "mix";
}

/** Chapter title for the masthead placard. */
function placardFor(chapter: Chapter, t: PlanEnv["t"]): PlanData["placard"] {
  const info = chapter.info;
  if (!meaningful(chapter)) return null;
  if (info.kind === "new") {
    const name = info.uploader?.name;
    return { kicker: name ? t("chapter.todayFrom", { name }) : t("chapter.new"), title: info.album ? `«${info.album.name}»` : t("chapter.new") };
  }
  if (info.album) return { kicker: info.title && info.title !== info.album.name ? info.title : t("chapter.fromAlbum"), title: `«${info.album.name}»` };
  return info.title ? { kicker: info.subtitle ?? "", title: info.title } : null;
}

/** Galleriveggen's planScenes: several prints most of the time, with pairs and heroes for breathing room. */
export function planChapter(chapter: Chapter, env: PlanEnv): ScenePlan[] {
  const frame = frameFor(chapter);
  return planChapterInner(chapter, env).map((p) => ({ ...p, data: { ...(p.data as PlanData), frame } }));
}

function planChapterInner(chapter: Chapter, env: PlanEnv): ScenePlan[] {
  const photos = chapter.photos.filter((p) => p.width > 0 && p.height > 0);
  if (!photos.length) return [];
  const rnd = env.random;
  const max = Math.max(3, Math.min(5, env.maxPerWall ?? 4));
  const placard = placardFor(chapter, env.t);
  const kind = chapter.info.kind;
  const out: ScenePlan[] = [];

  if (kind === "on_this_day") {
    if (photos.length >= 3) {
      // one wall per ≤ 9 photos
      for (let i = 0; i < photos.length; i += 9) {
        const part = photos.slice(i, i + 9);
        if (part.length >= 3 || i === 0) out.push(plan("ein-dag-som-i-dag", part, { placard: null }));
        else out.push(...hangs(part, placard, rnd, max));
      }
      return out;
    }
    // 1–2 photos: hero / diptych carrying the "on this day" placard
    const p = { kicker: env.t("chapter.onThisDay"), title: env.t("chapter.onThisDay") };
    return photos.length === 1 ? [plan("hovud", photos, { placard: p })] : [plan("diptyk", photos, { placard: p })];
  }

  if (kind === "new") {
    const intro = photos.slice(0, 5);
    out.push(plan("nye-bilete", intro, { placard: null }));
    // re-hang the delivered pile as a proper wall, then continue with the rest (never stranding one print)
    let wall = intro.slice(0, max);
    if (photos.length - wall.length === 1 && wall.length >= 4) wall = wall.slice(0, -1);
    if (wall.length >= 3) out.push(plan("salong", wall, { placard, echo: true }));
    else if (wall.length === 2) out.push(pair(wall, placard, rnd, true));
    const rest = photos.slice(wall.length);
    if (rest.length) out.push(...hangs(rest, placard, rnd, max));
    return out;
  }

  return hangs(photos, placard, rnd, max);
}

/** Frame finish per chapter: archival black for memories, light oak for fresh prints, else by id. */
export function frameFor(chapter: Chapter): "none" | "oak" | "black" | "walnut" {
  if (chapter.info.kind === "on_this_day") return "black";
  if (chapter.info.kind === "new") return "oak";
  let h = 0;
  for (let i = 0; i < chapter.id.length; i++) h = (h * 31 + chapter.id.charCodeAt(i)) >>> 0;
  return (["oak", "walnut", "black"] as const)[h % 3]!;
}

/** Two photos: an asymmetric pair (lead + companion), or an equal diptych when both are portraits. */
function pair(group: FramePhoto[], placard: PlanData["placard"], rnd: () => number, echo = false): ScenePlan {
  if (group.every(isPortrait)) return plan("diptyk", group, { placard, echo });
  return plan("par", group, { placard, echo, lead: rnd() < 0.5 ? "left" : "right", align: rnd() < 0.5 ? "top" : "bottom" });
}

/** Regular walls: salong / par / diptyk, with an occasional hero echo of a print from the previous wall. */
function hangs(photos: FramePhoto[], placard: PlanData["placard"], rnd: () => number, max: number): ScenePlan[] {
  const out: ScenePlan[] = [];
  if (photos.length === 1) return [plan("hovud", photos, { placard })];
  let heroes = 0;
  let i = 0;
  let lastHero = -2;
  for (const size of chunkSizes(photos.length, rnd, max)) {
    const group = photos.slice(i, i + size);
    i += size;
    out.push(group.length === 2 ? pair(group, placard, rnd) : plan("salong", group, { placard }));
    // hero after a wall of ≥ 3 (~45 %, at most twice per chapter, never twice in a row); the theme picks
    // the strongest print of that wall once it is decoded
    if (heroes < 2 && group.length >= 3 && out.length - 1 - lastHero > 1 && rnd() < 0.45) {
      out.push(plan("hovud", [group[0]!], { placard, echo: true, heroFrom: group }));
      heroes++;
      lastHero = out.length - 1;
    }
  }
  return out;
}
