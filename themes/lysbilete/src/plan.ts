/**
 * Lysbilete scene planning: a slide evening. Meaningful chapters open with the slides laid out on a light
 * table under the chapter's name; then every slide is projected, one at a time, in order. Long chapters
 * go back to the light table now and then. Pure apart from nothing: no randomness is needed.
 */
import type { Chapter, FramePhoto } from "@frame/shared";
import type { ScenePlan } from "@frame/theme-api";

export const SCENE_KINDS = ["lysbord", "projeksjon"] as const;
export type SceneKind = (typeof SCENE_KINDS)[number];

export interface LbHead {
  kicker: string;
  title: string;
  sub: string;
}
export interface LbCaption {
  /** Large serif line: the date (or «for N år sidan»). */
  date: string;
  /** Small line: place or who shared it (or the date under a years-ago line). */
  meta: string;
}
export interface PlanData {
  head: LbHead | null;
  /** lysbord: pencilled label per mount (year or empty). */
  labels: string[];
  /** projeksjon */
  caption: LbCaption | null;
  /** projeksjon: slide number within the chapter's projections (1-based) and their count. */
  n: number;
  total: number;
}

export interface PlanEnv {
  t(key: string, params?: Record<string, string | number>): string;
  yearsAgoLabel(n: number): string;
  formatTakenDate(iso: string, opts?: { withYear?: boolean }): string;
  now(): Date;
  /** Wide frame (W/H ≥ 1.2): mounts in one row (up to 4); otherwise a 2-column grid (2 or 4). */
  wide: boolean;
}

/** Theme-local Nynorsk strings (the shared catalog stays untouched). */
export const STR = {
  slides: (n: number) => (n === 1 ? "eitt lysbilete" : `${n} lysbilete`),
};

const DWELL: Record<SceneKind, number> = { lysbord: 1.2, projeksjon: 1 };

export function meaningful(chapter: Chapter): boolean {
  const k = chapter.info.kind;
  if (k === "mix") return false;
  return k === "new" || k === "on_this_day" || !!chapter.info.title?.trim();
}

export function year(p: FramePhoto): number | null {
  const y = Number(p.takenAt?.slice(0, 4));
  return Number.isFinite(y) && y > 1800 ? y : null;
}

const spanOf = (photos: FramePhoto[], range: [number, number] | null): string => {
  const ys = photos.map(year).filter((y): y is number => y !== null);
  const r = range ?? (ys.length ? ([Math.min(...ys), Math.max(...ys)] as [number, number]) : null);
  return r ? (r[0] === r[1] ? String(r[0]) : `${r[0]}–${r[1]}`) : "";
};

/** How many mounts a table holds: one row of up to 4 on wide frames, 2 or 4 in a grid otherwise. */
export function tableCount(n: number, wide: boolean): number {
  if (wide) return Math.min(4, n);
  return n >= 4 ? 4 : Math.min(2, n);
}

function headFor(chapter: Chapter, env: PlanEnv): LbHead {
  const info = chapter.info;
  const total = chapter.photos.length;
  if (info.kind === "new") {
    const name = info.uploader?.name ?? chapter.photos[0]?.uploader?.name ?? null;
    return {
      kicker: env.t("chapter.today"),
      title: name ? env.t("chapter.newFrom", { name }) : env.t("chapter.new"),
      sub: STR.slides(total),
    };
  }
  if (info.kind === "on_this_day") {
    const now = env.now();
    const iso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    return { kicker: env.t("onThisDay.kicker", { date: env.formatTakenDate(iso, { withYear: false }) }), title: env.t("chapter.onThisDay"), sub: STR.slides(total) };
  }
  const span = spanOf(chapter.photos, info.yearRange);
  const kicker = info.kind === "album_story" ? env.t("chapter.fromAlbum") : span;
  const sub = [info.kind === "album_story" ? (info.subtitle && info.subtitle !== span ? info.subtitle : span) : null, STR.slides(total)].filter(Boolean).join(" · ");
  return { kicker, title: info.title ?? "", sub };
}

function captionFor(p: FramePhoto, chapter: Chapter, env: PlanEnv): LbCaption | null {
  const date = p.takenAt ? env.formatTakenDate(p.takenAt, { withYear: true }) : "";
  if (chapter.info.kind === "on_this_day") {
    const y = year(p);
    if (y !== null) return { date: env.yearsAgoLabel(env.now().getFullYear() - y), meta: date };
  }
  const meta = p.place?.city ?? (p.uploader ? env.t("photo.sharedBy", { name: p.uploader.name }) : "");
  if (!date && !meta) return null;
  return { date, meta };
}

export function planChapter(chapter: Chapter, env: PlanEnv): ScenePlan[] {
  const photos = chapter.photos.slice();
  const out: ScenePlan[] = [];
  if (!photos.length) return out;
  const label = (p: FramePhoto) => String(year(p) ?? "");
  const table = (ps: FramePhoto[], head: LbHead | null) =>
    out.push({ kind: "lysbord", photos: ps, dwell: DWELL.lysbord, data: { head, labels: ps.map(label), caption: null, n: 0, total: 0 } satisfies PlanData });

  const project = (p: FramePhoto, n: number, total: number) =>
    out.push({ kind: "projeksjon", photos: [p], dwell: DWELL.projeksjon, data: { head: null, labels: [], caption: captionFor(p, chapter, env), n, total } satisfies PlanData });

  if (meaningful(chapter)) {
    // the box of slides on the table under the chapter's name, then every slide projected in order
    // (counted «3 av 12», as at a slide evening)
    if (photos.length >= 2) table(photos.slice(0, tableCount(photos.length, env.wide)), headFor(chapter, env));
    photos.forEach((p, i) => project(p, i + 1, photos.length));
    return out;
  }
  // a generic mix (only when Lysbilete is forced as the theme): no title and no count; every sixth scene
  // or so a few slides lie on the table instead of being projected
  let i = 0;
  let since = 0;
  while (i < photos.length) {
    const left = photos.length - i;
    if (since >= 5 && left >= 4) {
      const k = tableCount(left - 2, env.wide);
      if (k >= 2) {
        table(photos.slice(i, i + k), null);
        i += k;
        since = 0;
        continue;
      }
    }
    project(photos[i]!, 0, 0);
    i++;
    since++;
  }
  return out;
}
