import type { Chapter, FramePhoto } from "@frame/shared";
import type { ScenePlan } from "@frame/theme-api";
import { aspectOf } from "./geometry.js";

export type SceneKind = "salong" | "diptyk" | "hovud" | "ein-dag-som-i-dag" | "nye-bilete";
export const SCENE_KINDS: SceneKind[] = ["nye-bilete", "salong", "diptyk", "hovud", "ein-dag-som-i-dag"];

export interface PlanData {
  /** Chapter-level label for the masthead placard. */
  placard: { kicker: string; title: string } | null;
  /** One frame finish for the whole chapter (calmer than mixing finishes on one wall). */
  frame?: "none" | "oak" | "black";
  /** Hero/diptych follow-up of photos from the previous scene (re-hang continuity). */
  echo?: boolean;
}

const DWELL: Record<SceneKind, number> = {
  salong: 1.15,
  diptyk: 1,
  hovud: 0.85,
  "ein-dag-som-i-dag": 2.2,
  "nye-bilete": 1.1,
};

const isPortrait = (p: FramePhoto) => aspectOf(p) < 0.95;
const hasPeople = (p: FramePhoto) => p.people.length > 0;

function plan(kind: SceneKind, photos: FramePhoto[], data: PlanData): ScenePlan {
  return { kind, photos, dwell: DWELL[kind], data };
}

/**
 * Split `n` photos into hang sizes. Prefers 3–5 prints per wall, a diptych when two portraits meet,
 * and never leaves a single photo alone unless the chapter has only one.
 */
export function chunkSizes(n: number, rnd: () => number): number[] {
  if (n <= 5) return [n];
  const out: number[] = [];
  let left = n;
  while (left > 0) {
    if (left <= 5) {
      out.push(left);
      break;
    }
    // choose 3..5, but never leave 1 behind
    const options = [5, 4, 3].filter((s) => left - s !== 1);
    const s = options[Math.floor(rnd() * options.length)] ?? 3;
    out.push(s);
    left -= s;
  }
  return out;
}

/** Chapter title for the masthead placard. */
function placardFor(chapter: Chapter, t: (k: "chapter.fromAlbum" | "chapter.selection" | "chapter.fromAll" | "chapter.todayFrom" | "chapter.new", p?: Record<string, string>) => string) {
  const info = chapter.info;
  if (info.kind === "new") {
    const name = info.uploader?.name;
    return { kicker: name ? t("chapter.todayFrom", { name }) : t("chapter.new"), title: info.album ? `«${info.album.name}»` : t("chapter.new") };
  }
  if (info.kind === "mix") return { kicker: t("chapter.selection"), title: info.title ?? t("chapter.fromAll") };
  if (info.album) return { kicker: info.title && info.title !== info.album.name ? info.title : t("chapter.fromAlbum"), title: `«${info.album.name}»` };
  return info.title ? { kicker: info.subtitle ?? "", title: info.title } : null;
}

/** Galleriveggen's planScenes: multiple prints most of the time, hero sparingly. */
export function planChapter(chapter: Chapter, env: { random: () => number; t: (key: string, p?: Record<string, string | number>) => string }): ScenePlan[] {
  const frame = frameFor(chapter);
  return planChapterInner(chapter, env).map((p) => ({ ...p, data: { ...(p.data as PlanData), frame } }));
}

function planChapterInner(chapter: Chapter, env: { random: () => number; t: (key: string, p?: Record<string, string | number>) => string }): ScenePlan[] {
  const photos = chapter.photos.filter((p) => p.width > 0 && p.height > 0);
  if (!photos.length) return [];
  const rnd = env.random;
  const placard = placardFor(chapter, env.t as never);
  const kind = chapter.info.kind;
  const out: ScenePlan[] = [];

  if (kind === "on_this_day") {
    if (photos.length >= 3) {
      // one wall per ≤ 9 photos
      for (let i = 0; i < photos.length; i += 9) {
        const part = photos.slice(i, i + 9);
        if (part.length >= 3 || i === 0) out.push(plan("ein-dag-som-i-dag", part, { placard: null }));
        else out.push(...hangs(part, placard, rnd));
      }
      return out;
    }
    // 1–2 photos: hero / diptych carrying the "on this day" placard
    const p = { kicker: env.t("chapter.onThisDay"), title: "" };
    return photos.length === 1 ? [plan("hovud", photos, { placard: p })] : [plan("diptyk", photos, { placard: p })];
  }

  if (kind === "new") {
    const intro = photos.slice(0, 5);
    out.push(plan("nye-bilete", intro, { placard: null }));
    // re-hang the delivered pile as a proper wall, then continue with the rest
    if (intro.length >= 3) out.push(plan("salong", intro, { placard, echo: true }));
    else if (intro.length === 2) out.push(plan("diptyk", intro, { placard, echo: true }));
    const rest = photos.slice(5);
    if (rest.length) out.push(...hangs(rest, placard, rnd));
    return out;
  }

  return hangs(photos, placard, rnd);
}

/** Frame finish per chapter: archival black for memories, float mounts for fresh prints, else by id. */
export function frameFor(chapter: Chapter): "none" | "oak" | "black" {
  if (chapter.info.kind === "on_this_day") return "black";
  if (chapter.info.kind === "new") return "none";
  let h = 0;
  for (let i = 0; i < chapter.id.length; i++) h = (h * 31 + chapter.id.charCodeAt(i)) >>> 0;
  return (["oak", "none", "black"] as const)[h % 3]!;
}

/** Regular walls: salong / diptyk, with an occasional hero echo of a print from the previous wall. */
function hangs(photos: FramePhoto[], placard: PlanData["placard"], rnd: () => number): ScenePlan[] {
  const out: ScenePlan[] = [];
  if (photos.length === 1) return [plan("hovud", photos, { placard })];
  let heroUsed = false;
  let i = 0;
  for (const size of chunkSizes(photos.length, rnd)) {
    const group = photos.slice(i, i + size);
    i += size;
    if (group.length === 2) {
      out.push(plan(group.some(isPortrait) ? "diptyk" : "salong", group, { placard }));
    } else {
      out.push(plan("salong", group, { placard }));
    }
    // hero sparingly: at most once per chapter, only after a wall of ≥ 3, ~40 %
    if (!heroUsed && group.length >= 3 && rnd() < 0.4) {
      const pick = group.find(hasPeople) ?? group.reduce((a, b) => (aspectOf(b) > aspectOf(a) ? b : a));
      out.push(plan("hovud", [pick], { placard, echo: true }));
      heroUsed = true;
    }
  }
  return out;
}
