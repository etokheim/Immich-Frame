import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { FramePhoto } from '@frame/shared';
import { PreviewCache } from '../src/cache.js';
import { collections, isNew, localClock, seededFirstSeen } from '../src/collections.js';
import { decrypt, encrypt, passwordHash, verifyPassword } from '../src/crypto.js';
import { paginate } from '../src/immich.js';
import { RECENT_SHOWN, schedule } from '../src/scheduler.js';

const NOW = Date.parse('2026-12-14T07:00:00Z'), ZONE = 'Europe/Oslo';
const makePhoto = (id: string, patch: Partial<FramePhoto> = {}) => ({theme:null, favorite:false, photo:{id, src:`/photo/${id}`, width:400, height:300,
  takenAt:'2021-03-04T12:00:00', thumbhash:null, albumId:'a', albumName:'Album', activityEnabled:true,
  uploader:null, people:[], place:null, isNew:false, focus:null, ...patch} satisfies FramePhoto});
const drain = async <T>(iter: AsyncIterable<T>) => {const values: T[] = []; for await (const item of iter) values.push(item); return values;};

describe('metadata pagination', () => {
  it('follows real v3.4.2 nextPage even with a null nextCursor', async () => {
    const calls: unknown[] = [];
    const rows = await drain(paginate(async p => {
      calls.push(p); return {items:[p.page],nextCursor:null,nextPage:p.page === 1 ? '2' : null};
    }));
    expect(rows).toEqual([1,2]); expect(calls).toEqual([{page:1},{page:2}]);
  });
  it('prefers cursor, drops stale paging fields, and rejects repeated tokens', async () => {
    const calls: unknown[] = [];
    await expect(drain(paginate(async p => {calls.push(p); return {items:[],nextCursor:'opaque',nextPage:'2'};}))).rejects.toThrow(/repeated/);
    expect(calls).toEqual([{page:1},{cursor:'opaque'}]);
  });
  it('rejects an invalid non-null page token', async () => {
    await expect(drain(paginate(async () => ({items:[],nextCursor:null,nextPage:'1oops'})))).rejects.toThrow(/invalid page/);
  });
});

describe('credential protection', () => {
  it('uses randomized encryption, binds context, and rejects tampering and the wrong secret', () => {
    const a = encrypt('secret','example-key','frame-one'), b = encrypt('secret','example-key','frame-one');
    expect(a).not.toBe(b); expect(a).not.toContain('example-key');
    expect(decrypt('secret',a,'frame-one')).toBe('example-key');
    const raw = Buffer.from(a,'base64url'); raw[15] = raw[15]! ^ 1;
    expect(() => decrypt('secret',raw.toString('base64url'),'frame-one')).toThrow();
    expect(() => decrypt('other',a,'frame-one')).toThrow();
    expect(() => decrypt('secret',a,'frame-two')).toThrow();
  });
  it('salts password hashes and verifies only the correct password', async () => {
    const a = await passwordHash('a long passphrase');
    expect(await passwordHash('a long passphrase')).not.toBe(a);
    expect(await verifyPassword('a long passphrase',a)).toBe(true);
    expect(await verifyPassword('wrong',a)).toBe(false);
    expect(await verifyPassword('wrong')).toBe(false);
  });
});

describe('collections and first seen', () => {
  it('seeds an initial import outside the 24 h window and ages a subsequent import at the boundary', () => {
    const first = seededFirstSeen(NOW,true), newFirst = seededFirstSeen(NOW,false);
    expect(isNew(first,NOW)).toBe(false); expect(isNew(newFirst,NOW)).toBe(true);
    expect(isNew(newFirst,NOW+86_399_999)).toBe(true); expect(isNew(newFirst,NOW+86_400_000)).toBe(false);
  });
  it('groups new photos by uploader and uses the frame-zone calendar with the photographer local date', () => {
    const a = {id:'marit',name:'Marit'}, b = {id:'odd',name:'Odd'};
    const photos = [makePhoto('one',{isNew:true,uploader:a}),makePhoto('two',{isNew:true,uploader:b}),
      makePhoto('prior',{takenAt:'2021-12-15T00:01:00'}),makePhoto('current',{takenAt:'2026-12-15T07:00:00'}),makePhoto('other',{takenAt:'2020-12-14T23:59:00'})];
    const localMidnight = Date.parse('2026-12-14T23:02:00Z');
    expect(localClock(localMidnight,ZONE)).toMatchObject({day:'2026-12-15',hour:0});
    const groups = collections(photos,localMidnight,ZONE);
    expect(groups.filter(g => g.info.kind === 'new').map(g => g.info.title)).toEqual(['Nye bilete frå Marit','Nye bilete frå Odd']);
    expect(groups.find(g => g.info.kind === 'on_this_day')?.photos.map(x => x.photo.id)).toEqual(['prior']);
    expect(collections(photos,localMidnight,'UTC').find(g => g.info.kind === 'on_this_day')?.photos.map(x => x.photo.id)).toEqual(['other']);
  });
});

describe('programme scheduling', () => {
  const photos = Array.from({length:60},(_,i) => makePhoto(String(i),i === 55 ? {isNew:true,uploader:{id:'a',name:'Marit'}} : {}));
  it('is deterministic with a seed, features a single new photo, and avoids the last shown window', () => {
    const options = {now:NOW, zone:ZONE, seed:'repeatable', count:10, recent:photos.slice(0,RECENT_SHOWN).map(x => x.photo.id)};
    const page = schedule(photos,options);
    expect(schedule(photos,options)).toEqual(page);
    expect(schedule(photos,{...options, seed:'other'})).not.toEqual(page);
    expect(page.chapters[0]?.info.kind).toBe('new');
    expect(page.chapters[0]?.photos.map(p => p.id)).toEqual(['55']);
    let recent = ['55', ...options.recent].slice(0, RECENT_SHOWN);
    for (const c of page.chapters.slice(1)) {
      expect(c.info).toMatchObject({kind:'mix',title:null,subtitle:null});
      expect(c.photos.length).toBeGreaterThanOrEqual(3); expect(c.photos.length).toBeLessThanOrEqual(12);
      const ids = c.photos.map(p => p.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) expect(recent).not.toContain(id);
      recent = [...ids,...recent].slice(0,RECENT_SHOWN);
    }
  });
  it('allows a two-photo new chapter and waits for 45 estimated minutes before repeating it', () => {
    const two = [makePhoto('new1',{isNew:true}), makePhoto('new2',{isNew:true}), ...photos.slice(0,40)];
    const options = {now:NOW,zone:ZONE,seed:'cadence',count:120,recent:[]};
    const {chapters} = schedule(two,options);
    expect(chapters[0]?.info.kind).toBe('new');
    expect(chapters[0]?.photos.map(p => p.id).sort()).toEqual(['new1','new2']);
    let last = 0, estimatedMs = 0, repeats = 0;
    for (const [i, chapter] of chapters.entries()) {
      if (i > 0 && chapter.info.kind === 'new') {
        expect(chapter.photos.every(p => p.isNew)).toBe(true);
        expect(estimatedMs).toBeGreaterThanOrEqual(45 * 60_000);
        expect(i - last).toBeGreaterThan(6);
        last = i; estimatedMs = 0; repeats++;
      }
      estimatedMs += chapter.photos.length * 9_000;
    }
    expect(repeats).toBeGreaterThan(0);
    expect(schedule(two, {...options,count:1,after:'previous',cadence:{elapsedMs:45 * 60_000,interveningChapters:5}}).chapters[0]?.info.kind).toBe('mix');
    expect(schedule(two, {...options,count:1,after:'previous',cadence:{elapsedMs:45 * 60_000,interveningChapters:6}}).chapters[0]?.info.kind).toBe('new');
  });
  it('returns an empty state or keeps tiny libraries playable without duplicating photos in a chapter', () => {
    const options = {now:NOW,zone:ZONE,seed:'small',count:1,recent:[]};
    expect(schedule([], options)).toEqual({chapters:[],empty:true});
    expect(schedule(photos.slice(0,2),options).chapters[0]?.photos).toHaveLength(2);
  });
  it('applies a theme override to an eligible mix chapter', () => {
    const result = schedule(photos.slice(0,5).map(x => ({...x,theme:'kino'})),{now:NOW,zone:ZONE,seed:'theme',count:1,recent:[]});
    expect(result.chapters[0]?.themeOverride).toBe('kino');
  });
});

const dirs: string[] = [];
afterEach(async () => {for (const dir of dirs.splice(0)) await rm(dir,{recursive:true,force:true});});
it('disk cache reuses a stored image and evicts the least recently used entry', async () => {
  const dir = await mkdtemp(resolve('data/cache-test-')).catch(async () => {
    const {mkdir} = await import('node:fs/promises'); await mkdir(resolve('data'),{recursive:true}); return mkdtemp(resolve('data/cache-test-'));
  });
  dirs.push(dir);
  const input = {bytes:Buffer.from('fake image data'),mime:'image/jpeg'};
  const cache = new PreviewCache(dir,2*(1+input.bytes.length));
  await cache.get('a',async () => input); await cache.get('b',async () => input);
  await new Promise(resolve => setTimeout(resolve,15));
  await expect(cache.get('a',async () => {throw new Error('expected hit');})).resolves.toEqual(input);
  await new Promise(resolve => setTimeout(resolve,15));
  await cache.get('c',async () => input);
  await expect(cache.get('a',async () => {throw new Error('expected hit');})).resolves.toEqual(input);
  let reloaded = false;
  await cache.get('b',async () => {reloaded = true; return input;});
  expect(reloaded).toBe(true);
});
