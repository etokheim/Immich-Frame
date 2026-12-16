import type { Chapter } from "@frame/shared";
import type { Affinity, ThemeModule } from "@frame/theme-api";

/** Below this an affinity is a preference, not a reason to change the look. */
export const MATCH_MIN_SCORE = 0.5;
/** «Most photos older than»: share of dated photos that must be older than `takenBefore`. */
export const MATCH_OLD_SHARE = 0.6;
/** At most one content-matched switch every few minutes (decision 0005). */
export const MATCH_MIN_GAP_MS = 3 * 60_000;

/** How well one affinity fits a chapter (0 = not at all). */
export function affinityScore(a: Affinity, chapter: Chapter): number {
  const info = chapter.info;
  if (a.collection && a.collection !== info.kind) return 0;
  if (a.occasion && a.occasion !== info.occasion) return 0;
  if (a.takenBefore !== undefined) {
    const years = chapter.photos.map((p) => Number(p.takenAt?.slice(0, 4))).filter((y) => Number.isFinite(y) && y > 1800);
    if (!years.length || years.filter((y) => y < a.takenBefore!).length / years.length < MATCH_OLD_SHARE) return 0;
  }
  if (!a.collection && !a.occasion && a.takenBefore === undefined) return 0;
  return a.score;
}

/**
 * «Tilpass tema til bileta»: the content-matched theme for a chapter, or null. Only `role: "chapter"` themes
 * take part (main themes are the owner's choice and never replace each other by content). With `dark` set
 * (evening), only dark themes may take over.
 */
export function matchTheme(chapter: Chapter, modules: Record<string, ThemeModule>, opts: { dark?: boolean } = {}): string | null {
  let best: { id: string; score: number } | null = null;
  for (const [id, mod] of Object.entries(modules)) {
    const m = mod.manifest;
    if (m.role !== "chapter" || (opts.dark && m.tone !== "dark")) continue;
    const score = Math.max(0, ...m.affinities.map((a) => affinityScore(a, chapter)));
    if (score >= MATCH_MIN_SCORE && (!best || score > best.score)) best = { id, score };
  }
  return best?.id ?? null;
}
