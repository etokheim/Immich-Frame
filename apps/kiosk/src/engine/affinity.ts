import type { Chapter } from "@frame/shared";
import type { Affinity, ThemeManifest } from "@frame/theme-api";

/**
 * Content-matched themes (decision 0005): with «Tilpass tema til bileta» on, a chapter may be handed to the
 * theme whose affinities fit it best. Only themes that are made for the content take over (score ≥
 * MATCH_MIN), so a main theme with a generic affinity (Galleriveggen likes on-this-day) never steals
 * chapters from the owner's choice.
 */
export const MATCH_MIN = 0.95;
/** Least time between two content-matched hand-offs (a run of matching chapters stays in one theme). */
export const MATCH_GAP_MS = 4 * 60_000;

/** How well one affinity fits a chapter (0 when it does not apply). */
export function affinityFit(a: Affinity, chapter: Chapter): number {
  const info = chapter.info;
  // every condition the affinity names must hold, and it must name at least one
  const conds = [
    a.collection === undefined ? null : info.kind === a.collection,
    a.occasion === undefined ? null : info.occasion === a.occasion,
    a.takenBefore === undefined ? null : !!info.yearRange && info.yearRange[1] < a.takenBefore,
  ].filter((c): c is boolean => c !== null);
  return conds.length && conds.every(Boolean) ? Math.max(0, Math.min(1, a.score)) : 0;
}

/** A theme's best score for a chapter. */
export function themeScore(manifest: Pick<ThemeManifest, "affinities">, chapter: Chapter): number {
  let best = 0;
  for (const a of manifest.affinities) best = Math.max(best, affinityFit(a, chapter));
  return best;
}

/**
 * The theme made for this chapter, or null. Ties go to the earlier id (stable). `base` is the theme the
 * chapter would otherwise get; a candidate must beat its score. `dark` limits candidates to dark themes
 * (a dark appearance or an evening theme: a matched theme may only take over when it can keep the room dark;
 * a theme with a dark variant counts, decision 0019).
 */
export function bestMatch(manifests: ReadonlyArray<Pick<ThemeManifest, "id" | "affinities" | "tone" | "schemes">>, chapter: Chapter, base: string | null, opts: { darkOnly?: boolean } = {}): string | null {
  if (chapter.info.kind === "mix") return null;
  const baseScore = base ? themeScore(manifests.find((m) => m.id === base) ?? { affinities: [] }, chapter) : 0;
  let pick: string | null = null;
  let pickScore = 0;
  for (const m of [...manifests].sort((a, b) => a.id.localeCompare(b.id))) {
    if (opts.darkOnly && !(m.schemes?.length ? m.schemes : [m.tone]).includes("dark")) continue;
    const s = themeScore(m, chapter);
    if (s >= MATCH_MIN && s > baseScore && s > pickScore) {
      pick = m.id;
      pickScore = s;
    }
  }
  return pick === base ? null : pick;
}

/** Rate limit for content-matched hand-offs: at most one new hand-off per MATCH_GAP_MS. */
export class MatchLimiter {
  private lastStart = Number.NEGATIVE_INFINITY;
  private lastTheme: string | null = null;
  constructor(private gapMs = MATCH_GAP_MS) {}

  /** Whether a hand-off to `id` may happen at `now`; records it when it may. */
  allow(id: string, now: number, currentId: string | null): boolean {
    // consecutive matching chapters stay with the theme that already has the wall
    if (currentId === id && this.lastTheme === id) return true;
    if (now - this.lastStart < this.gapMs) return false;
    this.lastStart = now;
    this.lastTheme = id;
    return true;
  }

  /** The wall went back to a non-matched theme. */
  release(): void {
    this.lastTheme = null;
  }
}
