import { t, yearsAgoLabel } from '@frame/shared/i18n';
import type { ChapterInfo, FramePhoto } from '@frame/shared';

export const NEW_MS = 24 * 60 * 60 * 1000;
export const seededFirstSeen = (now: number, initial: boolean) => initial ? now - NEW_MS : now;
export const isNew = (first: number, now: number) => first <= now && first > now - NEW_MS;
export interface CandidatePhoto { photo: FramePhoto; theme: string | null; favorite: boolean }
export interface Candidate { info: ChapterInfo; photos: CandidatePhoto[]; weight: number }
export function localClock(now: number, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23'}).formatToParts(now).map(p => [p.type, p.value]));
  return {year: Number(parts.year), monthDay: `${parts.month}-${parts.day}`, hour: Number(parts.hour), day: `${parts.year}-${parts.month}-${parts.day}`};
}
const info = (kind: ChapterInfo['kind']): ChapterInfo => ({kind, title: null, subtitle: null, occasion: null, yearsAgo: [], person: null, uploader: null, album: null, yearRange: null});
export function collections(photos: CandidatePhoto[], now: number, zone: string): Candidate[] {
  const clock = localClock(now, zone);
  const morning = clock.hour < 12;
  const uploaders = new Map<string | null, CandidatePhoto[]>();
  for (const x of photos) if (x.photo.isNew) {
    const key = x.photo.uploader?.id ?? null, items = uploaders.get(key) ?? [];
    items.push(x); uploaders.set(key, items);
  }
  const days = photos.filter(({photo: p}) => p.takenAt?.slice(5, 10) === clock.monthDay && Number(p.takenAt.slice(0, 4)) < clock.year);
  return [
    ...[...uploaders.values()].map((group): Candidate => {
      const uploader = group[0]!.photo.uploader;
      return {info: {...info('new'), uploader, title: uploader ? t('chapter.newFrom', {name: uploader.name}) : t('chapter.new')}, photos: group, weight: morning ? 140 : 84};
    }),
    ...(days.length ? [{info: {...info('on_this_day'), title: t('chapter.onThisDay')}, photos: days, weight: morning ? 85 : 40}] : []),
    ...mixGroups(photos, morning ? 18 : 44),
  ];
}
function mixGroups(photos: CandidatePhoto[], weight: number): Candidate[] {
  const groups = new Map<string | null, CandidatePhoto[]>();
  for (const photo of photos) {
    const theme = photo.theme, group = groups.get(theme) ?? [];
    group.push(photo); groups.set(theme, group);
  }
  return [...groups.values()].map(group => ({info: info('mix'), photos: group, weight: weight * group.length / photos.length}));
}
export function labelYears(chapter: ChapterInfo, selected: FramePhoto[], now: number, zone: string): ChapterInfo {
  if (chapter.kind !== 'on_this_day') return chapter;
  const clock = localClock(now, zone);
  const yearsAgo = [...new Set(selected.filter(p => p.takenAt?.slice(5, 10) === clock.monthDay && Number(p.takenAt.slice(0, 4)) < clock.year).map(p => clock.year - Number(p.takenAt!.slice(0, 4))))].sort((a,b) => a-b);
  return {...chapter, yearsAgo, subtitle: yearsAgo.length === 1 ? yearsAgoLabel(yearsAgo[0]!) : null};
}
