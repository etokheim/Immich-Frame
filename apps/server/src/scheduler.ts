import type { Chapter, CollectionKind, ProgrammePage } from '@frame/shared';
import { collections, isNewYearNight, isNewYearPhoto, labelYears, localClock, newYearNightEdge, takenTime } from './collections.js';
import type { Candidate, CandidatePhoto, CollectionOptions } from './collections.js';
import { digest } from './crypto.js';
import { distinctCaptures, nearDuplicate } from './near-duplicates.js';

function random(seed: string) {
  let n = Number.parseInt(digest(seed).slice(0, 8), 16) || 1;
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
const NEW_YEAR_THEME = 'nyttar';
export const RECENT_SHOWN = 24;
// Estimated programme time at normal tempo, independent of theme and playback speed.
const NORMAL_PHOTO_MS = 9_000;
const NEW_INTERVAL_MS = 45 * 60_000, NEW_GAP_CHAPTERS = 6;
const featuredKinds = ['birthday', 'occasion', 'on_this_day'] as const;
const featureInterval = {birthday:6 * 3_600_000, occasion:3 * 3_600_000, on_this_day:6 * 3_600_000};
const STORIES_INTERVAL_MS = 3 * 3_600_000, STORY_GAP_CHAPTERS = 4;
const rotation = ['album_story','trip','vintage'] as const;
const MIX_AFTER_SPECIALTY = 2;
export type NewCadence = {elapsedMs: number; interveningChapters: number} | null;
export interface ScheduleState {
  day: string;
  lastKind: CollectionKind | null;
  cadence: NewCadence;
  elapsedMs: number;
  featureAt: Partial<Record<typeof featuredKinds[number],number>>;
  nextRotation: number;
  mixRemaining: number;
  lastAlbum: string | undefined;
  storyAt: ReadonlyMap<string, number>;
  chaptersSinceStory: number;
  lastTrip: string | undefined;
  lastBirthday: string | undefined;
}
const minimumSize = (kind: CollectionKind) => kind === 'album_story' ? 4 : kind === 'trip' ? 6 : 1;
const tripKey = (g: Candidate) => g.photos[0]!.photo.id + ':' + (g.album?.id ?? '');
function nextGroup(groups: Candidate[], allowed: Set<Candidate>, last: string | undefined, key: (g: Candidate) => string) {
  const start = groups.findIndex(g => key(g) === last) + 1;
  for (let i = 0; i < groups.length; i++) {
    const g = groups[(start+i) % groups.length]!;
    if (allowed.has(g)) return g;
  }
  return undefined;
}
export function schedule(photos: CandidatePhoto[], options: CollectionOptions & {
  now: number; zone: string; seed: string; count: number; recent: Iterable<string>; after?: string;
  cadence?: NewCadence; state?: ScheduleState; onChapter?: (chapter: Chapter, state: ScheduleState) => void;
}): ProgrammePage {
  if (!photos.length) return {chapters: [], empty: true};
  // New Year's night (decision 0024): only New Year photos, in the New Year theme, whatever the settings say.
  // Frames without such photos never notice.
  const festive = photos.filter(isNewYearPhoto);
  const night = festive.length > 0 && isNewYearNight(localClock(options.now,options.zone));
  const edge = festive.length > 0 ? newYearNightEdge(options.now,options.zone) : null;
  if (night) photos = festive;
  // Use an adaptive hard window so even small libraries can keep playing.
  const minimum = Math.min(3, photos.length);
  const window = Math.min(RECENT_SHOWN, photos.length - minimum);
  const byId = new Map(photos.map(x => [x.photo.id,x]));
  let recent = [...new Set(options.recent)].filter(id => byId.has(id)).slice(0, RECENT_SHOWN);
  const groups = collections(photos, options.now, options.zone, options).filter(g => !night || g.info.occasion === 'new_year');
  const kinds = new Map<CollectionKind, Candidate[]>();
  for (const group of groups) {
    const kind = group.info.kind;
    const list = kinds.get(kind) ?? [];
    list.push(group); kinds.set(kind,list);
  }
  const rng = random(`${options.seed}:${options.after ?? ''}`);
  const day = localClock(options.now,options.zone).day;
  // Unknown/evicted cursors cannot establish elapsed time for new photos.
  const prior = options.state;
  let cadence = prior ? prior.cadence : options.cadence === undefined ? (options.after ? {elapsedMs:0,interveningChapters:0} : null) : options.cadence;
  let {lastKind = null, nextRotation = 0, mixRemaining = 0, lastAlbum, lastTrip, lastBirthday,
    storyAt = new Map<string, number>(), chaptersSinceStory = STORY_GAP_CHAPTERS, elapsedMs = 0} = prior ?? {};
  const featureAt: ScheduleState['featureAt'] = prior?.day === day ? {...prior.featureAt} : {};
  const chapters: Chapter[] = [];
  const recencyWeight = (x: CandidatePhoto) => {
    const taken = takenTime(x);
    const age = Number.isFinite(taken) ? Math.max(0, (options.now - taken) / 31_556_952_000) : 30;
    return (1 + 4 / (1 + age)) * (x.favorite ? 2 : 1);
  };
  for (let i = 0; i < options.count; i++) {
    const blocked = new Set(recent.slice(0, window));
    const prev = recent.map(id => byId.get(id)!).filter(x => x.capture);
    const near = new Set(photos.filter(x => x.capture && prev.some(y => nearDuplicate(x,y))).map(x => x.photo.id));
    const freshPhoto = (x: CandidatePhoto) => !blocked.has(x.photo.id) && !near.has(x.photo.id);
    const available = new Map<Candidate, CandidatePhoto[]>();
    for (const group of groups) {
      if (!night && group.info.kind === lastKind && lastKind !== 'mix') continue;
      if (group.info.kind === 'album_story') {
        const last = storyAt.get(group.album!.id);
        if (chaptersSinceStory < STORY_GAP_CHAPTERS || (last !== undefined && elapsedMs - last < STORIES_INTERVAL_MS)) continue;
      }
      const fresh = distinctCaptures(group.photos.filter(freshPhoto));
      if (fresh.length >= minimumSize(group.info.kind)) available.set(group,fresh);
    }
    const eligible = new Set(available.keys());
    const list = (kind: CollectionKind) => kinds.get(kind) ?? [];
    const choose = (kind: CollectionKind) => list(kind).filter(g => eligible.has(g));
    let group: Candidate | undefined;
    if (lastKind !== 'new' && (!cadence || (cadence.elapsedMs >= NEW_INTERVAL_MS && cadence.interveningChapters >= NEW_GAP_CHAPTERS))) {
      const fresh = choose('new');
      // When due, feature exact repeats, not another variant of a recently shown photo.
      const featured = fresh.length ? fresh : list('new').flatMap(g => {
        const eligible = distinctCaptures(g.photos.filter(x => !near.has(x.photo.id)));
        return eligible.length ? [{...g, photos:eligible}] : [];
      });
      if (featured.length) group = pick(featured, g => g.weight, rng);
    }
    for (const kind of featuredKinds) {
      if (group) break;
      const last = featureAt[kind];
      if (last !== undefined && elapsedMs - last < featureInterval[kind]) continue;
      group = kind === 'birthday' ? nextGroup(list(kind), eligible, lastBirthday, g => g.info.person!.id) : choose(kind)[0];
      if (group) {
        featureAt[kind] = elapsedMs;
        if (kind === 'birthday') lastBirthday = group.info.person!.id;
      }
    }
    if (night) group ??= choose('occasion')[0];
    else if (!group) {
      if (mixRemaining === 0) for (let offset = 0; !group && offset < rotation.length; offset++) {
        const index = (nextRotation + offset) % rotation.length, kind = rotation[index]!;
        const choices = choose(kind);
        if (!choices.length) continue;
        if (kind === 'album_story') {
          group = nextGroup(list(kind),eligible,lastAlbum,g => g.album!.id)!;
          lastAlbum = group.album!.id;
          const recentStories = new Map([...storyAt].filter(([,start]) => elapsedMs - start < STORIES_INTERVAL_MS));
          recentStories.set(lastAlbum,elapsedMs);
          storyAt = recentStories;
        } else if (kind === 'trip') {
          group = nextGroup(list(kind),eligible,lastTrip,tripKey)!;
          lastTrip = tripKey(group);
        } else group = pick(choices, g => g.weight, rng);
        nextRotation = (index + 1) % rotation.length;
        mixRemaining = MIX_AFTER_SPECIALTY;
      }
      // Reserve two mix chapters after each specialty. If none is eligible, keep playing mix.
      if (!group) {
        const mix = choose('mix');
        group = mix.length ? pick(mix, g => g.weight, rng) : undefined;
        mixRemaining = Math.max(0,mixRemaining - 1);
      }
    }
    // If a tiny/burst-heavy library runs out, replay exact photos rather than switching to variants.
    if (!group) {
      const replay = distinctCaptures(photos.filter(x => !near.has(x.photo.id)));
      group = {...list(night ? 'occasion' : 'mix')[0]!, photos: replay.length ? replay : [byId.get(recent[0]!) ?? photos[0]!]};
    }
    const kind = group.info.kind;
    const members = available.get(group) ?? group.photos;
    const ordered = kind === 'album_story' || kind === 'trip' || kind === 'vintage';
    const selected: CandidatePhoto[] = [];
    if (ordered) {
      const floor = minimumSize(kind);
      const size = Math.min(members.length, Math.max(floor, 4) + Math.floor(rng() * (13 - Math.max(floor, 4))));
      // Include both ends and sample evenly by chronological rank between them.
      for (let n = 0; n < size; n++) selected.push(members[Math.round(n * (members.length - 1) / Math.max(1,size-1))]!);
    } else {
      const target = Math.min(members.length, 4 + Math.floor(rng() * 5));
      const extra = kind === 'mix' && target < minimum
        ? distinctCaptures([...members, ...photos.filter(x => freshPhoto(x) && !members.includes(x))]).slice(members.length)
        : [];
      const size = Math.min(kind === 'mix' ? Math.max(minimum,target) : target, members.length + extra.length);
      const pool = [...members];
      while (selected.length < size) {
        if (!pool.length) pool.push(...extra);
        const item = pick(pool, recencyWeight, rng);
        pool.splice(pool.indexOf(item), 1); selected.push(item);
      }
    }
    const themeOverride = night ? NEW_YEAR_THEME : group.album ? group.album.theme : selected[0]?.theme && selected.every(x => x.theme === selected[0]!.theme) ? selected[0].theme : null;
    const display = selected.map(x => x.photo);
    const chapter = {id: digest(`${options.seed}:${options.after ?? ''}:${i}:${kind}:${group.album?.id ?? group.info.person?.id ?? ''}:${display.map(x => x.id).join(',')}`).slice(0,32),
      info:labelYears(group.info,display,options.now,options.zone), photos:display, themeOverride};
    chapters.push(chapter);
    lastKind = kind;
    const duration = display.length * NORMAL_PHOTO_MS;
    elapsedMs += duration;
    if (kind === 'new') cadence = {elapsedMs:duration,interveningChapters:0};
    else if (cadence) cadence = {elapsedMs:cadence.elapsedMs + duration,interveningChapters:cadence.interveningChapters + 1};
    chaptersSinceStory = kind === 'album_story' ? 0 : Math.min(chaptersSinceStory + 1,STORY_GAP_CHAPTERS);
    options.onChapter?.(chapter,{day,lastKind,cadence,elapsedMs,featureAt:{...featureAt},nextRotation,mixRemaining,lastAlbum,storyAt,chaptersSinceStory,lastTrip,lastBirthday});
    recent = [...new Set([...display.map(x => x.id), ...recent])].slice(0,RECENT_SHOWN);
  }
  return {chapters, empty:false, ...(edge === null ? {} : {until:new Date(edge).toISOString()})};
}
