/**
 * Kino scene planning: pure (randomness only from env.random). Most scenes show several photos; a
 * full-bleed hero is reserved for strong landscape photos (about one scene in four). Meaningful chapters
 * open with a titled scene; generic mixes never get a title.
 */
import type { Chapter, FramePhoto } from "@frame/shared";
import type { ScenePlan } from "@frame/theme-api";
import { aspect } from "./layout.js";

export const SCENE_KINDS = ["heilskjerm", "kinosplitt", "triptyk", "mosaikk", "nye-bilete", "ein-dag-som-i-dag", "kapittel"] as const;
export type SceneKind = (typeof SCENE_KINDS)[number];
export const TITLE_KINDS: readonly string[] = ["nye-bilete", "ein-dag-som-i-dag", "kapittel"];

export interface KnText {
  kicker: string;
  title: string;
  sub: string;
}
export interface KnCaption {
  /** Large line (serif): a date or year span. */
  date: string;
  /** Small line (sans): who shared it / where. */
  meta: string;
}
export interface PlanData {
  text: KnText | null;
  caption: KnCaption | null;
}

export interface PlanEnv {
  random(): number;
  t(key: string, params?: Record<string, string | number>): string;
  yearsAgoLabel(n: number): string;
  formatTakenDate(iso: string, opts?: { withYear?: boolean }): string;
  now(): Date;
}

const DWELL: Record<SceneKind, number> = {
  heilskjerm: 1,
  kinosplitt: 1.1,
  triptyk: 1.2,
  mosaikk: 1.3,
  "nye-bilete": 1.5,
  "ein-dag-som-i-dag": 1.4,
  kapittel: 1.4,
};

export const isLand = (p: FramePhoto) => aspect(p) > 1.15;
export const isPort = (p: FramePhoto) => aspect(p) < 0.87;

export function meaningful(chapter: Chapter): boolean {
  const k = chapter.info.kind;
  if (k === "mix") return false;
  return k === "new" || k === "on_this_day" || !!chapter.info.title?.trim();
}

function year(p: FramePhoto): number | null {
  const y = Number(p.takenAt?.slice(0, 4));
  return Number.isFinite(y) && y > 1800 ? y : null;
}

/** Caption for a generic scene: one consistent rule, a date (or year span) plus one small line. */
export function captionFor(photos: FramePhoto[], env: PlanEnv, hero: boolean): KnCaption | null {
  const days = [...new Set(photos.map((p) => p.takenAt?.slice(0, 10)).filter(Boolean))] as string[];
  const years = photos.map(year).filter((y): y is number => y !== null);
  let date = "";
  if (days.length === 1) date = env.formatTakenDate(days[0]!, { withYear: true });
  else if (years.length) {
    const a = Math.min(...years);
    const b = Math.max(...years);
    date = a === b ? String(a) : `${a}–${b}`;
  }
  const first = photos[0]!;
  const city = photos.map((p) => p.place?.city).find(Boolean) ?? null;
  const sharers = [...new Set(photos.map((p) => p.uploader?.name).filter(Boolean))] as string[];
  let meta = "";
  if (hero && first.uploader) meta = env.t("photo.sharedBy", { name: first.uploader.name });
  else if (city) meta = city;
  else if (sharers.length === 1) meta = env.t("photo.sharedBy", { name: sharers[0]! });
  if (hero && city && meta && !meta.includes(city)) meta = `${meta} · ${city}`;
  if (!date && !meta) return null;
  return { date, meta };
}

/** Remove and return the first photo matching `pred` (or the first photo). */
function take(rest: FramePhoto[], pred: (p: FramePhoto) => boolean): FramePhoto {
  const i = rest.findIndex(pred);
  return rest.splice(i >= 0 ? i : 0, 1)[0]!;
}

/** Generic scenes for the photos left in a chapter. */
function planGeneric(rest: FramePhoto[], env: PlanEnv, out: ScenePlan[], heroBudget: { used: number }) {
  let last = out[out.length - 1]?.kind ?? "";
  const push = (kind: SceneKind, photos: FramePhoto[]) => {
    out.push({ kind, photos, dwell: DWELL[kind], data: { text: null, caption: captionFor(photos, env, kind === "heilskjerm") } satisfies PlanData });
    last = kind;
  };
  while (rest.length) {
    const n = rest.length;
    const lands = rest.filter(isLand).length;
    const ports = rest.filter(isPort).length;
    // a hero never strands a lone last photo (n === 2 would leave one behind)
    const heroOk = n >= 3 && lands > 0 && last !== "heilskjerm" && heroBudget.used * 4 < out.length + 1;
    if (n === 1) {
      push("heilskjerm", rest.splice(0, 1));
      continue;
    }
    // about one scene in four is a hero, and only for a landscape photo
    if (heroOk && (out.length % 3 === 1 || env.random() < 0.18)) {
      heroBudget.used++;
      push("heilskjerm", [take(rest, isLand)]);
      continue;
    }
    if (n === 2) {
      push("kinosplitt", rest.splice(0, 2));
      continue;
    }
    if (n === 3) {
      push(last === "triptyk" || (lands >= 1 && env.random() < 0.5) ? "mosaikk" : "triptyk", rest.splice(0, 3));
      continue;
    }
    // n >= 4: choose among split (two portraits), triptych and mosaic, avoiding a repeat
    const options: SceneKind[] = [];
    if (ports >= 2 && last !== "kinosplitt") options.push("kinosplitt");
    if (last !== "triptyk") options.push("triptyk");
    if (last !== "mosaikk" && lands >= 1) options.push("mosaikk", "mosaikk");
    if (!options.length) options.push("mosaikk");
    const kind = options[Math.floor(env.random() * options.length)]!;
    if (kind === "kinosplitt") push(kind, [take(rest, isPort), take(rest, isPort)]);
    else if (kind === "triptyk") {
      // a triptych reads best with upright frames
      const a = take(rest, (p) => !isLand(p));
      const b = take(rest, (p) => !isLand(p));
      push(kind, [a, b, rest.splice(0, 1)[0]!]);
    } else {
      const k = n >= 6 && env.random() < 0.5 ? 3 : 4;
      const big = take(rest, isLand);
      // leave no single photo behind for a lonely last scene (the mosaic holds 3 or 4)
      let others = k - 1;
      if (rest.length - others === 1) others = others === 3 ? 2 : 3;
      push(kind, [big, ...rest.splice(0, others)]);
    }
  }
}

export function planChapter(chapter: Chapter, env: PlanEnv): ScenePlan[] {
  const info = chapter.info;
  const rest = chapter.photos.slice();
  const out: ScenePlan[] = [];
  const heroBudget = { used: 0 };
  if (!rest.length) return out;

  if (info.kind === "new") {
    const k = rest.length >= 4 ? 4 : rest.length;
    const photos = rest.splice(0, k);
    const name = info.uploader?.name ?? photos[0]?.uploader?.name ?? null;
    const count = chapter.photos.length;
    out.push({
      kind: "nye-bilete",
      photos,
      dwell: DWELL["nye-bilete"],
      data: {
        text: {
          kicker: env.t("chapter.today"),
          title: name ? env.t("chapter.newFrom", { name }) : env.t("chapter.new"),
          sub: name ? env.t(count === 1 ? "new.lede.one" : "new.lede.other", { name, count }) : env.t("toast.newPhotosAnon", { count }),
        },
        caption: null,
      } satisfies PlanData,
    });
  } else if (info.kind === "on_this_day") {
    const today = env.now();
    const nowYear = today.getFullYear();
    const iso = `${nowYear}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    const kicker = env.t("onThisDay.kicker", { date: env.formatTakenDate(iso, { withYear: false }) });
    const byYear = new Map<number, FramePhoto[]>();
    for (const p of rest) {
      const y = year(p) ?? nowYear;
      byYear.set(y, [...(byYear.get(y) ?? []), p]);
    }
    rest.length = 0;
    // nearest memories first, a year per scene (at most three photos; the rest of a big year follows)
    for (const [y, ps] of [...byYear.entries()].sort((a, b) => b[0] - a[0])) {
      const first = ps.slice(0, Math.min(3, ps.length === 4 ? 2 : 3));
      out.push({
        kind: "ein-dag-som-i-dag",
        photos: first,
        dwell: DWELL["ein-dag-som-i-dag"],
        data: {
          text: { kicker, title: env.yearsAgoLabel(nowYear - y), sub: first[0]?.takenAt ? env.formatTakenDate(first[0].takenAt, { withYear: true }) : String(y) },
          caption: null,
        } satisfies PlanData,
      });
      rest.push(...ps.slice(first.length));
    }
  } else if (meaningful(chapter)) {
    const k = rest.length >= 5 ? 3 : Math.min(2, rest.length);
    const photos: FramePhoto[] = [];
    if (k >= 3) photos.push(take(rest, isLand));
    while (photos.length < k && rest.length) photos.push(rest.shift()!);
    const years = chapter.photos.map(year).filter((y): y is number => y !== null);
    const span = info.yearRange ?? (years.length ? [Math.min(...years), Math.max(...years)] : null);
    const kicker = info.kind === "album_story" || info.album ? env.t("chapter.fromAlbum") : (info.subtitle ?? "");
    out.push({
      kind: "kapittel",
      photos,
      dwell: DWELL.kapittel,
      data: {
        text: {
          kicker,
          title: info.title ?? "",
          sub: [info.kind === "album_story" ? info.subtitle : null, span ? (span[0] === span[1] ? String(span[0]) : `${span[0]}–${span[1]}`) : null].filter(Boolean).join(" · "),
        },
        caption: null,
      } satisfies PlanData,
    });
  }
  planGeneric(rest, env, out, heroBudget);
  return out;
}
