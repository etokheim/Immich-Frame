/**
 * Admin round 2: saved Immich keys (reuse, de-duplication, delete rules, legacy migration), album mode
 * (all with exclusions vs explicit selection), new-album discovery, hidden photos and evening modes.
 */
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AdminAlbum, AdminFrame, ControlState, FrameEvent, HiddenPhoto, ImmichKey, KioskConfig, ProgrammePage } from '@frame/shared';
import { DEFAULT_FRAME_SETTINGS, resolveEvening } from '@frame/shared';
import { ALBUM, assetId, createFakeImmich, FRAME_KEY, OWNER_KEY, SECOND_ALBUM } from '@frame/fake-immich';
import { createServer } from '../src/index.js';
import { readConfig } from '../src/config.js';
import { encrypt } from '../src/crypto.js';
import { migrateLegacyKeys } from '../src/credentials.js';
import { Store } from '../src/db.js';

const FIXED = Date.parse('2026-12-14T07:00:00Z');
const SECRET = 'a sample integration secret not a real credential';
const password = 'test-only passphrase';
let runtime: ReturnType<typeof createServer>;
let origin: string, immich: string, dir: string, cookie: string;
let sockets: ReturnType<typeof serve>[];
async function listen(app: {fetch: Parameters<typeof serve>[0]['fetch']}) {
  const listener = serve({fetch:app.fetch,port:0,hostname:'127.0.0.1'});
  sockets.push(listener);
  if (!listener.listening) await new Promise<void>((ok,fail) => {listener.once('listening',ok); listener.once('error',fail);});
  return `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
}
const start = (dataDir: string) => createServer({now:() => FIXED, workers:false, config:{...readConfig({APP_SECRET:SECRET,
  APP_URL:'https://frame.example.invalid',DATA_DIR:dataDir,IMMICH_URL:immich,HA_ORIGIN:'https://ha.example.invalid',
  KIOSK_DIST:join(dataDir,'kiosk'),ADMIN_DIST:join(dataDir,'admin'),BUILD_ID:'tests'}),heartbeatMs:100}});
beforeEach(async () => {
  sockets = []; cookie = '';
  const parent = resolve('data'); await mkdir(parent,{recursive:true}); dir = await mkdtemp(join(parent,'round2-'));
  immich = await listen(createFakeImmich({admin:true}));
  runtime = start(dir);
  origin = await listen(runtime.app);
});
afterEach(async () => {
  for (const s of sockets) {s.close(); if ('closeAllConnections' in s) s.closeAllConnections();}
  await runtime?.service.close();
  if (dir) await rm(dir,{recursive:true,force:true});
});
async function call<T = unknown>(path: string, status: number, method = 'GET', data?: unknown, extra: Record<string,string> = {}, base = origin): Promise<T> {
  const headers = new Headers(extra);
  if (base === origin && cookie && !headers.has('Cookie')) headers.set('Cookie',cookie);
  if (data !== undefined) headers.set('Content-Type','application/json');
  const r = await fetch(base+path,{method,headers,body:data === undefined ? undefined : JSON.stringify(data),signal:AbortSignal.timeout(8_000)});
  if (r.status !== status) throw new Error(`${method} ${path} returned ${r.status}, expected ${status}: ${await r.text()}`);
  if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie')!.split(';')[0]!;
  const text = r.status === 204 ? '' : await r.text();
  return (text && r.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text) as T;
}
const onboard = () => call('/api/auth/onboarding',201,'POST',{username:'kari',password});
async function frame(name = 'Stova', key = FRAME_KEY) {
  const f = await call<AdminFrame>('/api/frames',201,'POST',{name});
  return {...await call<AdminFrame>(`/api/frames/${f.id}/immich`,200,'PUT',{apiKey:key}), admin:`/api/frames/${f.id}`, kiosk:`/api/f/${f.displayToken}`};
}
const fake = <T = unknown>(path: string, data?: unknown) => call<T>(path,201,'POST',data,{},immich);
function events(response: Response) {
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  let pending = '';
  return {
    async next(wanted: FrameEvent['type']) {
      for (;;) {
        const end = pending.indexOf('\n\n');
        if (end !== -1) {
          const event = pending.slice(0,end); pending = pending.slice(end+2);
          if (event.startsWith(`event: ${wanted}\n`)) return JSON.parse(event.split('\n').find(l => l.startsWith('data: '))!.slice(6)) as FrameEvent;
          continue;
        }
        const r = await reader.read(); if (r.done) throw new Error('SSE closed');
        pending += decoder.decode(r.value,{stream:true});
      }
    },
    close: () => reader.cancel(),
  };
}
const programmeIds = async (kiosk: string) => {
  const page = await call<ProgrammePage>(`${kiosk}/programme?count=10`,200);
  return {page, ids:new Set(page.chapters.flatMap(c => c.photos.map(p => p.id)))};
};

describe('saved Immich keys', () => {
  it('stores identical keys once, reuses them by id without exposing secrets, and only deletes unused keys', async () => {
    await onboard();
    const a = await frame('Stova'), b = await frame('Hytta');
    expect(a.credentialId).toBeTruthy();
    expect(b.credentialId).toBe(a.credentialId);
    const raw = await call<string>('/api/immich-keys',200);
    expect(JSON.stringify(raw)).not.toContain(FRAME_KEY);
    const keys = raw as unknown as ImmichKey[];
    expect(keys).toEqual([{id:a.credentialId,immichUrl:immich,frameUser:{id:expect.any(String),name:'Bileteramme'},createdAt:new Date(FIXED).toISOString(),
      frameCount:2,frames:[{id:b.id,name:'Hytta'},{id:a.id,name:'Stova'}]}]);
    expect(runtime.service.store.get<{n:number}>('SELECT count(*) AS n FROM immich_credentials')!.n).toBe(1);

    // A new frame can start from the saved key: validated, connected and synced without the secret.
    const c = await call<AdminFrame>('/api/frames',201,'POST',{name:'Kjøkken',credentialId:a.credentialId});
    expect(c).toMatchObject({configured:true,credentialId:a.credentialId,frameUser:{name:'Bileteramme'},immichUrl:immich});
    await call(`/api/frames/${c.id}/sync`,200,'POST');
    expect((await call<AdminAlbum[]>(`/api/frames/${c.id}/albums`,200)).length).toBeGreaterThan(0);
    await call('/api/frames',404,'POST',{name:'X',credentialId:'00000000-0000-4000-8000-00000000dead'});

    // A different key for another Immich user is a second credential; switching a frame to it keeps the old one saved.
    const owner = await call<AdminFrame>(`${a.admin}/immich`,200,'PUT',{apiKey:OWNER_KEY});
    expect(owner.credentialId).not.toBe(a.credentialId);
    expect(owner.frameUser?.name).toBe('Marit');
    // Back to the saved frame key by id.
    expect(await call<AdminFrame>(`${a.admin}/immich`,200,'PUT',{credentialId:a.credentialId})).toMatchObject({credentialId:a.credentialId,frameUser:{name:'Bileteramme'}});
    const unused = (await call<ImmichKey[]>('/api/immich-keys',200)).find(k => k.id === owner.credentialId)!;
    expect(unused.frameCount).toBe(0);
    await call(`/api/immich-keys/${a.credentialId}`,409,'DELETE');
    await call(`/api/immich-keys/${owner.credentialId}`,204,'DELETE');

    // Deleting a frame with removeKey keeps a key other frames still use; the last one removes it.
    await call(`${a.admin}?removeKey=1`,204,'DELETE');
    await call(`/api/frames/${b.id}?removeKey=1`,204,'DELETE');
    expect((await call<ImmichKey[]>('/api/immich-keys',200))[0]!.frameCount).toBe(1);
    await call(`/api/frames/${c.id}?removeKey=1`,204,'DELETE');
    expect(await call<ImmichKey[]>('/api/immich-keys',200)).toEqual([]);
  });

  it('hides other users\' keys and refuses to reuse them', async () => {
    await onboard();
    const a = await frame();
    const adminCookie = cookie;
    await call('/api/users',201,'POST',{username:'ola',password});
    await call('/api/auth/login',200,'POST',{username:'ola',password},{Cookie:''});
    expect(await call<ImmichKey[]>('/api/immich-keys',200)).toEqual([]);
    await call('/api/frames',404,'POST',{name:'Ola',credentialId:a.credentialId});
    const mine = await call<AdminFrame>('/api/frames',201,'POST',{name:'Ola'});
    await call(`/api/frames/${mine.id}/immich`,404,'PUT',{credentialId:a.credentialId});
    await call(`/api/immich-keys/${a.credentialId}`,404,'DELETE');
    // Ola's own copy of the same secret is de-duplicated into the same credential and then visible to him.
    const own = await call<AdminFrame>(`/api/frames/${mine.id}/immich`,200,'PUT',{apiKey:FRAME_KEY});
    expect(own.credentialId).toBe(a.credentialId);
    expect((await call<ImmichKey[]>('/api/immich-keys',200)).map(k => [k.frameCount,k.frames.map(f => f.name)])).toEqual([[2,['Ola']]]);
    cookie = adminCookie;
    await call('/api/auth/me',200);
  });

  it('moves legacy per-frame keys into one de-duplicated credential at startup', async () => {
    await runtime.service.close();
    const legacyDir = await mkdtemp(join(resolve('data'),'legacy-'));
    try {
      const store = new Store(legacyDir);
      store.run("INSERT INTO users(id,username,password,role) VALUES('u','kari','x','admin')");
      for (const id of ['f1','f2','f3']) {
        const key = id === 'f3' ? OWNER_KEY : FRAME_KEY;
        store.run(`INSERT INTO frames(id,owner_id,name,display_token,control_token,settings,immich_url,api_key_enc,immich_user_id,immich_user_name)
          VALUES(?,'u',?,?,?,'{}',?,?,'x','Bileteramme')`, id, id, `d-${id}`, `c-${id}`, immich, encrypt(SECRET,key,id));
      }
      // One frame whose key no longer decrypts stays as it is.
      store.run(`INSERT INTO frames(id,owner_id,name,display_token,control_token,settings,immich_url,api_key_enc) VALUES('f4','u','f4','d4','c4','{}',?,'garbage')`, immich);
      expect(migrateLegacyKeys(store,SECRET,FIXED)).toBe(3);
      const rows = store.all<{id:string; credential_id:string | null; api_key_enc:string | null}>('SELECT id,credential_id,api_key_enc FROM frames ORDER BY id');
      expect(rows[0]!.credential_id).toBe(rows[1]!.credential_id);
      expect(rows[2]!.credential_id).not.toBe(rows[0]!.credential_id);
      expect(rows.slice(0,3).every(r => r.api_key_enc === null && r.credential_id)).toBe(true);
      expect(rows[3]).toMatchObject({credential_id:null,api_key_enc:'garbage'});
      expect(store.get<{n:number}>('SELECT count(*) AS n FROM immich_credentials')!.n).toBe(2);
      expect(migrateLegacyKeys(store,SECRET,FIXED)).toBe(0);
      store.db.close();
      // The migrated key still works for a real sync.
      runtime = start(legacyDir);
      expect(await runtime.service.sync('f1')).toMatchObject({assets:57});
    } finally {
      await runtime.service.close();
      runtime = start(dir);
      await rm(legacyDir,{recursive:true,force:true});
    }
  });
});

describe('album mode', () => {
  it('shows all albums minus exclusions, picks up new albums, and keeps an explicit selection separate', async () => {
    await onboard();
    const f = await frame();
    expect(f.albumMode).toBe('all');
    await call(`${f.admin}/sync`,200,'POST');
    let albums = await call<AdminAlbum[]>(`${f.admin}/albums`,200);
    expect(albums.every(a => a.included && !a.isNew)).toBe(true);
    await call(`${f.admin}/albums/${SECOND_ALBUM}`,200,'PATCH',{excluded:true});
    await call(`${f.admin}/sync`,200,'POST');
    let ids = (await programmeIds(f.kiosk)).ids;
    expect(ids.has(assetId(50))).toBe(false);

    // A newly shared album joins automatically in 'all' mode.
    const {id:fresh} = await fake<{id:string}>('/__fake/add-album',{name:'Nytt album',assetIds:[assetId(58),assetId(59)]});
    await call(`${f.admin}/sync`,200,'POST');
    albums = await call<AdminAlbum[]>(`${f.admin}/albums`,200);
    expect(albums.find(a => a.id === fresh)).toMatchObject({included:true,isNew:true,excluded:false});
    expect(await call<AdminFrame>(f.admin,200)).toMatchObject({albums:{total:7,included:6,excluded:1}});

    // Explicit selection starts from what the frame shows today; later albums wait for a choice.
    const switched = await call<AdminFrame>(f.admin,200,'PATCH',{albumMode:'selected'});
    expect(switched).toMatchObject({albumMode:'selected',albums:{total:7,included:6,selected:6}});
    const {id:later} = await fake<{id:string}>('/__fake/add-album',{name:'Seinare',assetIds:[assetId(60)]});
    await call(`${f.admin}/sync`,200,'POST');
    albums = await call<AdminAlbum[]>(`${f.admin}/albums`,200);
    expect(albums.find(a => a.id === later)).toMatchObject({included:false,selected:false,isNew:true});
    expect(albums.find(a => a.id === SECOND_ALBUM)).toMatchObject({included:false,excluded:true,selected:false});
    ids = (await programmeIds(f.kiosk)).ids;
    expect(ids.has(assetId(60))).toBe(false);
    expect(await call<AdminAlbum>(`${f.admin}/albums/${later}`,200,'PATCH',{selected:true})).toMatchObject({included:true,selected:true});
    await call(`${f.admin}/albums/${ALBUM}`,200,'PATCH',{selected:false});
    await call(`${f.admin}/sync`,200,'POST');
    const config = await call<KioskConfig>(`${f.kiosk}/config`,200);
    expect(config.haOrigins).toEqual(['https://ha.example.invalid']);
    // Back to 'all' keeps the exclusion list, and the explicit choices are remembered for later.
    expect(await call<AdminFrame>(f.admin,200,'PATCH',{albumMode:'all'})).toMatchObject({albumMode:'all',albums:{total:8,included:7,excluded:1}});
    await call(f.admin,400,'PATCH',{albumMode:'some'});
  });

  it('marks photos from a newly discovered album new only when recently uploaded', async () => {
    await onboard();
    const f = await frame();
    expect(await call(`${f.admin}/sync`,200,'POST')).toEqual({assets:57,added:0});
    // An old album shared now: part of the library, not 57 "new" photos.
    await fake('/__fake/add-album',{name:'Hytta 2015',assetIds:[assetId(57),assetId(58)],uploadedAt:'2015-08-01T12:00:00Z'});
    expect(await call(`${f.admin}/sync`,200,'POST')).toEqual({assets:59,added:0});
    // A fresh album (uploaded within seven days) is new.
    await fake('/__fake/add-album',{name:'Jul 2026',assetIds:[assetId(59)],uploadedAt:new Date(FIXED - 2 * 86_400_000).toISOString()});
    expect(await call(`${f.admin}/sync`,200,'POST')).toEqual({assets:60,added:1});
    // Adding an old upload to an album the frame already had is still new (someone shared it just now).
    await fake('/__fake/add-album',{name:'Gamalt bilete',assetIds:[assetId(61)],uploadedAt:'2012-01-01T00:00:00Z',shared:false});
    await fake('/__fake/add-asset-to-album',{albumId:ALBUM,assetId:assetId(61)});
    expect(await call(`${f.admin}/sync`,200,'POST')).toEqual({assets:61,added:1});
    const {page} = await programmeIds(f.kiosk);
    const fresh = page.chapters.find(c => c.info.kind === 'new')!;
    expect(fresh.photos.map(p => p.id).sort()).toEqual([assetId(59),assetId(61)]);
    // Re-including an excluded album that was never synced behaves like discovery.
    const g = await frame('Hytta');
    await call(`${g.admin}/albums/${SECOND_ALBUM}`,200,'PATCH',{excluded:true});
    await call(`${g.admin}/sync`,200,'POST');
    await call(`${g.admin}/albums/${SECOND_ALBUM}`,200,'PATCH',{excluded:false});
    // The fake's seed photos were uploaded "today", so they count as new; the point is the album was unseeded.
    expect(runtime.service.store.get<{seeded_at:number | null}>('SELECT seeded_at FROM frame_albums WHERE frame_id=? AND id=?',g.id,SECOND_ALBUM)!.seeded_at).toBeNull();
    await call(`${g.admin}/sync`,200,'POST');
    expect(runtime.service.store.get<{seeded_at:number | null}>('SELECT seeded_at FROM frame_albums WHERE frame_id=? AND id=?',g.id,SECOND_ALBUM)!.seeded_at).toBe(FIXED);
  });
});

describe('hidden photos', () => {
  it('hides from the display endpoint at once, lists with thumbnails for the admin, and shows again', async () => {
    await onboard();
    const f = await frame();
    await call(`${f.admin}/sync`,200,'POST');
    const target = assetId(3);
    const stream = await fetch(`${origin}${f.kiosk}/events`,{signal:AbortSignal.timeout(8_000)});
    const sse = events(stream);
    try {
      await call(`${f.kiosk}/photo/${target}/hide`,204,'POST');
      expect(await sse.next('photos_hidden')).toEqual({type:'photos_hidden',assetIds:[target]});
    } finally { await sse.close(); }
    expect((await programmeIds(f.kiosk)).ids.has(target)).toBe(false);
    await call(`${f.kiosk}/photo/${target}`,404);
    // Already hidden is fine; unknown photos and tokens are not.
    await call(`${f.kiosk}/photo/${target}/hide`,204,'POST');
    await call(`${f.kiosk}/photo/${assetId(62)}/hide`,404,'POST');
    await call(`/api/f/wrong/photo/${target}/hide`,404,'POST');
    const listed = await call<HiddenPhoto[]>(`${f.admin}/hidden`,200);
    expect(listed).toEqual([{assetId:target,hiddenAt:new Date(FIXED).toISOString(),source:'display',takenAt:expect.any(String),albumName:'Familiebilete',
      thumbUrl:`/api/frames/${f.id}/hidden/${target}/photo`}]);
    const thumb = await fetch(`${origin}${listed[0]!.thumbUrl}`,{headers:{Cookie:cookie}});
    expect(thumb.status).toBe(200); expect(thumb.headers.get('content-type')).toBe('image/jpeg');
    await call(listed[0]!.thumbUrl,401,'GET',undefined,{Cookie:''});
    expect(await call<AdminFrame>(f.admin,200)).toMatchObject({hiddenCount:1});
    const state = await call<ControlState>(`/api/control/${f.id}/state`,200,'GET',undefined,{Authorization:`Bearer ${f.controlToken}`});
    expect(state.photos_total).toBe(56);
    // Admin can hide too, and show again.
    await call(`${f.admin}/hidden`,204,'POST',{assetId:assetId(4)});
    expect((await call<HiddenPhoto[]>(`${f.admin}/hidden`,200)).map(h => [h.assetId,h.source])).toEqual([[assetId(4),'admin'],[target,'display']].sort((a,b) => a[0]!.localeCompare(b[0]!)));
    await call(`${f.admin}/hidden/${target}`,204,'DELETE');
    await call(`${f.admin}/hidden/${target}`,404,'DELETE');
    await call(`${f.kiosk}/photo/${target}`,200);
  });

  it('rate-limits the display hide endpoint per frame', async () => {
    await onboard();
    const f = await frame();
    await call(`${f.admin}/sync`,200,'POST');
    for (let i = 0; i < 20; i++) await call(`${f.kiosk}/photo/${assetId(i)}/hide`,204,'POST');
    const r = await fetch(`${origin}${f.kiosk}/photo/${assetId(21)}/hide`,{method:'POST'});
    expect(r.status).toBe(429); expect(r.headers.get('retry-after')).toMatch(/^\d+$/);
  });
});

describe('evening modes', () => {
  it('stores the mode, upgrades legacy enabled flags, and resolves the server-side state', async () => {
    await onboard();
    const f = await frame();
    const auth = {Authorization:`Bearer ${f.controlToken}`};
    const state = () => call<ControlState>(`/api/control/${f.id}/state`,200,'GET',undefined,auth);
    // 08:00 Oslo is outside the default 20:00–07:00 window.
    expect((await state()).evening).toBe(false);
    const legacy = {...DEFAULT_FRAME_SETTINGS, evening:{enabled:false, start:'20:00', end:'07:00', themeId:'kino', dim:0.85}};
    expect((await call<AdminFrame>(f.admin,200,'PATCH',{settings:legacy})).settings.evening.mode).toBe('never');
    const always = {...DEFAULT_FRAME_SETTINGS, evening:{...DEFAULT_FRAME_SETTINGS.evening, mode:'always'}};
    await call(f.admin,200,'PATCH',{settings:always});
    expect(await state()).toMatchObject({evening:true,dim:DEFAULT_FRAME_SETTINGS.evening.dim});
    // The HA override still wins.
    await call(`/api/control/${f.id}`,204,'POST',{cmd:'evening',value:false},auth);
    expect((await state()).evening).toBe(false);
    for (const mode of ['system','home_assistant','schedule']) {
      expect((await call<AdminFrame>(f.admin,200,'PATCH',{settings:{...always,evening:{...always.evening,mode}}})).settings.evening.mode).toBe(mode);
    }
    await call(f.admin,400,'PATCH',{settings:{...always,evening:{...always.evening,mode:'sometimes'}}});
  });

  it('migrates stored evening.enabled to a mode', async () => {
    await runtime.service.close();
    const store = new Store(dir);
    store.run("INSERT INTO users(id,username,password,role) VALUES('u','kari','x','admin')");
    const legacy = (enabled: boolean) => JSON.stringify({...DEFAULT_FRAME_SETTINGS, evening:{enabled, start:'21:00', end:'06:00', themeId:'kino', dim:0.7}});
    store.run("INSERT INTO frames(id,owner_id,name,display_token,control_token,settings) VALUES('on','u','on','d1','c1',?),('off','u','off','d2','c2',?)", legacy(true), legacy(false));
    store.db.exec('ALTER TABLE users DROP COLUMN email; ALTER TABLE users DROP COLUMN display_name; PRAGMA user_version=8;');
    store.db.close();
    const again = new Store(dir);
    const settings = Object.fromEntries(again.all<{id:string; settings:string}>('SELECT id,settings FROM frames').map(r => [r.id,JSON.parse(r.settings).evening]));
    expect(settings).toEqual({on:{start:'21:00',end:'06:00',themeId:'kino',dim:0.7,mode:'schedule'},off:{start:'21:00',end:'06:00',themeId:'kino',dim:0.7,mode:'never'}});
    again.db.close();
    runtime = start(dir);
  });

  it('resolves precedence: override, then mode, then the schedule as fallback', () => {
    const at = (hh: number) => Date.UTC(2026,11,14,hh - 1,0);
    const s = (mode: typeof DEFAULT_FRAME_SETTINGS.evening.mode) => ({...DEFAULT_FRAME_SETTINGS, evening:{...DEFAULT_FRAME_SETTINGS.evening, mode}});
    expect(resolveEvening(s('schedule'),at(21))).toBe(true);
    expect(resolveEvening(s('schedule'),at(12))).toBe(false);
    expect(resolveEvening(s('always'),at(12))).toBe(true);
    expect(resolveEvening(s('never'),at(21))).toBe(false);
    expect(resolveEvening(s('never'),at(12),{override:true})).toBe(true);
    expect(resolveEvening(s('always'),at(12),{override:false})).toBe(false);
    expect(resolveEvening(s('system'),at(12),{systemDark:true})).toBe(true);
    expect(resolveEvening(s('system'),at(21),{systemDark:false})).toBe(false);
    expect(resolveEvening(s('system'),at(21),{})).toBe(true);
    expect(resolveEvening(s('home_assistant'),at(12),{haScheme:'dark',systemDark:false})).toBe(true);
    expect(resolveEvening(s('home_assistant'),at(21),{haScheme:'light'})).toBe(false);
    expect(resolveEvening(s('home_assistant'),at(21),{systemDark:false})).toBe(true);
    expect(resolveEvening(s('home_assistant'),at(12),{haScheme:'dark',override:false})).toBe(false);
  });
});
