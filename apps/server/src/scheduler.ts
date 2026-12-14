import type { Chapter, ProgrammePage } from '@frame/shared';
import { collections, labelYears } from './collections.js';
import type { CandidatePhoto } from './collections.js';
import { digest } from './crypto.js';

function random(seed: string) {
  let n = Number.parseInt(digest(seed).slice(0, 8), 16);
  return () => {
    n ^= n << 13; n ^= n >>> 17; n ^= n << 5;
    return (n >>> 0) / 2 ** 32;
  };
}
function pick<T>(items: T[], weight: (item: T) => number, rng: () => number): T {
  const weights = items.map(weight);
  let target = rng() * weights.reduce((a,b) => a+b, 0);
  for (let i = 0; i < items.length; i++) { target -= weights[i]!; if (target < 0) return items[i]!; }
  return items.at(-1)!;
}
export const RECENT_SHOWN = 24;
// Estimate programme time at normal tempo (9 seconds per photo), not request time.
// Themes can group photos differently; the estimate is independent of theme and playback speed.
const NORMAL_PHOTO_MS = 9_000;
const NEW_INTERVAL_MS = 45 * 60_000;
const NEW_GAP_CHAPTERS = 6;
export type NewCadence = {elapsedMs: number; interveningChapters: number} | null;
const newStarted = {elapsedMs: 0, interveningChapters: 0};
export function schedule(photos: CandidatePhoto[], options: {
  now: number; zone: string; seed: string; count: number; recent: Iterable<string>; after?: string;
  cadence?: NewCadence; onChapter?: (chapter: Chapter, cadence: NewCadence) => void;
}): ProgrammePage {
  if (!photos.length) return {chapters: [], empty: true};
  // Use an adaptive hard window so even small libraries can keep playing.
  const minimum = Math.min(3, photos.length);
  const window = Math.min(RECENT_SHOWN, photos.length - minimum);
  const recent = [...new Set(options.recent)].filter(id => photos.some(x => x.photo.id === id)).slice(0, window);
  const groups = collections(photos, options.now, options.zone);
  const rng = random(`${options.seed}:${options.after ?? ''}`);
  const chapters: Chapter[] = [];
  const prior = new Set<(typeof groups)[number]>();
  // Unknown/evicted cursors cannot establish elapsed time. Start a conservative cooldown.
  let cadence = options.cadence === undefined ? (options.after ? newStarted : null) : options.cadence;
  const recencyWeight = ({photo, favorite}: CandidatePhoto) => {
    const taken = photo.takenAt ? Date.parse(`${photo.takenAt}Z`) : NaN;
    const age = Number.isFinite(taken) ? Math.max(0, (options.now - taken) / 31_556_952_000) : 30;
    return (1 + 4 / (1 + age)) * (favorite ? 2 : 1) * (recent.includes(photo.id) ? 0 : 1);
  };
  for (let i = 0; i < options.count; i++) {
    const fresh = photos.filter(x => !recent.includes(x.photo.id));
    const allowed = new Set(fresh);
    const available = groups.filter(g => g.photos.some(x => allowed.has(x)));
    const canFeature = !cadence || (cadence.elapsedMs >= NEW_INTERVAL_MS && cadence.interveningChapters >= NEW_GAP_CHAPTERS);
    const featured = canFeature ? available.filter(g => g.info.kind === 'new') : [];
    // When due, feature new photos even if they were recently displayed in mix.
    if (canFeature && !featured.length) featured.push(...groups.filter(g => g.info.kind === 'new'));
    const group = pick(featured.length ? featured : available.filter(g => g.info.kind !== 'new'), g => g.weight / (prior.has(g) ? 4 : 1), rng);
    prior.add(group);
    const newChapter = group.info.kind === 'new';
    const freshMembers = group.photos.filter(x => allowed.has(x));
    const members = newChapter && !freshMembers.length ? group.photos : freshMembers;
    const targetSize = Math.min(members.length, 4 + Math.floor(rng() * 5));
    const size = newChapter ? targetSize : Math.min(fresh.length, Math.max(minimum, targetSize));
    const selected: CandidatePhoto[] = [];
    while (selected.length < size) {
      const pool = (members.some(x => !selected.includes(x)) ? members : fresh).filter(x => !selected.includes(x));
      selected.push(pick(pool, newChapter && !freshMembers.length ? () => 1 : recencyWeight, rng));
    }
    const themeOverride = selected[0]?.theme && selected.every(x => x.theme === selected[0]!.theme) ? selected[0].theme : null;
    const display = selected.map(x => x.photo);
    const chapter = {id: digest(`${options.seed}:${options.after ?? ''}:${i}:${group.info.kind}:${display.map(x => x.id).join(',')}`).slice(0, 32),
      info: labelYears(group.info, display, options.now, options.zone), photos: display, themeOverride};
    chapters.push(chapter);
    if (newChapter) cadence = {elapsedMs: display.length * NORMAL_PHOTO_MS, interveningChapters: 0};
    else if (cadence) cadence = {elapsedMs: cadence.elapsedMs + display.length * NORMAL_PHOTO_MS, interveningChapters: cadence.interveningChapters + 1};
    options.onChapter?.(chapter, cadence);
    const shown = [...new Set([...display.map(x => x.id), ...recent])].slice(0, window);
    recent.splice(0, recent.length, ...shown);
  }
  return {chapters, empty: false};
}
