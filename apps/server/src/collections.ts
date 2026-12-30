import { t, yearsAgoLabel } from '@frame/shared/i18n';
import type { Birthday, ChapterInfo, FramePhoto } from '@frame/shared';

const HOUR_MS = 3_600_000, DAY_MS = 24 * HOUR_MS;
export const NEW_MS = DAY_MS;
export const DEFAULT_VINTAGE_YEAR = 2000;
export const isNew = (first: number, now: number, initial = false) => !initial && first <= now && first > now - NEW_MS;
export interface CollectionAlbum { id: string; name: string; description: string; updatedAt: number; theme: string | null }
export interface CandidatePhoto {
  photo: FramePhoto; theme: string | null; favorite: boolean;
  albums?: readonly CollectionAlbum[];
  capture?: { duplicateId?: string | null; stackId?: string; device?: string; time?: number };
  gps?: {latitude: number; longitude: number};
}
export interface Candidate { info: ChapterInfo; photos: CandidatePhoto[]; weight: number; album?: CollectionAlbum }
export interface CollectionOptions { birthdays?: readonly Birthday[]; vintageBeforeYear?: number; includedAlbumCount?: number }
export function localClock(now: number, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23'}).formatToParts(now).map(p => [p.type, p.value]));
  return {year: Number(parts.year), monthDay: `${parts.month}-${parts.day}`, hour: Number(parts.hour), day: `${parts.year}-${parts.month}-${parts.day}`};
}
const info = (kind: ChapterInfo['kind']): ChapterInfo => ({kind, title: null, subtitle: null, occasion: null, yearsAgo: [], person: null, uploader: null, album: null, yearRange: null});
const candidate = (chapter: ChapterInfo, photos: CandidatePhoto[]): Candidate[] => photos.length ? [{info:chapter, photos, weight:1}] : [];
const normalize = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'').replaceAll('ø','o').replaceAll('æ','ae');
const words = (text: string) => normalize(text).match(/[\p{L}\p{N}]+/gu) ?? [];
const containsWords = (text: string, phrase: string[]) => phrase.length > 0 && words(text).some((_, i, tokens) => phrase.every((word,j) => tokens[i+j] === word));
const takenYear = (x: CandidatePhoto) => Number(x.photo.takenAt?.slice(0,4));
const calendar = (day: string) => Date.parse(`${day}T00:00:00Z`);
const albumLabel = ({id,name}: CollectionAlbum) => ({id,name});
export const takenTime = ({photo}: CandidatePhoto) => photo.takenAt ? Date.parse(`${photo.takenAt}Z`) : NaN;
export function byTaken(a: CandidatePhoto, b: CandidatePhoto) {
  const date = (x: CandidatePhoto) => { const time = takenTime(x); return Number.isFinite(time) ? time : Infinity; };
  return date(a) - date(b) || a.photo.id.localeCompare(b.photo.id);
}
function anniversary(year: number, monthDay: string) {
  const yyyy = String(year).padStart(4,'0');
  const nominal = calendar(`${yyyy}-${monthDay}`);
  // Date.parse rolls 29 Feb forward in non-leap years; observe it on 28 Feb instead.
  return monthDay === '02-29' && new Date(nominal).getUTCMonth() !== 1 ? nominal - DAY_MS : nominal;
}
function birthdayGroups(photos: CandidatePhoto[], clock: ReturnType<typeof localClock>, birthdays: readonly Birthday[]): Candidate[] {
  const today = calendar(clock.day);
  return [...birthdays].sort((a,b) => a.id.localeCompare(b.id)).flatMap(({id,name,date}) => {
    const birthYear = Number(date.slice(0,4)), day = date.slice(5);
    const year = [clock.year,clock.year+1].find(y => {
      const ahead = anniversary(y,day) - today;
      return y >= birthYear && ahead >= 0 && ahead <= 3 * DAY_MS;
    });
    if (year === undefined) return [];
    const nameWords = words(name);
    const albumMatches = new Map<string, boolean>();
    const associated = (x: CandidatePhoto) => x.photo.people.some(p => containsWords(p.name, nameWords)) || x.albums?.some(a => {
      let matches = albumMatches.get(a.id);
      if (matches === undefined) {
        matches = [a.name,a.description].some(text => containsWords(text,nameWords) || /bursdag|fodselsdag/.test(normalize(text)));
        albumMatches.set(a.id,matches);
      }
      return matches;
    });
    const matches = photos.filter(x => {
      if (associated(x)) return true;
      const photoYear = takenYear(x), takenDay = calendar(x.photo.takenAt?.slice(0,10) ?? '');
      return photoYear < year && [photoYear-1, photoYear, photoYear+1].some(y => y < year && Math.abs(takenDay - anniversary(y,day)) <= DAY_MS);
    });
    return candidate({...info('birthday'), occasion:'birthday', person:{id,name},
      title: birthYear > 0 && year > birthYear ? t('chapter.birthdayAge',{name,age:year-birthYear}) : t('chapter.birthday',{name})}, matches);
  });
}
/** 27 December through 3 January: the days before, and the ones when photos from the night itself are shared. */
const newYearSeason = (monthDay: string) => monthDay >= '12-27' || monthDay <= '01-03';
const NEW_YEAR_ALBUMS = ['nyttar','nyttarsaftan','nyttarsaften','nyttarsfest','nyttarskveld'];
/** Taken on 31 December or 1 January of any year, or in a New Year album. */
export function isNewYearPhoto(x: CandidatePhoto): boolean {
  const day = x.photo.takenAt?.slice(5,10);
  return day === '12-31' || day === '01-01' || !!x.albums?.some(a => words(a.name).some(w => NEW_YEAR_ALBUMS.includes(w)));
}
type Clock = ReturnType<typeof localClock>;
/** New Year's night (decision 0024): from 23:00 on 31 December to 02:00, frame time. */
export const isNewYearNight = ({monthDay,hour}: Pick<Clock,'monthDay' | 'hour'>) => (monthDay === '12-31' && hour === 23) || (monthDay === '01-01' && hour < 2);
/** When New Year's night next starts or ends, if that is less than a day away. */
export function newYearNightEdge(now: number, zone: string): number | null {
  const {monthDay} = localClock(now,zone);
  if (monthDay !== '12-30' && monthDay !== '12-31' && monthDay !== '01-01') return null;
  const on = isNewYearNight(localClock(now,zone)), step = HOUR_MS / 4;
  for (let at = (Math.floor(now / step) + 1) * step; at <= now + DAY_MS; at += step) if (isNewYearNight(localClock(at,zone)) !== on) return at;
  return null;
}
function occasionGroups(photos: CandidatePhoto[], clock: ReturnType<typeof localClock>): Candidate[] {
  const {monthDay,year} = clock;
  if (monthDay >= '12-01' && monthDay <= '12-26') return candidate({...info('occasion'), occasion:'christmas', title:t('chapter.christmas')}, photos.filter(x => {
    const day = x.photo.takenAt?.slice(5,10) ?? '';
    return (takenYear(x) < year && day >= '12-20' && day <= '12-31') || x.albums?.some(a => words(a.name).some(w => ['jul','julaftan','julaften'].includes(w)));
  }));
  if (newYearSeason(monthDay)) return candidate({...info('occasion'), occasion:'new_year', title:t('chapter.newYear')}, photos.filter(isNewYearPhoto));
  if (monthDay >= '05-14' && monthDay <= '05-17') return candidate({...info('occasion'), occasion:'constitution_day', title:t('chapter.constitutionDay')}, photos.filter(x =>
    x.photo.takenAt?.slice(5,10) === '05-17' || x.albums?.some(a => containsWords(a.name,['17','mai']) || words(a.name).some(w => ['syttande','nasjonaldag'].includes(w)))));
  return [];
}

const TRIP_MIN = 6, TRIP_GAP = 36 * HOUR_MS, TRIP_SPAN = 21 * DAY_MS;
const months = new Intl.DateTimeFormat('nn-NO',{month:'long',timeZone:'UTC'});
const gpsCell = (x: CandidatePhoto) => {
  if (!x.gps) return null;
  const {latitude, longitude} = x.gps;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return `${Math.floor(latitude * 10)},${Math.floor(longitude * 10)}`;
};
function tripGroups(photos: CandidatePhoto[], albums: {album: CollectionAlbum; photos: CandidatePhoto[]}[]) {
  const placed = photos.map(x => ({x, city:normalize(x.photo.place?.city?.trim() ?? ''), country:normalize(x.photo.place?.country?.trim() ?? ''), cell:gpsCell(x)}));
  const countries = new Map<string, Set<string>>();
  for (const {city,country} of placed) if (city && country) {
    const known = countries.get(city) ?? new Set<string>();
    known.add(country); countries.set(city,known);
  }
  const locations = placed.map(p => {
    const known = countries.get(p.city);
    const country = p.country || (known?.size === 1 ? [...known][0]! : '');
    return {...p,country,key:p.city ? `city:${p.city}:${country}` : p.cell ? `gps:${p.cell}` : country ? `country:${country}` : null};
  });
  const counts = new Map<string, number>();
  for (const p of locations) if (p.city) counts.set(p.key!, (counts.get(p.key!) ?? 0) + 1);
  const home = [...counts].sort(([a,n],[b,m]) => m-n || a.localeCompare(b))[0]?.[0];
  const homeCells = new Set(locations.filter(p => p.key === home).map(p => p.cell));
  const homeCountry = locations.find(p => p.key === home)?.country;
  const clusters = new Map<string, Candidate>();
  const add = (members: CandidatePhoto[], album?: CollectionAlbum) => {
    if (members.length < TRIP_MIN) return;
    const first = takenTime(members[0]!), last = new Date(first);
    const label = members[0]!.photo.place?.city?.trim() || members[0]!.photo.place?.country?.trim();
    const monthYear = `${months.format(first)} ${last.getUTCFullYear()}`;
    const key = members.map(x => x.photo.id).join(',');
    if (!clusters.has(key)) clusters.set(key, {info:{...info('trip'), title:album?.name ?? (label ? `${label}, ${monthYear}` : t('chapter.trip',{date:monthYear})),
      album:album ? albumLabel(album) : null}, photos:members, weight:1, album});
  };
  // A named album is explicit trip evidence if its entire dated story fits one trip.
  for (const {album,photos: members} of albums) {
    const dated = members.filter(x => Number.isFinite(takenTime(x)));
    if (album.name.trim() && dated.length && takenTime(dated.at(-1)!) - takenTime(dated[0]!) <= TRIP_SPAN &&
        dated.every((x,i) => i === 0 || takenTime(x) - takenTime(dated[i-1]!) <= TRIP_GAP)) add(dated,album);
  }
  if (home) {
    let group: CandidatePhoto[] = [], key: string | null = null;
    const dated = locations.filter(p => p.key && Number.isFinite(takenTime(p.x))).sort((a,b) => byTaken(a.x,b.x));
    for (const p of dated) {
      const time = takenTime(p.x);
      if (group.length && (key !== p.key || time - takenTime(group.at(-1)!) > TRIP_GAP || time - takenTime(group[0]!) > TRIP_SPAN)) {
        add(group); group = [];
      }
      key = p.key;
      if (key !== home && !(!p.city && p.cell && homeCells.has(p.cell)) && !(!p.city && !p.cell && p.country === homeCountry)) group.push(p.x);
    }
    add(group);
  }
  return [...clusters.values()];
}

function storySubtitle(album: CollectionAlbum, members: CandidatePhoto[]) {
  const line = album.description.split(/\r?\n/,1)[0]?.trim();
  if (line) return line;
  const dated = members.filter(x => Number.isFinite(takenTime(x)));
  if (!dated.length) return t('chapter.fromAlbum');
  const first = takenYear(dated[0]!), last = takenYear(dated.at(-1)!);
  return first === last ? String(first) : `${first}–${last}`;
}

export function collections(photos: CandidatePhoto[], now: number, zone: string, options: CollectionOptions = {}): Candidate[] {
  const clock = localClock(now, zone);
  const morning = clock.hour < 12;
  const uploaders = new Map<string, {festive: boolean; photos: CandidatePhoto[]}>();
  const byAlbum = new Map<string, {album: CollectionAlbum; photos: CandidatePhoto[]}>();
  for (const x of photos) {
    if (x.photo.isNew) {
      // Around New Year, new photos from that night get a chapter (and so a theme) of their own.
      const festive = newYearSeason(clock.monthDay) && isNewYearPhoto(x);
      const key = `${festive}:${x.photo.uploader?.id ?? ''}`, group = uploaders.get(key) ?? {festive, photos:[]};
      group.photos.push(x); uploaders.set(key, group);
    }
    for (const album of x.albums ?? []) {
      let group = byAlbum.get(album.id);
      if (!group) byAlbum.set(album.id, group = {album, photos:[]});
      group.photos.push(x);
    }
  }
  const albums = [...byAlbum.values()].sort((a,b) => b.album.updatedAt - a.album.updatedAt || a.album.id.localeCompare(b.album.id));
  for (const {photos: members} of albums) members.sort(byTaken);
  const days = photos.filter(({photo: p}) => p.takenAt?.slice(5, 10) === clock.monthDay && Number(p.takenAt.slice(0, 4)) < clock.year);
  const vintage = photos.filter(x => Number.isFinite(takenTime(x)) && takenYear(x) < (options.vintageBeforeYear ?? DEFAULT_VINTAGE_YEAR)).sort(byTaken);
  return [
    ...[...uploaders.values()].map(({festive,photos: group}): Candidate => {
      const uploader = group[0]!.photo.uploader;
      return {info: {...info('new'), occasion:festive ? 'new_year' : null, uploader, title: uploader ? t('chapter.newFrom', {name: uploader.name}) : t('chapter.new')}, photos: group, weight: morning ? 140 : 84};
    }),
    ...birthdayGroups(photos, clock, options.birthdays ?? []),
    ...occasionGroups(photos, clock),
    ...candidate({...info('on_this_day'), occasion:clock.monthDay === '12-31' || clock.monthDay === '01-01' ? 'new_year' : null, title:t('chapter.onThisDay')}, days),
    ...albums.filter(g => g.photos.length >= 4 && ((options.includedAlbumCount ?? albums.length) >= 2 || g.photos.length < photos.length))
      .map(({album,photos: members}): Candidate => ({album, photos:members, weight:1,
        info:{...info('album_story'), album:albumLabel(album), title:album.name, subtitle:storySubtitle(album,members)}})),
    ...tripGroups(photos, albums),
    ...candidate({...info('vintage'), title:t('chapter.vintage')}, vintage),
    ...mixGroups(photos),
  ];
}
function mixGroups(photos: CandidatePhoto[]): Candidate[] {
  const groups = new Map<string | null, CandidatePhoto[]>();
  for (const photo of photos) {
    const theme = photo.theme, group = groups.get(theme) ?? [];
    group.push(photo); groups.set(theme, group);
  }
  return [...groups.values()].map(group => ({info: info('mix'), photos: group, weight: group.length}));
}
export function labelYears(chapter: ChapterInfo, selected: FramePhoto[], now: number, zone: string): ChapterInfo {
  if (chapter.kind === 'vintage') return {...chapter, yearRange:[Number(selected[0]!.takenAt!.slice(0,4)), Number(selected.at(-1)!.takenAt!.slice(0,4))]};
  if (chapter.kind !== 'on_this_day') return chapter;
  const clock = localClock(now, zone);
  const yearsAgo = [...new Set(selected.map(p => clock.year - Number(p.takenAt!.slice(0, 4))))].sort((a,b) => a-b);
  return {...chapter, yearsAgo, subtitle: yearsAgo.length === 1 ? yearsAgoLabel(yearsAgo[0]!) : null};
}
