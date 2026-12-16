/**
 * Stille scene planning: one photo per scene, in the chapter's own order. Pure (no randomness needed).
 * Meaningful chapters open with their words beside the first photo; generic mixes never get a title.
 */
import type { Chapter, FramePhoto } from "@frame/shared";
import type { ScenePlan } from "@frame/theme-api";

export const SCENE_KINDS = ["bilete", "kapittel", "nye-bilete", "minne"] as const;
export type SceneKind = (typeof SCENE_KINDS)[number];

/** Chapter words: a small uppercase kicker, a serif title and one quiet line. */
export interface StWords {
  kicker: string;
  title: string;
  sub: string;
}
/** Caption under/beside a photo: an optional serif title (the Immich description) and one meta line. */
export interface StCaption {
  title: string | null;
  line: string;
}
export interface PlanData {
  words: StWords | null;
  caption: StCaption | null;
}

export interface PlanEnv {
  t(key: string, params?: Record<string, string | number>): string;
  yearsAgoLabel(n: number): string;
  formatTakenDate(iso: string, opts?: { withYear?: boolean }): string;
  now(): Date;
}

const DWELL: Record<SceneKind, number> = { bilete: 1, kapittel: 1.3, "nye-bilete": 1.35, minne: 1.15 };

export function meaningful(chapter: Chapter): boolean {
  const k = chapter.info.kind;
  if (k === "mix") return false;
  return k === "new" || k === "on_this_day" || !!chapter.info.title?.trim();
}

export function year(p: FramePhoto): number | null {
  const y = Number(p.takenAt?.slice(0, 4));
  return Number.isFinite(y) && y > 1800 ? y : null;
}

/** One rule for every plain photo: its title when it has one, then the date and one more thing. */
export function captionFor(p: FramePhoto, env: PlanEnv): StCaption | null {
  const date = p.takenAt ? env.formatTakenDate(p.takenAt, { withYear: true }) : "";
  const other = p.place?.city ?? (p.uploader ? env.t("photo.sharedBy", { name: p.uploader.name }) : "");
  const line = [date, other].filter(Boolean).join(" · ");
  const title = p.description?.trim() || null;
  if (!line && !title) return null;
  return { title, line };
}

const span = (photos: FramePhoto[], range: [number, number] | null): string => {
  const ys = photos.map(year).filter((y): y is number => y !== null);
  const r = range ?? (ys.length ? ([Math.min(...ys), Math.max(...ys)] as [number, number]) : null);
  return r ? (r[0] === r[1] ? String(r[0]) : `${r[0]}–${r[1]}`) : "";
};

export function planChapter(chapter: Chapter, env: PlanEnv): ScenePlan[] {
  const info = chapter.info;
  const out: ScenePlan[] = [];
  const plain = (p: FramePhoto) => out.push({ kind: "bilete", photos: [p], dwell: DWELL.bilete, data: { words: null, caption: captionFor(p, env) } satisfies PlanData });
  const photos = chapter.photos.slice();
  if (!photos.length) return out;

  if (info.kind === "on_this_day") {
    const now = env.now();
    const iso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const kicker = env.t("onThisDay.kicker", { date: env.formatTakenDate(iso, { withYear: false }) });
    // nearest memories first; every photo carries its own «for N år sidan»
    const sorted = photos.slice().sort((a, b) => (year(b) ?? 0) - (year(a) ?? 0));
    for (const p of sorted) {
      const y = year(p);
      const title = y !== null ? env.yearsAgoLabel(now.getFullYear() - y) : env.t("chapter.onThisDay");
      const sub = [p.takenAt ? env.formatTakenDate(p.takenAt, { withYear: true }) : "", p.place?.city ?? ""].filter(Boolean).join(" · ");
      out.push({ kind: "minne", photos: [p], dwell: DWELL.minne, data: { words: { kicker, title, sub }, caption: null } satisfies PlanData });
    }
    return out;
  }

  if (info.kind === "new") {
    const first = photos.shift()!;
    const name = info.uploader?.name ?? first.uploader?.name ?? null;
    const count = chapter.photos.length;
    out.push({
      kind: "nye-bilete",
      photos: [first],
      dwell: DWELL["nye-bilete"],
      data: {
        words: {
          kicker: env.t("chapter.today"),
          title: name ? env.t("chapter.newFrom", { name }) : env.t("chapter.new"),
          sub: name ? env.t(count === 1 ? "new.lede.one" : "new.lede.other", { name, count }) : env.t("toast.newPhotosAnon", { count }),
        },
        caption: null,
      } satisfies PlanData,
    });
  } else if (meaningful(chapter)) {
    const first = photos.shift()!;
    const kicker = info.kind === "album_story" || (info.album && info.kind !== "vintage") ? env.t("chapter.fromAlbum") : "";
    const sub = [info.kind === "album_story" ? info.subtitle : null, span(chapter.photos, info.yearRange)].filter(Boolean);
    // an album subtitle that is only the year span already
    const subLine = [...new Set(sub)].join(" · ");
    out.push({
      kind: "kapittel",
      photos: [first],
      dwell: DWELL.kapittel,
      data: { words: { kicker, title: info.title ?? "", sub: subLine }, caption: null } satisfies PlanData,
    });
  }
  for (const p of photos) plain(p);
  return out;
}
