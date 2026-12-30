import { describe, expect, it } from 'vitest';
import type { Birthday, CollectionKind, FramePhoto } from '@frame/shared';
import { collections, type CandidatePhoto, type CollectionAlbum, type CollectionOptions } from '../src/collections.js';
import { RECENT_SHOWN, schedule, type ScheduleState } from '../src/scheduler.js';
import { readConfig } from '../src/config.js';

const zone = 'Europe/Oslo';
const date = (value: string) => Date.parse(value);
const clock = date('2026-12-23T23:05:00Z');
const album = (id: string, name: string, description = '', updatedAt = 0, theme: string | null = null): CollectionAlbum => ({id,name,description,updatedAt,theme});
const photo = (id: string, takenAt: string | null, extras: Partial<FramePhoto> = {}, meta: Omit<Partial<CandidatePhoto>,'photo'> = {}): CandidatePhoto => ({
  favorite:false,theme:null,...meta,photo:{id,src:`/p/${id}`,width:400,height:300,takenAt,thumbhash:null,albumId:'primary',albumName:'Primary',activityEnabled:true,
    uploader:null,people:[],place:null,isNew:false,focus:null,...extras},
});
const ids = (values: CandidatePhoto[]) => values.map(x => x.photo.id);
const group = (kind: CollectionKind, photos: CandidatePhoto[], now = clock, options?: CollectionOptions, timeZone = zone) => collections(photos,now,timeZone,options).filter(x => x.info.kind === kind);
const options = {now:clock,zone,seed:'collections',count:20,recent:[] as string[]};
const birthday: Birthday = {id:'registered',name:'Åse Øst',date:'2005-12-24'};
const timed = (prefix: string, count: number, start: string, stepHours: number, city: string | null, albums?: CollectionAlbum[], country = 'Noreg') => Array.from({length:count},(_,i) =>
  photo(`${prefix}${i}`,new Date(date(start) + stepHours*i*3_600_000).toISOString().slice(0,-1),{place:city ? {city,country} : null},{albums}));
const fillers = (n: number) => timed('mix',n,'2010-01-01T00:00:00Z',24,null);

describe('birthday', () => {
  it('matches earlier years ±1 day, full normalized names in any album, birthday keywords, and owner-visible people', () => {
    const photos = [
      photo('before','2020-12-23T09:00:00'),photo('on','2005-12-24T23:30:00'),photo('after','2021-12-25T07:00:00'),
      photo('too-early','2020-12-22T09:00:00'),photo('too-late','2021-12-26T07:00:00'),photo('this-year','2026-12-24T09:00:00'),
      photo('accent',null,{}, {albums:[album('primary','Primary'),album('secondary','Feiringar','Her kjem ASE ÖST!')]}),
      photo('suffix',null,{}, {albums:[album('bad','Åse Østvik')]}),photo('prefix',null,{}, {albums:[album('bad2','Måse Øst')]}),
      photo('keyword',null,{}, {albums:[album('party','Familie','Ein fødselsdagsfest')]}),
      photo('keyword2',null,{}, {albums:[album('party2','Bursdagselskap')]}),
      photo('owner-face',null,{people:[{id:'immich-person',name:'Bestemor ÅSE Øst'}]}),
      photo('absent-face',null),
    ];
    const matches = group('birthday', photos, clock,{birthdays:[birthday]});
    expect(matches[0]?.info).toMatchObject({title:'Åse Øst fyller 21',occasion:'birthday',person:{id:'registered',name:'Åse Øst'}});
    expect(ids(matches[0]!.photos)).toEqual(['before','on','after','accent','keyword','keyword2','owner-face']);
    expect(group('birthday',photos)).toEqual([]);
  });
  it.each([
    ['2026-12-20T22:59:59Z',0],['2026-12-20T23:00:00Z',1],['2026-12-24T22:59:59Z',1],['2026-12-24T23:00:00Z',0],
  ])('uses the frame-local inclusive window at %s', (at,n) => {
    expect(group('birthday',[photo('x','2021-12-24T12:00:00')],date(at),{birthdays:[birthday]})).toHaveLength(n);
  });
  it('crosses New Year without matching the current anniversary, and observes Feb 29 on Feb 28 in non-leap years', () => {
    const newYear = {id:'ny',name:'Nyttår',date:'2000-01-01'};
    const ps = [photo('prior-eve','2024-12-31T12:00:00'),photo('prior-day','2025-01-01T12:00:00'),photo('same-eve','2026-12-31T12:00:00')];
    expect(group('birthday',ps,date('2026-12-30T12:00:00Z'),{birthdays:[newYear]})[0]?.info.title).toBe('Nyttår fyller 27');
    expect(ids(group('birthday',ps,date('2026-12-30T12:00:00Z'),{birthdays:[newYear]})[0]!.photos)).toEqual(['prior-eve','prior-day']);
    const leap = {id:'leap',name:'Lea',date:'2004-02-29'};
    const ls = [photo('leap','2024-03-01T12:00:00'),photo('not-leap','2025-02-27T12:00:00'),photo('too-early','2024-02-27T12:00:00')];
    expect(ids(group('birthday',ls,date('2027-02-28T12:00:00Z'),{birthdays:[leap]})[0]!.photos)).toEqual(['leap','not-leap']);
    expect(group('birthday',ls,date('2027-03-01T12:00:00Z'),{birthdays:[leap]})).toEqual([]);
  });
});

describe('New Year’s night (decision 0024)', () => {
  const zone = 'Europe/Oslo';
  const plain = Array.from({length:30},(_,i) => photo(`p${i}`,`2020-06-${String(1+i%28).padStart(2,'0')}T1${i%10}:00:00`));
  const party = Array.from({length:7},(_,i) => photo(`n${i}`,`${2018+i}-12-31T2${i%4}:00:00`,{}, {theme:'kino'}));
  const run = (photos: CandidatePhoto[], at: string, count = 12) => schedule(photos,{now:date(at),zone,seed:'s',count,recent:[]});
  it.each([
    ['2026-12-31T21:59:59Z',false,'2026-12-31T22:00:00.000Z'],
    ['2026-12-31T22:00:00Z',true,'2027-01-01T01:00:00.000Z'],
    ['2026-12-31T23:30:00Z',true,'2027-01-01T01:00:00.000Z'],
    ['2027-01-01T00:59:59Z',true,'2027-01-01T01:00:00.000Z'],
    ['2027-01-01T01:00:00Z',false,undefined],
    ['2026-12-29T12:00:00Z',false,undefined],
  ])('at %s: takeover %s, until %s', (at,on,until) => {
    const page = run([...plain,...party],at);
    expect(page.chapters).toHaveLength(12);
    expect(page.until).toBe(until);
    const only = page.chapters.every(c => c.themeOverride === 'nyttar' && c.info.occasion === 'new_year' && c.photos.every(p => p.id.startsWith('n')));
    expect(only).toBe(on);
  });
  it('leaves a frame without New Year photos alone', () => {
    const page = run(plain,'2026-12-31T23:30:00Z');
    expect(page.until).toBeUndefined();
    expect(page.chapters.every(c => c.themeOverride === null && c.photos.length > 0)).toBe(true);
  });
  it('keeps going with a single photo', () => {
    const page = run([...plain,party[0]!],'2026-12-31T23:30:00Z',5);
    expect(page.chapters.map(c => c.photos.map(p => p.id))).toEqual(Array(5).fill(['n0']));
  });
});

describe('occasions', () => {
  const photos = [
    photo('dec20','2025-12-20T09:00:00'),photo('dec31','2025-12-31T09:00:00'),photo('dec19','2025-12-19T09:00:00'),photo('current','2026-12-20T09:00:00'),
    photo('jul',null,{},{albums:[album('x','«JUL 2019»')]}),photo('julaftan',null,{},{albums:[album('y','Julaftan i stova')]}),photo('julaften',null,{},{albums:[album('z','Julaften')]}),
    photo('juli',null,{},{albums:[album('no','Juli 2019','God jul')]}),photo('may17','2027-05-17T09:00:00'),photo('may16','2026-05-16T09:00:00'),
    photo('17mai',null,{},{albums:[album('mai','17. mai')]}),photo('syttande',null,{},{albums:[album('17','På syttande')]}),photo('nasjonal',null,{},{albums:[album('dag','NASJONALDAG')]}),
    photo('117mai',null,{},{albums:[album('no2','117. mai')]}),
  ];
  it('celebrates New Year from 27 December through 3 January, the night itself included', () => {
    const ps = [
      photo('eve25','2025-12-31T22:00:00'),photo('day26','2026-01-01T00:20:00'),photo('dec30','2025-12-30T12:00:00'),photo('jan2','2026-01-02T12:00:00'),
      photo('eve26','2026-12-31T21:00:00'),photo('day27','2027-01-01T00:20:00'),
      photo('album',null,{}, {albums:[album('n','Nyttårsaften 2024')]}),photo('other',null,{}, {albums:[album('n2','Nytt år, nytt kjøken')]}),
    ];
    for (const [at,on] of [['2026-12-26T22:59:59Z',false],['2026-12-26T23:00:00Z',true],['2027-01-03T22:59:59Z',true],['2027-01-03T23:00:00Z',false]] as const) {
      const gs = group('occasion',ps,date(at)).filter(g => g.info.occasion === 'new_year');
      expect(gs).toHaveLength(on ? 1 : 0);
      if (on) expect(ids(gs[0]!.photos)).toEqual(['eve25','day26','eve26','day27','album']);
    }
  });
  it('gives newly shared New Year photos a chapter of their own, only in the season', () => {
    const ps = [photo('party','2026-12-31T23:30:00',{isNew:true}),photo('cat','2026-12-28T10:00:00',{isNew:true})];
    const of = (at: string) => group('new',ps,date(at)).map(g => [g.info.occasion,ids(g.photos)]);
    expect(of('2027-01-02T12:00:00Z')).toEqual([['new_year',['party']],[null,['cat']]]);
    expect(of('2027-01-04T12:00:00Z')).toEqual([[null,['party','cat']]]);
  });
  it.each([
    ['2026-11-30T22:59:59Z',null],['2026-11-30T23:00:00Z','christmas'],['2026-12-26T22:59:59Z','christmas'],['2026-12-26T23:00:00Z','new_year'],
    ['2027-05-13T21:59:59Z',null],['2027-05-13T22:00:00Z','constitution_day'],['2027-05-17T21:59:59Z','constitution_day'],['2027-05-17T22:00:00Z',null],
  ])('applies exact frame-zone windows and member rules at %s', (at, occasion) => {
    const gs = group('occasion',photos,date(at));
    if (!occasion) { expect(gs).toEqual([]); return; }
    expect(gs[0]?.info.occasion).toBe(occasion);
    expect(ids(gs[0]!.photos)).toEqual(occasion === 'new_year' ? ['dec31'] : occasion === 'christmas' ? ['dec20','dec31','jul','julaftan','julaften'] : ['may17','17mai','syttande','nasjonal']);
  });
});

describe('trips, album stories, and vintage', () => {
  const home = timed('home',40,'2015-01-01T12:00:00Z',24,'Oslo');
  it('uses a dominant city and honors exact 36 h gaps, place changes, and the six-photo minimum', () => {
    const bergen = timed('away',6,'2020-07-01T12:00:00Z',36,'Bergen');
    const split = timed('split',6,'2021-07-01T12:00:00Z',36.01,'Bergen');
    const changed = [...timed('place',3,'2022-07-01T12:00:00Z',12,'Bergen'),...timed('different',3,'2022-07-03T12:00:00Z',12,'Voss')];
    const sameCityDifferentCountry = timed('other-country',6,'2023-07-01T12:00:00Z',12,'Oslo',undefined,'USA');
    const gs = group('trip',[...home,...bergen,...split,...changed,...sameCityDifferentCountry]);
    expect(gs.map(x => ids(x.photos))).toEqual([ids(bergen),ids(sameCityDifferentCountry)]);
    expect(gs[0]?.info.title).toBe('Bergen, juli 2020');
    expect(group('trip',bergen)).toEqual([]); // No evidence of an away location.
  });
  it('accepts a 21-day span, splits a longer chain, and recognizes a compact named album without EXIF', () => {
    const named = album('t','Hyttetur');
    const compact = timed('named',6,'2019-04-01T12:00:00Z',24,null,[named]);
    const exact = timed('exact',15,'2020-07-01T12:00:00Z',36,'Bergen');
    const longer = timed('long',20,'2021-07-01T12:00:00Z',36,'Bergen');
    const gs = group('trip',[...home,...compact,...exact,...longer]);
    expect(gs.map(g => [g.info.title,g.photos.length])).toEqual([['Hyttetur',6],['Bergen, juli 2020',15],['Bergen, juli 2021',15]]);
    expect(gs[0]?.info.album).toEqual({id:'t',name:'Hyttetur'});
    expect(group('trip',timed('long-album',16,'2020-07-01T12:00:00Z',36,null,[named]))).toEqual([]);
  });
  it('uses GPS and country fallbacks but avoids GPS cells and country known to be home', () => {
    const gps = (ps: CandidatePhoto[], latitude: number, longitude: number) => ps.map(p => ({...p,gps:{latitude,longitude}}));
    const gpsOnly = gps(timed('gps',6,'2020-07-01T12:00:00Z',24,null),60.39,5.32);
    const atHome = gps(timed('same',6,'2021-07-01T12:00:00Z',24,null),59.91,10.76);
    const countries = timed('country',6,'2022-07-01T12:00:00Z',24,null).map(p => ({...p,photo:{...p.photo,place:{city:null,country:'Sverige'}}}));
    const homeOnly = countries.map((p,i) => ({...p,photo:{...p.photo,takenAt:`2023-07-0${i+1}T12:00:00`,id:`home:${p.photo.id}`,place:{city:null,country:'Noreg'}}}));
    const gs = group('trip',[...gps(home,59.9,10.75),...gpsOnly,...atHome,...countries,...homeOnly]);
    expect(gs.map(g => g.info.title)).toEqual(['På tur · juli 2020','Sverige, juli 2022']);
    expect(ids(gs[0]!.photos)).toEqual(ids(gpsOnly));
  });
  it('orders album stories by update, preserves the description first line and album theme, and samples across dates', () => {
    const older = album('old','Gamalt album','',1), newer = album('newer','Nytt album',' Første linje \r\nAndre linje',5,'kino');
    const recent = timed('newer',25,'2020-01-01T12:00:00Z',48,null,[newer]);
    const old = timed('older',22,'2015-01-01T12:00:00Z',48,null,[older]);
    const tiny = timed('tiny',3,'2012-01-01T12:00:00Z',12,null,[album('tiny','Tiny','',10)]);
    const all = [...old,...recent,...tiny,...fillers(80)].reverse();
    expect(group('album_story',all).map(g => g.info.title)).toEqual(['Nytt album','Gamalt album']);
    const story = schedule(all,options).chapters.filter(c => c.info.kind === 'album_story');
    expect(story.slice(0,2).map(c => c.info.title)).toEqual(['Nytt album','Gamalt album']);
    expect(story[0]).toMatchObject({themeOverride:'kino',info:{subtitle:'Første linje',album:{id:'newer',name:'Nytt album'}}});
    const first = story[0]!.photos;
    expect(first.length).toBeGreaterThanOrEqual(4); expect(first.length).toBeLessThanOrEqual(12);
    expect(first.map(p => p.takenAt)).toEqual(first.map(p => p.takenAt).sort());
    expect([first[0]?.id,first.at(-1)?.id]).toEqual(['newer0','newer24']);
    const rejected = schedule(all,{...options,count:1,recent:ids(recent.slice(0,22))});
    expect(rejected.chapters[0]?.info.title).toBe('Gamalt album');
  });
  it('uses a strict configurable vintage cutoff and actual photo year range without padding', () => {
    const all = [photo('1999','1999-12-31T12:00:00'),photo('2000','2000-01-01T12:00:00'),photo('1970','1970-07-01T12:00:00'),photo('none',null)];
    expect(ids(group('vintage',all)[0]!.photos)).toEqual(['1970','1999']);
    expect(ids(group('vintage',all,clock,{vintageBeforeYear:2001})[0]!.photos)).toEqual(['1970','1999','2000']);
    const chapter = schedule(all,{...options,now:date('2026-07-03T12:00:00Z'),count:1}).chapters[0]!;
    expect(chapter.info).toMatchObject({kind:'vintage',yearRange:[1970,1999]});
    expect(chapter.photos.map(p => p.id)).toEqual(['1970','1999']);
    expect(readConfig({NODE_ENV:'development',VINTAGE_BEFORE_YEAR:'1995'}).vintageBeforeYear).toBe(1995);
    expect(() => readConfig({NODE_ENV:'development',VINTAGE_BEFORE_YEAR:'1995.5'})).toThrow('VINTAGE_BEFORE_YEAR');
  });
});

describe('story cadence and normal-day mix', () => {
  const normal = {...options,now:date('2026-10-01T12:00:00Z')};
  const a = album('a','Sommaralbum','Dei lange dagane',2), b = album('b','Andre album','',1);
  const oneAlbum = timed('a',60,'2018-01-01T12:00:00Z',48,null,[a]);
  const twoAlbums = [...oneAlbum,...timed('b',60,'2019-01-01T12:00:00Z',48,null,[b])];
  it('does not dress up the only source as a story, but permits a secondary source', () => {
    expect(group('album_story',oneAlbum,normal.now)).toEqual([]);
    expect(schedule(oneAlbum,normal).chapters.map(c => c.info.kind)).toEqual(Array(normal.count).fill('mix'));
    expect(schedule([...oneAlbum,...fillers(20)],{...normal,count:1}).chapters[0]?.info.kind).toBe('album_story');
    expect(schedule(oneAlbum,{...normal,includedAlbumCount:2,count:1}).chapters[0]?.info.kind).toBe('album_story');
  });
  it('spaces different albums by four intervening chapters and each album by three estimated hours', () => {
    const appearances: {id:string; index:number; time:number}[] = [];
    let elapsed = 0, index = 0;
    schedule(twoAlbums,{...normal,count:480,onChapter(c) {
      if (c.info.kind === 'album_story') appearances.push({id:c.info.album!.id,index,time:elapsed});
      elapsed += 9_000 * c.photos.length;
      index++;
    }});
    expect(appearances.slice(0,2).map(({id,index}) => [id,index])).toEqual([['a',0],['b',5]]);
    const lastByAlbum = new Map<string, number>();
    for (const [i,s] of appearances.entries()) {
      if (i) expect(s.index - appearances[i-1]!.index).toBeGreaterThanOrEqual(5);
      const last = lastByAlbum.get(s.id);
      if (last !== undefined) expect(s.time - last).toBeGreaterThanOrEqual(3 * 3_600_000);
      lastByAlbum.set(s.id,s.time);
    }
    for (const id of ['a','b']) expect(appearances.filter(s => s.id === id).length).toBeGreaterThan(1);
  });
  it('carries story gaps and cooldowns through pagination and local midnight', () => {
    let state!: ScheduleState;
    const first = schedule(twoAlbums,{...normal,count:1,onChapter:(_,next) => {state = next;}}).chapters[0]!;
    const later = {...normal,now:date('2026-10-02T00:00:00+02:00'),after:first.id,count:5,state};
    const chapters = schedule(twoAlbums,later).chapters;
    expect(chapters.map(c => c.info.kind)).toEqual(['mix','mix','mix','mix','album_story']);
    expect(chapters[4]?.info).toMatchObject({album:{id:'b'},subtitle:'2019'});
    const oneOff = {...later,count:1,includedAlbumCount:2}; // Only one story-eligible album.
    const ready: ScheduleState = {...state,lastKind:'mix',mixRemaining:0,chaptersSinceStory:4,elapsedMs:3 * 3_600_000};
    expect(schedule(oneAlbum,{...oneOff,state:{...ready,elapsedMs:ready.elapsedMs-1}}).chapters[0]?.info.kind).toBe('mix');
    expect(schedule(oneAlbum,{...oneOff,state:ready}).chapters[0]?.info.kind).toBe('album_story');
  });
  it('keeps 60–70% of normal chapters in mix when there are alternatives', () => {
    const trip = timed('trip',14,'2019-03-02T12:00:00Z',12,null,[album('trip','Turen')]);
    const vintage = timed('old',70,'1995-01-04T12:00:00Z',48,null);
    const {chapters} = schedule([...twoAlbums,...trip,...vintage],{...normal,count:90});
    const ratio = chapters.filter(c => c.info.kind === 'mix').length / chapters.length;
    expect(ratio).toBeGreaterThanOrEqual(0.60);
    expect(ratio).toBeLessThanOrEqual(0.70);
    expect(chapters.every(c => !['new','birthday','occasion','on_this_day'].includes(c.info.kind))).toBe(true);
  });
});

describe('weaving', () => {
  const past = (i: number) => `${2010+i}-12-24T12:00:00`;
  const photos = [photo('new',null,{isNew:true}),...timed('story',14,'2018-01-01T00:00:00Z',48,null,[album('a','Historia')]),
    ...timed('trip',10,'2020-07-01T00:00:00Z',24,null,[album('b','Hyttetur')]),
    ...timed('vintage',10,'1998-08-01T00:00:00Z',24,null),...fillers(80),
    ...Array.from({length:25},(_,i) => photo(`date${i}`,past(i % 15))),
    ...Array.from({length:8},(_,i) => photo(`person${i}`,null,{}, {albums:[album('birthday','Åse Øst')]})),
  ];
  it('prioritizes new → birthday → occasion → on this day, rotates fallbacks, and avoids recent IDs except due new', () => {
    const recent = ['new',...ids(photos.slice(28,33))];
    const input = {...options,recent,birthdays:[birthday]};
    const {chapters} = schedule(photos,input);
    expect(schedule(photos,input).chapters).toEqual(chapters);
    expect(chapters.slice(0,11).map(c => c.info.kind)).toEqual(['new','birthday','occasion','on_this_day','album_story','mix','mix','trip','mix','mix','vintage']);
    let shown = recent;
    for (const [i,c] of chapters.entries()) {
      if (i && c.info.kind !== 'mix') expect(c.info.kind).not.toBe(chapters[i-1]?.info.kind);
      if (c.info.kind !== 'new') expect(c.photos.every(p => !shown.includes(p.id))).toBe(true);
      shown = [...new Set([...c.photos.map(p => p.id),...shown])].slice(0,RECENT_SHOWN);
    }
    for (const kind of ['new','birthday','occasion','on_this_day']) expect(chapters.filter(c => c.info.kind === kind)).toHaveLength(1);
  });
  it('carries features and rotation across cursor pages and permits the next birthday after the six-hour interval', () => {
    const second = {...birthday,id:'second',name:'Ein annan'};
    let state: ScheduleState | undefined;
    const input = {...options,birthdays:[birthday,second],onChapter:(_: unknown,s: ScheduleState) => {state = s;}};
    const page = schedule(photos,{...input,count:5});
    const recent = page.chapters.flatMap(c => c.photos.map(p => p.id)).slice(-RECENT_SHOWN);
    const after = page.chapters.at(-1)?.id;
    const boundary = schedule(photos,{...input,count:3,after,recent,state});
    expect(boundary.chapters.map(c => c.info.kind)).toEqual(['mix','mix','trip']);
    const due = {...state!,elapsedMs:state!.featureAt.birthday! + 6*3_600_000};
    expect(schedule(photos,{...input,count:1,after,state:due}).chapters[0]?.info).toMatchObject({kind:'birthday',person:{id:'second'}});
  });
});

describe('near-duplicate avoidance', () => {
  const pair = (name: string, a: CandidatePhoto['capture'], b: CandidatePhoto['capture']) => [
    photo(`${name}-1`,null,{}, {capture:a}), photo(`${name}-2`,null,{}, {capture:b}),
  ];
  const near = [
    pair('duplicate',{duplicateId:'dup'},{duplicateId:'dup'}),
    pair('burst',{stackId:'stack'},{stackId:'stack'}),
    pair('second',{device:'camera',time:1_000},{device:'camera',time:1_999}),
    pair('close',{device:'phone',time:5_000},{device:'phone',time:7_000}),
  ];
  for (const [a,b] of near as [CandidatePhoto,CandidatePhoto][]) {
    it(`separates ${a.photo.id} and ${b.photo.id} within and across chapters`, () => {
      const source = [a,b,...fillers(60)];
      const page = schedule(source,{...options,recent:[a.photo.id],after:'prior-cursor'});
      expect(page.chapters[0]!.photos.map(p => p.id)).not.toContain(b.photo.id);
      const output = schedule(source,options).chapters.flatMap(c => c.photos.map(p => p.id));
      expect(output).toContain(a.photo.id);
      const afterWindow = schedule([a,{...b,photo:{...b.photo,isNew:true}},...fillers(60)],{
        ...options,count:1,recent:[...fillers(RECENT_SHOWN).map(x => x.photo.id),a.photo.id],
      });
      expect(afterWindow.chapters[0]!.photos.map(p => p.id)).toContain(b.photo.id);
      for (let i = 0; i < output.length; i++) {
        const other = output[i] === a.photo.id ? b.photo.id : output[i] === b.photo.id ? a.photo.id : null;
        if (other) expect(output.slice(Math.max(0,i-RECENT_SHOWN),i)).not.toContain(other);
      }
    });
  }
  it('does not collapse distinct cameras or photos just outside the threshold', () => {
    const ps = [photo('a',null,{}, {capture:{device:'a',time:0}}),
      photo('b',null,{}, {capture:{device:'b',time:0}}),photo('c',null,{}, {capture:{device:'a',time:2001}})];
    expect(schedule(ps,{...options,count:1}).chapters[0]!.photos.map(p => p.id).sort()).toEqual(['a','b','c']);
  });
  it('keeps a tiny all-burst library playing without alternating variants', () => {
    const photos = near[0]!;
    const page = schedule(photos, {...options,recent:[photos[0]!.photo.id]});
    expect(page.chapters).toHaveLength(options.count);
    expect(page.chapters.every(c => c.photos.length === 1 && c.photos[0]!.id === photos[0]!.photo.id)).toBe(true);
  });
  it('does not force a due new chapter with only a recent variant', () => {
    const [old,variant] = near[0]!;
    const ps = [old!,{...variant!,photo:{...variant!.photo,isNew:true}},...fillers(20)];
    const page = schedule(ps,{...options,count:1,recent:[old!.photo.id]});
    expect(page.chapters[0]!.info.kind).not.toBe('new');
    expect(page.chapters[0]!.photos.map(p => p.id)).not.toContain(variant!.photo.id);
  });
});
