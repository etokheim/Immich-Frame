import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { AdminDevice, AdminFrame, AlbumList, AlbumPage, ControlCommand, DisplayHiddenPhoto, FrameActivity, FrameEvent, FrameOverrides, HistoryPage, KioskConfig, KioskDevice, LikedPage, NotificationList, PhotoActivity, ProgrammePage, ProgrammePreview, RecentPage, TimelinePage } from '@frame/shared';
import { DEFAULT_FRAME_OVERRIDES, DEFAULT_FRAME_SETTINGS } from '@frame/shared';
import { ALBUM, KARI, MARIT, OLA, assetId, BIRTHDAY_ALBUM, CHRISTMAS_ALBUM, createFakeImmich, FRAME_KEY, FRAME_USER, LIMITED_KEY, MAY_ALBUM, OWNER_KEY, PRIVATE_ALBUM, SECOND_ALBUM, TRIP_ALBUM } from '@frame/fake-immich';
import { createServer } from '../src/index.js';
import { readConfig } from '../src/config.js';
import { ImmichClient } from '../src/immich.js';

const FIXED = Date.parse('2026-12-14T07:00:00Z');
const password = 'test-only passphrase';
let runtime: ReturnType<typeof createServer>;
let origin: string, immich: string, dir: string, cookie: string;
let socketServers: ReturnType<typeof serve>[];
let clock: number;
async function listen(app: {fetch: Parameters<typeof serve>[0]['fetch']}) {
  const listener = serve({fetch:app.fetch,port:0,hostname:'127.0.0.1'});
  socketServers.push(listener);
  if (!listener.listening) await new Promise<void>((resolve,reject) => {listener.once('listening',resolve); listener.once('error',reject);});
  return `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
}
beforeEach(async () => {
  socketServers = []; cookie = ''; clock = FIXED;
  const parent = resolve('data'); await mkdir(parent,{recursive:true}); dir = await mkdtemp(join(parent,'integration-'));
  immich = await listen(createFakeImmich({admin:true}));
  runtime = createServer({now:() => clock, config:{...readConfig({APP_SECRET:'a sample integration secret not a real credential',
    APP_URL:'https://frame.example.invalid',DATA_DIR:dir,IMMICH_URL:immich,HA_ORIGIN:'https://ha.example.invalid',
    KIOSK_DIST:join(dir,'kiosk'),ADMIN_DIST:join(dir,'admin'),ACTIVITY_POLL_MS:'100', BUILD_ID:'tests'}),heartbeatMs:100}});
  origin = await listen(runtime.app);
});
afterEach(async () => {
  for (const server of socketServers) {server.close(); if ('closeAllConnections' in server) server.closeAllConnections();}
  await runtime?.service.close();
  if (dir) await rm(dir,{recursive:true,force:true});
});
const call = async (path: string, status: number, method = 'GET', data?: unknown, extra: HeadersInit = {}, base = origin) => {
  const headers = new Headers(extra);
  if (base === origin && cookie && !headers.has('Cookie')) headers.set('Cookie',cookie);
  if (data !== undefined) headers.set('Content-Type','application/json');
  const response = await fetch(base+path,{method,headers,body:data === undefined ? undefined : JSON.stringify(data),signal:AbortSignal.timeout(8_000)});
  if (response.status !== status) throw new Error(`${method} ${path} returned ${response.status}, expected ${status}: ${await response.text()}`);
  return response;
};
async function onboard() {
  const r = await call('/api/auth/onboarding',201,'POST',{username:'admin',password});
  const set = r.headers.get('set-cookie')!;
  expect(set).toMatch(/HttpOnly/); expect(set).toMatch(/SameSite=Lax/); expect(set).toMatch(/Secure/i);
  cookie = set.split(';')[0]!;
  expect(await r.json()).toMatchObject({username:'admin',role:'admin'});
}
async function frame(apiKey = FRAME_KEY, fixtureId?: string) {
  const created = await (await call('/api/frames',201,'POST',{name:'Familieramma'})).json() as {id:string;displayToken:string;controlToken:string};
  if (fixtureId) {
    // Pin the programme seed before configuring/syncing this empty frame.
    runtime.service.store.run('UPDATE frames SET id=? WHERE id=?',fixtureId,created.id);
    created.id = fixtureId;
  }
  const admin = `/api/frames/${created.id}`, kiosk = `/api/f/${created.displayToken}`;
  const configured = await (await call(`${admin}/immich`,200,'PUT',{url:immich,apiKey})).text();
  expect(configured).not.toContain(apiKey);
  const stored = runtime.service.store.frame(created.id)!;
  expect(stored.api_key_enc).toBeNull();
  expect(runtime.service.store.get<{key_enc:string}>('SELECT key_enc FROM immich_credentials WHERE id=?',stored.credential_id!)?.key_enc).not.toContain(apiKey);
  return {...created,admin,kiosk};
}
function nextEvent(response: Response) {
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  let pending = '';
  const next = async (wanted: FrameEvent['type']) => {
    while (true) {
      const end = pending.indexOf('\n\n');
      if (end !== -1) {
        const event = pending.slice(0,end); pending = pending.slice(end+2);
        if (event.startsWith(`event: ${wanted}\n`)) return JSON.parse(event.split('\n').find(line => line.startsWith('data: '))!.slice(6)) as FrameEvent;
        continue;
      }
      const r = await reader.read(); if (r.done) throw new Error('SSE closed before the expected event');
      pending += decoder.decode(r.value,{stream:true});
    }
  };
  return {next,close:() => reader.cancel()};
}

it('onboards, syncs, serves real photos, and round-trips a like and comment', async () => {
  expect(await (await call('/api/health',200)).json()).toMatchObject({ok:true});
  await call('/api/frames',401);
  await onboard();
  await call('/api/auth/onboarding',409,'POST',{username:'another',password});
  const f = await frame();
  expect(await (await call(`${f.admin}/sync`,200,'POST')).json()).toEqual({assets:57,added:0});
  expect(await (await call(`${f.admin}/albums`,200)).json()).toEqual(expect.arrayContaining([
    expect.objectContaining({id:ALBUM,assetCount:40,sharedBy:{id:MARIT,name:'Marit'}}), expect.objectContaining({id:SECOND_ALBUM,activityEnabled:false}),
  ]));
  expect(await (await call(`${f.admin}/sync`,200)).json()).toEqual({at:new Date(FIXED).toISOString(),result:{assets:57,added:0},error:null});
  const config = await (await call(`${f.kiosk}/config`,200)).json() as KioskConfig;
  expect(config).toMatchObject({frameId:f.id,locale:'nn',frameUser:{id:FRAME_USER,name:'Bileteramme'},settings:DEFAULT_FRAME_SETTINGS});
  expect((await call(`/f/${f.displayToken}`,200)).headers.get('Content-Security-Policy')).toContain("frame-ancestors 'self' https://ha.example.invalid");
  const page = await (await call(`${f.kiosk}/programme?count=10`,200)).json() as ProgrammePage;
  expect(page.empty).toBe(false); expect(page.chapters).toHaveLength(10);
  const photos = page.chapters.flatMap(c => c.photos);
  expect(photos.every(p => !p.isNew && p.people.length === 0 && p.uploader?.name === 'Marit')).toBe(true);
  const p = photos.find(p => p.activityEnabled)!;
  expect(p.src).toBe(`${f.kiosk}/photo/${p.id}`);
  const img = await call(p.src,200);
  expect(img.headers.get('cache-control')).toBe('private, max-age=86400');
  expect(img.headers.get('content-type')).toBe('image/jpeg');
  const bytes = new Uint8Array(await img.arrayBuffer());
  expect([...bytes.slice(0,3)]).toEqual([255,216,255]);
  const cached = new Uint8Array(await (await call(p.src,200)).arrayBuffer());
  expect(Buffer.compare(bytes,cached)).toBe(0);
  await call(p.src,304,'GET',undefined,{'If-None-Match':img.headers.get('ETag')!});
  await call(`${f.kiosk}/photo/${assetId(62)}`,404);
  expect(await (await call('/api/f/wrong/config',404)).json()).toEqual({error:'unknown_frame'});
  const comment = 'Så fint!';
  const like = await (await call(`${f.kiosk}/activity`,201,'POST',{type:'like',assetId:p.id})).json() as FrameActivity;
  const message = await (await call(`${f.kiosk}/activity`,201,'POST',{type:'comment',assetId:p.id,comment})).json() as FrameActivity;
  expect(like).toMatchObject({isMine:true,user:{id:FRAME_USER},assetId:p.id,comment:null});
  expect(message).toMatchObject({type:'comment',isMine:true,comment});
  const items = async () => (await (await call(`${f.kiosk}/activity?assetId=${p.id}`,200)).json() as PhotoActivity).items;
  expect(await items()).toEqual(expect.arrayContaining([like,message]));
  const other = await (await call('/__fake/add-activity',201,'POST',{albumId:p.albumId,assetId:p.id,type:'comment',comment:'Frå Marit'}, {},immich)).json() as FrameActivity;
  const saved = (await items()).find(a => a.id === other.id);
  expect(saved).toMatchObject({isMine:false,user:{id:MARIT}});
  await call(`${f.kiosk}/activity/${other.id}`,403,'DELETE');
  for (const a of [like,message]) await call(`${f.kiosk}/activity/${a.id}`,204,'DELETE');
  expect((await items()).map(a => a.id)).toEqual([other.id]);
  expect(runtime.service.store.photo(f.id,assetId(39))).toMatchObject({album_id:ALBUM,activity_enabled:1});
});

it('marks holdback photos new, persists kiosk reports, and streams activity and control', async () => {
  await onboard(); const f = await frame(); await call(`${f.admin}/sync`,200,'POST');
  const response = await call(`${f.kiosk}/events`,200);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  const sse = nextEvent(response);
  try {
    const {assetId:added} = await (await call('/__fake/add-asset-to-album',201,'POST',{albumId:ALBUM}, {},immich)).json() as {assetId:string};
    expect(await (await call(`${f.admin}/sync`,200,'POST')).json()).toEqual({assets:58,added:1});
    expect(await sse.next('new_photos')).toEqual({type:'new_photos',count:1,uploaderName:'Marit'});
    const page = await (await call(`${f.kiosk}/programme?count=3`,200)).json() as ProgrammePage;
    const first = page.chapters[0]!;
    expect(first.info.kind).toBe('new'); expect(first.photos).toMatchObject([{id:added,isNew:true}]);
    const {chapters: rest} = await (await call(`${f.kiosk}/programme?after=${first.id}&count=6`,200)).json() as ProgrammePage;
    expect(rest).toHaveLength(6);
    expect(rest.every(c => c.info.kind !== 'new')).toBe(true);
    const last = page.chapters.at(-1)!;
    const continuation = await (await call(`${f.kiosk}/programme?after=${last.id}&count=1`,200)).json() as ProgrammePage;
    const prior = new Set(page.chapters.flatMap(c => c.photos.map(p => p.id)));
    expect(continuation.chapters[0]?.photos.some(p => prior.has(p.id))).toBe(false);
    await call(`${f.kiosk}/shown`,204,'POST',{assetIds:[added],at:new Date(FIXED).toISOString()});
    expect(runtime.service.store.get('SELECT asset_id FROM shown WHERE frame_id=?',f.id)).toMatchObject({asset_id:added});
    const status = {viewport:{width:860,height:560,dpr:1},themeId:'galleriveggen',chapterId:first.id,visibleAssetIds:[added],fps:60,userAgent:'Test',evening:false};
    await call(`${f.kiosk}/status`,204,'POST',status);
    expect((await call('/api/frames',200)).headers.get('Cache-Control')).toBe('private, no-store');
    expect(await (await call('/api/frames',200)).json()).toMatchObject([{id:f.id}]);
    expect(await (await call(`${f.admin}/status`,200)).json()).toMatchObject({...status,receivedAt:new Date(FIXED).toISOString()});
    const comment = 'Ny helsing frå Marit';
    await call('/__fake/add-activity',201,'POST',{albumId:ALBUM,assetId:added,type:'comment',comment}, {},immich);
    expect(await sse.next('activity')).toMatchObject({type:'activity',activity:{type:'comment',comment,isMine:false},asset:{id:added,src:`${f.kiosk}/photo/${added}`}});
    await call(`/api/control/${f.id}`,401,'POST',{cmd:'next'},{Authorization:'Bearer wrong'});
    await call(`/api/control/${f.id}`,204,'POST',{cmd:'next'},{Authorization:`Bearer ${f.controlToken}`});
    expect(await sse.next('control')).toEqual({type:'control',command:{cmd:'next'}});
    await call('/__fake/reset',204,'POST',undefined,{},immich);
    await call(`${f.admin}/sync`,200,'POST');
    expect(runtime.service.store.get('SELECT gone_at FROM assets WHERE frame_id=? AND id=?',f.id,added)).toMatchObject({gone_at:FIXED});
    await call(`${f.kiosk}/photo/${added}`,404);
  } finally { await sse.close(); }
});

it('validates every control command, broadcasts to both displays, and persists overrides across reload and restart', async () => {
  await onboard();
  const f = await frame(), other = await frame();
  const endpoint = `/api/control/${f.id}`;
  const auth = {Authorization:`Bearer ${f.controlToken}`,Cookie:''};
  const post = (data: unknown, status: number) => call(endpoint,status,'POST',data,auth);
  const readOverrides = async () => ((await (await call(`${f.kiosk}/config`,200)).json()) as KioskConfig).overrides;
  const expected: FrameOverrides = {...DEFAULT_FRAME_OVERRIDES};
  expect(await readOverrides()).toEqual(expected);
  const connect = async (x: typeof f) => nextEvent(await call(`${x.kiosk}/events`,200));
  const [first,second,unrelated] = await Promise.all([connect(f),connect(f),connect(other)]);
  const cases: [ControlCommand, Partial<FrameOverrides>][] = [
    [{cmd:'evening',value:true},{evening:true}], [{cmd:'evening',value:null},{evening:null}], [{cmd:'evening',value:false},{evening:false}],
    [{cmd:'theme',value:'galleriveggen'},{theme:'galleriveggen'}], [{cmd:'theme',value:null},{theme:null}], [{cmd:'theme',value:'stille'},{theme:'stille'}],
    [{cmd:'theme',value:'lysbilete'},{theme:'lysbilete'}], [{cmd:'theme',value:'kjokkenbordet'},{theme:'kjokkenbordet'}],
    [{cmd:'dim',value:1},{dim:1}], [{cmd:'dim',value:0},{dim:0}],
    [{cmd:'next'},{}], [{cmd:'show_new'},{}], [{cmd:'reload'},{}],
  ];
  try {
    // pause is per display (decision 0012): the old frame-wide pause/resume commands are rejected
    for (const invalid of [null, {cmd:'stop'}, {cmd:'pause'}, {cmd:'resume'}, {cmd:'next',value:null}, {cmd:'evening',value:'on'}, {cmd:'evening'},
      {cmd:'theme',value:3}, {cmd:'theme',value:'not-a-theme'}, {cmd:'dim',value:-0.1}, {cmd:'dim',value:1.1}, {cmd:'dim',value:'0.3'}]) {
      expect(await (await post(invalid,400)).json()).toEqual({error:'invalid_request'});
    }
    expect(await readOverrides()).toEqual(expected);
    for (const [command, patch] of cases) {
      expect(await (await post(command,204)).text()).toBe('');
      const event = {type:'control',command};
      expect(await Promise.all([first.next('control'),second.next('control')])).toEqual([event,event]);
      Object.assign(expected,patch);
      expect(await readOverrides()).toEqual(expected);
    }
    const otherCommand = {cmd:'next'};
    await call(`/api/control/${other.id}`,204,'POST',otherCommand,{Authorization:`Bearer ${other.controlToken}`});
    expect(await unrelated.next('control')).toEqual({type:'control',command:otherCommand});
    expect(await (await call(`${other.kiosk}/config`,200)).json()).toMatchObject({overrides:DEFAULT_FRAME_OVERRIDES});
  } finally { await Promise.all([first.close(),second.close(),unrelated.close()]); }

  const config = runtime.service.config;
  await runtime.service.close();
  runtime = createServer({config,now:() => clock,workers:false});
  origin = await listen(runtime.app);
  expect(await readOverrides()).toEqual({evening:false,theme:'kjokkenbordet',dim:0});
});

it('limits HA commands per frame and bounds unauthenticated requests per IP', async () => {
  await onboard(); const f = await frame(), other = await frame();
  const endpoint = `/api/control/${f.id}`, auth = {Authorization:`Bearer ${f.controlToken}`};
  for (let i = 0; i < 30; i++) await call(endpoint,204,'POST',{cmd:'next'},auth);
  const limited = await call(endpoint,429,'POST',{cmd:'next'},auth);
  expect(await limited.json()).toEqual({error:'rate_limited'});
  expect(limited.headers.get('Retry-After')).toBe('60');
  expect(await (await call(`${endpoint}/state`,200,'GET',undefined,auth)).json()).toMatchObject({online:false});
  await call(`/api/control/${other.id}`,204,'POST',{cmd:'next'},{Authorization:`Bearer ${other.controlToken}`});
  clock += 60_000;
  await call(endpoint,204,'POST',{cmd:'next'},auth);

  clock += 60_000;
  for (let i = 0; i < 120; i++) await call(`${endpoint}/state`,401,'GET',undefined,{Authorization:'Bearer wrong'});
  await call(`${endpoint}/state`,429,'GET',undefined,auth);
  clock += 60_000;
  await call(`${endpoint}/state`,200,'GET',undefined,auth);
});

it('exposes a compact bearer-only HA state with real telemetry, library counts and freshness', async () => {
  await onboard(); const f = await frame(), other = await frame();
  const endpoint = `/api/control/${f.id}`, auth = {Authorization:`Bearer ${f.controlToken}`,Cookie:''};
  for (const credentials of [new Headers(), new Headers({Authorization:`Bearer ${f.displayToken}`}),
    new Headers({Authorization:`Bearer ${other.controlToken}`}), new Headers({Authorization:'Basic abc'})]) {
    await call(endpoint,401,'POST',{cmd:'next'},credentials);
    expect(await (await call(`${endpoint}/state`,401,'GET',undefined,credentials)).json()).toEqual({error:'invalid_control_token'});
  }
  await call('/api/control/unknown/state',401,'GET',undefined,auth);
  await call(endpoint,403,'POST',{cmd:'next'},{...auth,Origin:'https://elsewhere.invalid'});
  const state = async () => {
    const response = await call(`${endpoint}/state`,200,'GET',undefined,auth);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    return response.json();
  };
  const empty = {online:false,last_seen:null,theme:null,evening:false,dim:1,chapter_kind:null,chapter_title:null,
    visible_photos:0,fps:null,viewport:null,photos_total:0,last_sync:null,last_sync_error:null,new_photos_24h:0};
  expect(await state()).toEqual(empty);
  await call(`${f.admin}/sync`,200,'POST');
  expect(await state()).toEqual({...empty,photos_total:57,last_sync:new Date(FIXED).toISOString()});
  const {assetId:added} = await (await call('/__fake/add-asset-to-album',201,'POST',{albumId:ALBUM},{},immich)).json() as {assetId:string};
  await call(`${f.admin}/sync`,200,'POST');
  const {chapters:[chapter]} = await (await call(`${f.kiosk}/programme`,200)).json() as ProgrammePage;
  const viewport = {width:860,height:560,dpr:2};
  const report = {viewport,themeId:'kino',chapterId:chapter!.id,visibleAssetIds:[added],fps:60,userAgent:'Test kiosk',evening:true};
  await call(`${f.kiosk}/status`,204,'POST',report,{'X-Frame-Preview':'1'});
  expect(await state()).toMatchObject({online:false,last_seen:null});
  await call(`${f.kiosk}/status`,204,'POST',report);
  await call(endpoint,204,'POST',{cmd:'dim',value:0.4},auth);
  const live = {...empty,online:true,last_seen:new Date(FIXED).toISOString(),theme:'kino',evening:true,dim:0.4,
    chapter_kind:chapter!.info.kind,chapter_title:chapter!.info.title,visible_photos:1,fps:60,viewport,photos_total:58,
    last_sync:new Date(FIXED).toISOString(),new_photos_24h:1};
  expect(await state()).toEqual(live);
  clock += 179_999;
  expect(await state()).toEqual(live);
  clock += 1;
  expect(await state()).toEqual({...live,online:false});
  clock = FIXED + 86_400_000;
  expect(await state()).toMatchObject({new_photos_24h:0,photos_total:58});
  await call('/__fake/reset',204,'POST',undefined,{},immich);
  await call(`${f.admin}/sync`,200,'POST');
  expect(await state()).toMatchObject({new_photos_24h:0,photos_total:57,last_sync:new Date(clock).toISOString()});
  clock += 1;
  // Cause the actual sync path to fail with a revoked/invalid upstream key.
  runtime.service.store.run('UPDATE immich_credentials SET key_enc=? WHERE id=(SELECT credential_id FROM frames WHERE id=?)','invalid ciphertext',f.id);
  await call(`${f.admin}/sync`,500,'POST');
  expect(await state()).toMatchObject({photos_total:57,last_sync:new Date(clock).toISOString(),last_sync_error:'Could not sync the frame'});
});

it('ignores preview telemetry without bypassing display-token checks', async () => {
  await onboard(); const f = await frame(); await call(`${f.admin}/sync`,200,'POST');
  const headers = {'X-Frame-Preview':'1'};
  const shown = {assetIds:[assetId(0)],at:new Date(FIXED).toISOString()};
  const status = {viewport:{width:860,height:560,dpr:1},themeId:'galleriveggen',chapterId:null,visibleAssetIds:shown.assetIds,fps:null,userAgent:'Preview',evening:false};
  for (const [path,report] of [['shown',shown],['status',status]] as const) {
    await call(`/api/f/wrong/${path}`,404,'POST',report,headers);
    await call(`${f.kiosk}/${path}`,204,'POST',report,headers);
  }
  expect(await (await call(`${f.admin}/status`,200)).json()).toBeNull();
  expect(runtime.service.store.all('SELECT asset_id FROM shown WHERE frame_id=?',f.id)).toEqual([]);

  // An existing live report cannot be overwritten by the preview either.
  const live = {...status,userAgent:'Real screen'};
  await call(`${f.kiosk}/status`,204,'POST',live);
  await call(`${f.kiosk}/status`,204,'POST',status,headers);
  expect(await (await call(`${f.admin}/status`,200)).json()).toMatchObject(live);
});

it('previews the synced collections, uses secondary album metadata, and keeps the kiosk cursor unchanged', async () => {
  await onboard(); const f = await frame(FRAME_KEY,'00000000-0000-4000-8000-000000000001'); await call(`${f.admin}/sync`,200,'POST');
  const preview = `${f.admin}/programme-preview`;
  const at = async (date: string, count = 10) => (await call(`${preview}?${new URLSearchParams({at:date,count:String(count)})}`,200)).json() as Promise<ProgrammePreview>;
  const getPage = async (query = '') => (await call(`${f.kiosk}/programme${query}`,200)).json() as Promise<ProgrammePage>;
  await call(preview,401,'GET',undefined,{Cookie:''});
  await call(`${preview}?at=not-a-date`,400);
  await call(`${preview}?at=2027-02-29T12:00:00Z`,400);
  await call(`${preview}?count=101`,400);
  const first = await getPage();
  const cursor = `?after=${first.chapters.at(-1)!.id}`;
  const continuation = await getPage(cursor);
  expect(await at(new Date(FIXED).toISOString(),5)).toEqual(first.chapters.map(c => ({kind:c.info.kind,title:c.info.title,photoCount:c.photos.length})));
  expect((await at('2026-12-24T12:00:00+01:00'))[0]).toMatchObject({kind:'occasion',title:'God jul'});
  expect((await at('2027-05-17T12:00:00+02:00'))[0]).toMatchObject({kind:'occasion',title:'Gratulerer med dagen'});
  const quietDay = '2027-05-30T12:00:00+02:00';
  const quiet = await at(quietDay,30);
  expect(quiet[0]).toMatchObject({kind:'album_story',title:'Jul 2019',photoCount:expect.any(Number)});
  expect(quiet).toEqual(expect.arrayContaining([
    expect.objectContaining({kind:'trip',title:'Sommar i Bergen'}),expect.objectContaining({kind:'vintage',title:'Gamle bilete'}),
  ]));
  const birthday = await (await call(`${f.admin}/birthdays`,201,'POST',{name:'Sigrid',date:'2015-06-02'})).json();
  expect(await (await call(`${f.admin}/birthdays`,200)).json()).toEqual([birthday]);
  expect((await at(quietDay))[0]).toEqual({kind:'birthday',title:'Sigrid fyller 12',photoCount:4});
  expect(await getPage(cursor)).toEqual(continuation);
  await call(`${f.admin}/albums/${BIRTHDAY_ALBUM}`,200,'PATCH',{excluded:true});
  expect((await at(quietDay)).some(c => c.kind === 'birthday')).toBe(false);
  await call(`${f.kiosk}/photo/${assetId(4)}`,200); // Still in the primary album.
  for (const id of [SECOND_ALBUM,CHRISTMAS_ALBUM,MAY_ALBUM,TRIP_ALBUM]) {
    await call(`${f.admin}/albums/${id}`,200,'PATCH',{excluded:true});
  }
  const singleAlbum = await at(quietDay,30);
  expect(singleAlbum.some(c => c.kind === 'album_story')).toBe(false);
  expect(singleAlbum.some(c => c.kind === 'mix')).toBe(true);
});

it('aggregates missing scopes before saving a key, keeps the working key, and persists sync errors', async () => {
  await onboard(); const f = await frame();
  const put = async (apiKey: string, status: number) => (await call(`${f.admin}/immich`,status,'PUT',{apiKey})).text();
  const savedKey = runtime.service.store.frame(f.id)?.api_key_enc;
  const result = await put(LIMITED_KEY,403);
  expect(JSON.parse(result)).toEqual({error:'immich_missing_permissions',missingPermissions:['asset.read','activity.delete','person.read']});
  expect(result).not.toContain(LIMITED_KEY);
  const invalid = await put('not-a-valid-key',400);
  expect(invalid).not.toContain('not-a-valid-key');
  expect(runtime.service.store.frame(f.id)?.api_key_enc).toBe(savedKey);
  expect(await (await call(`${f.admin}/sync`,200,'POST')).json()).toEqual({assets:57,added:0});
  expect(await new ImmichClient(immich,FRAME_KEY).activities(ALBUM)).toEqual([]);
  const empty = await (await call('/api/frames',201,'POST',{name:'Empty'})).json() as {id:string};
  await call(`/api/frames/${empty.id}/sync`,409,'POST');
  expect(await (await call(`/api/frames/${empty.id}/sync`,200)).json()).toEqual({at:new Date(FIXED).toISOString(),result:null,error:'immich_not_configured'});
});

it('protects admin APIs, validates settings, enforces exclusions, rotates tokens and rate-limits login', async () => {
  await onboard(); const f = await frame(); await call(`${f.admin}/sync`,200,'POST');
  await call(f.admin,400,'PATCH',{settings:{...DEFAULT_FRAME_SETTINGS,timeZone:'NOPE'}});
  await call(f.admin,403,'PATCH',{name:'Not allowed'},{Origin:'https://another.invalid'});
  expect((await call(f.admin,200)).headers.get('access-control-allow-origin')).toBeNull();
  await call(`${f.admin}/albums/${ALBUM}`,200,'PATCH',{excluded:true});
  await call(`${f.kiosk}/photo/${assetId(0)}`,404);
  await call(`${f.kiosk}/activity`,403,'POST',{assetId:assetId(39),type:'like'});
  await call(`${f.admin}/albums/${SECOND_ALBUM}`,200,'PATCH',{themeId:'kino'});
  expect(await (await call(`${f.kiosk}/config`,200)).json()).toMatchObject({albumThemes:{[SECOND_ALBUM]:'kino'}});
  await call(`${f.admin}/rotate-display-token`,200,'POST'); await call(`${f.kiosk}/config`,404);
  const rotated = await (await call(`${f.admin}/rotate-control-token`,200,'POST')).json() as {controlToken:string;controlYaml:string};
  expect(rotated.controlYaml).toContain(`url: "https://frame.example.invalid/api/control/${f.id}"`);
  expect(rotated.controlYaml).toContain(`Authorization: !secret family_frame_${f.id.replaceAll('-','_')}_authorization`);
  expect(rotated.controlYaml).toContain(`resource: "https://frame.example.invalid/api/control/${f.id}/state"`);
  expect(rotated.controlYaml).not.toContain(rotated.controlToken);
  expect(rotated.controlYaml).not.toContain(f.controlToken);
  const guide = await readFile(new URL('../../../docs/home-assistant.md',import.meta.url),'utf8');
  const example = rotated.controlYaml.replaceAll(f.id,'FRAME_ID')
    .replaceAll(`family_frame_${f.id.replaceAll('-','_')}`,'family_frame_living_room')
    .replaceAll('https://frame.example.invalid','https://frame.example.org');
  expect(guide).toContain(`\`\`\`yaml\n${example}\`\`\``);
  await call(`/api/control/${f.id}/state`,401,'GET',undefined,{Authorization:`Bearer ${f.controlToken}`});
  await call(`/api/control/${f.id}/state`,200,'GET',undefined,{Authorization:`Bearer ${rotated.controlToken}`});
  await call(`/api/control/${f.id}`,401,'POST',{cmd:'next'},{Authorization:`Bearer ${f.controlToken}`});
  await call(`/api/control/${f.id}`,204,'POST',{cmd:'next'},{Authorization:`Bearer ${rotated.controlToken}`});
  await call('/api/users',201,'POST',{username:'viewer',password});
  const login = await call('/api/auth/login',200,'POST',{username:'viewer',password});
  cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  await call('/api/users',403); await call(f.admin,404); await call('/api/auth/logout',204,'POST'); await call('/api/auth/me',401);
  for (let i = 0; i < 8; i++) await call('/api/auth/login',401,'POST',{username:'viewer',password:'wrong credential'});
  await call('/api/auth/login',429,'POST',{username:'viewer',password});
});

it('models v3.4.2 paging and owner-only people in the fake, with membership enforced', async () => {
  const viewer = new ImmichClient(immich,FRAME_KEY), owner = new ImmichClient(immich,OWNER_KEY);
  const collect = async (x: ReturnType<ImmichClient['searchAlbum']>) => {const r = []; for await (const a of x) r.push(a); return r;};
  const [viewed, owned] = await Promise.all([collect(viewer.searchAlbum(ALBUM,7)),collect(owner.searchAlbum(ALBUM,7))]);
  expect(viewed).toHaveLength(40); expect(owned).toHaveLength(40);
  expect(viewed[0]).toMatchObject({ownerId:MARIT,people:[]}); expect(viewed[0]?.owner).toBeUndefined();
  expect(owned[0]?.people?.[0]?.birthDate).toBe('2015-12-16');
  expect((await viewer.asset(assetId(0))).people).toEqual([]);
  expect((await owner.asset(assetId(0))).people?.length).toBeGreaterThan(0);
  expect((await viewer.albums()).map(a => a.id)).toEqual([ALBUM,SECOND_ALBUM,CHRISTMAS_ALBUM,MAY_ALBUM,TRIP_ALBUM,BIRTHDAY_ALBUM]);
  expect((await owner.albums()).map(a => a.id)).toContain(PRIVATE_ALBUM);
  await expect(viewer.activities(PRIVATE_ALBUM)).rejects.toMatchObject({status:400});
  await expect(viewer.createActivity({albumId:PRIVATE_ALBUM,type:'like'})).rejects.toMatchObject({status:400});
});

it('serves a built kiosk and its assets, and keeps SSE alive with heartbeat comments', async () => {
  const dist = join(dir,'kiosk');
  await mkdir(join(dist,'assets'),{recursive:true});
  await writeFile(join(dist,'index.html'),'<!doctype html><title>Built kiosk</title>');
  await writeFile(join(dist,'assets','kiosk-abc.js'),'export const started = true;');
  expect(await (await call('/f/any-token',200)).text()).toContain('<title>Built kiosk</title>');
  expect((await call('/kiosk/assets/kiosk-abc.js',200)).headers.get('content-type')).toMatch(/javascript/);
  await call('/kiosk/assets/not-built.js',404);
  await onboard(); const f = await frame();
  const response = await call(`${f.kiosk}/events`,200);
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  try {
    let stream = '';
    while (!stream.includes(': heartbeat\n\n')) {
      const r = await reader.read(); if (r.done) throw new Error('SSE closed before heartbeat');
      stream += decoder.decode(r.value,{stream:true});
    }
    expect(stream).toContain(': connected\n\n');
  } finally { await reader.cancel(); }
});

it('serves the admin SPA shell and namespaced assets with CSP, not for unknown API URLs', async () => {
  expect(await (await call('/',200)).text()).toContain('Administrasjonssida er ikkje bygd');
  const dist = join(dir,'admin');
  await mkdir(join(dist,'assets'),{recursive:true});
  await writeFile(join(dist,'index.html'),'<!doctype html><title>Built admin</title>');
  await writeFile(join(dist,'assets','admin-abc.js'),'export const started = true;');
  for (const path of ['/','/onboarding','/frames/example/albums']) {
    const html = await call(path,200);
    expect(await html.text()).toContain('<title>Built admin</title>');
    const csp = html.headers.get('Content-Security-Policy');
    for (const directive of ["script-src 'self'", "img-src 'self' data: blob:", "connect-src 'self'", "frame-ancestors 'self' https://ha.example.invalid"]) expect(csp).toContain(directive);
  }
  expect((await call('/admin-assets/assets/admin-abc.js',200)).headers.get('content-type')).toMatch(/javascript/);
  await call('/admin-assets/assets/missing.js',404);
  await call('/admin-assets/assets/%2E%2E%2Findex.html',404);
  await call('/api/missing',404);
  expect((await call('/f/example',200)).headers.get('Content-Security-Policy')).toContain("frame-ancestors 'self' https://ha.example.invalid");
});

it('protects the last admin and scopes frame and birthday changes by owner', async () => {
  await onboard();
  const adminCookie = cookie;
  const {id:adminId} = await (await call('/api/auth/me',200)).json();
  expect(await (await call(`/api/users/${adminId}`,409,'PATCH',{role:'user'})).json()).toEqual({error:'last_admin'});
  expect(await (await call(`/api/users/${adminId}`,409,'DELETE')).json()).toEqual({error:'last_admin'});
  const {id:ownerId} = await (await call('/api/users',201,'POST',{username:'owner',password})).json();
  const ownerSession = await call('/api/auth/login',200,'POST',{username:'owner',password},{Cookie:''});
  const ownerCookie = ownerSession.headers.get('set-cookie')!.split(';')[0]!;
  const ownerHeaders = {Cookie:ownerCookie};
  const {id:otherId} = await (await call('/api/frames',201,'POST',{name:'Admin frame'})).json();
  const {id} = await (await call('/api/frames',201,'POST',{name:'Owner frame'},ownerHeaders)).json();
  const framePath = `/api/frames/${id}`, birthdays = `${framePath}/birthdays`;
  expect(await (await call('/api/frames',200,'GET',undefined,ownerHeaders)).json()).toMatchObject([{id,ownerId}]);
  expect(await (await call('/api/frames',200)).json()).toHaveLength(2);
  expect(await (await call(framePath,200,'PATCH',{name:'New name'},ownerHeaders)).json()).toMatchObject({name:'New name'});
  await call(birthdays,400,'POST',{name:'Kim',date:'2023-02-29'},ownerHeaders);
  const birthday = await (await call(birthdays,201,'POST',{name:'Kim',date:'2024-02-29'},ownerHeaders)).json();
  await call(`/api/frames/${otherId}/birthdays`,404,'GET',undefined,ownerHeaders);
  await call(`/api/frames/${otherId}/programme-preview`,404,'GET',undefined,ownerHeaders);
  expect(await (await call(`${framePath}/programme-preview`,200,'GET',undefined,ownerHeaders)).json()).toEqual([]);
  await call(`/api/frames/${otherId}/birthdays/${birthday.id}`,404,'PATCH',{name:'Else'});
  expect(await (await call(`${birthdays}/${birthday.id}`,200,'PATCH',{name:'Kaj'})).json()).toEqual({...birthday,name:'Kaj'});
  expect(await (await call(birthdays,200)).json()).toEqual([{...birthday,name:'Kaj'}]);
  await call(`${birthdays}/${birthday.id}`,204,'DELETE',undefined,ownerHeaders);
  expect(await (await call(birthdays,200)).json()).toEqual([]);
  await call(`/api/users/${ownerId}`,200,'PATCH',{role:'admin'});
  await call(`/api/users/${adminId}`,200,'PATCH',{role:'user'},ownerHeaders);
  await call('/api/users',403,'GET',undefined,{Cookie:adminCookie});
  await call('/api/instance',403,'GET',undefined,{Cookie:adminCookie});
  expect(await (await call('/api/instance',200,'GET',undefined,ownerHeaders)).json()).toEqual({appUrl:'https://frame.example.invalid',authMode:'local',
    localLoginEnabled:true,breakGlass:false,oidc:null,passwordLogin:{value:'all',source:'env',locked:true},passwordOnly:{admins:1,users:1},frameAncestors:"'self' https://ha.example.invalid",immichUrl:immich,albumFilter:false,buildId:'tests'});
  await call(`/api/users/${adminId}`,204,'DELETE',undefined,ownerHeaders);
  await call(`/api/frames/${otherId}`,404,'GET',undefined,ownerHeaders);
  await call(framePath,204,'DELETE',undefined,ownerHeaders);
  await call(framePath,404,'GET',undefined,ownerHeaders);
});

it('checks browser origins, changes a local password, and invalidates all previous sessions', async () => {
  await call('/api/auth/onboarding',403,'POST',{username:'admin',password},{Origin:'null'});
  await onboard();
  const login = '/api/auth/login', update = '/api/auth/password';
  const oldCookie = cookie;
  await call('/api/auth/logout',403,'POST',undefined,{'Sec-Fetch-Site':'cross-site'});
  await call(update,401,'PUT',{currentPassword:'wrong password',newPassword:'new longer password'});
  const next = {currentPassword:password,newPassword:'new longer password'};
  const updated = await call(update,204,'PUT',next,{Origin:'https://frame.example.invalid'});
  cookie = updated.headers.get('set-cookie')!.split(';')[0]!;
  await call('/api/auth/me',401,'GET',undefined,{Cookie:oldCookie});
  await call('/api/auth/me',200);
  await call(login,401,'POST',{username:'admin',password});
  await call(login,200,'POST',{username:'admin',password:next.newPassword});
});

it('buckets login attempts by IP and username; only trusts forwarding from a configured proxy', async () => {
  const login = '/api/auth/login', body = {username:'viewer',password:'invalid password'};
  for (let i = 0; i < 8; i++) await call(login,401,'POST',body,{'X-Forwarded-For':`192.0.2.${i+1}`});
  await call(login,429,'POST',body,{'X-Forwarded-For':'192.0.2.99'});
  const proxy = createServer({workers:false,config:readConfig({TRUST_PROXY:'true',APP_URL:'http://frame.example.invalid',
    APP_SECRET:'sample proxy secret; not a real credential',DATA_DIR:join(dir,'proxy')})});
  try {
    const local = await listen(proxy.app);
    const from = (ip: string) => ({'X-Forwarded-For':ip,'X-Forwarded-Proto':'https'});
    const r = await call('/api/auth/onboarding',201,'POST',{username:'admin',password},from('192.0.2.2'),local);
    expect(r.headers.get('set-cookie')).toMatch(/Secure/);
    for (let i = 0; i < 8; i++) await call(login,401,'POST',body,from('192.0.2.10'),local);
    await call(login,429,'POST',{...body,username:'VIEWER'},from('192.0.2.10'),local);
    await call(login,401,'POST',{...body,username:'someone-else'},from('192.0.2.10'),local);
    await call(login,401,'POST',body,from('192.0.2.11'),local);
    const plain = await call(login,200,'POST',{username:'admin',password},{'X-Forwarded-Proto':'http'},local);
    expect(plain.headers.get('set-cookie')).not.toMatch(/; Secure/);
  } finally { await proxy.service.close(); }
});

it('serves recent shares, a paginated timeline and thumbnails from the frame set only', async () => {
  await onboard(); const f = await frame(); await call(`${f.admin}/sync`,200,'POST');
  const recent = async (q = '') => (await (await call(`${f.kiosk}/overview/recent${q}`,200)).json()) as RecentPage;
  // the initial import is listed (by upload time) but never presented as newly shared
  const before = await recent('?limit=60');
  expect(before.photos).toHaveLength(57);
  expect(before.photos.every(p => p.sharedAt === null && !p.isNew)).toBe(true);
  const added: string[] = [];
  for (let i = 0; i < 2; i++) {
    added.push(((await (await call('/__fake/add-asset-to-album',201,'POST',{albumId:ALBUM},{},immich)).json()) as {assetId:string}).assetId);
    clock += 60_000; await call(`${f.admin}/sync`,200,'POST');
  }
  const after = await recent();
  expect(after.photos).toHaveLength(24);
  expect(after.photos.slice(0,2).map(p => p.id)).toEqual([added[1],added[0]]);
  expect(after.photos.slice(0,2).every(p => p.isNew && p.sharedAt !== null)).toBe(true);
  expect(after.photos.slice(2).every(p => p.sharedAt === null)).toBe(true);
  const first = after.photos[0]!;
  expect(first).toMatchObject({src:`${f.kiosk}/photo/${first.id}`,thumb:`${f.kiosk}/photo/${first.id}?size=thumb`});
  const body = JSON.stringify(after);
  expect(body).not.toContain(immich); expect(body).not.toContain(FRAME_KEY);
  for (const q of ['?limit=0','?limit=61','?limit=x']) await call(`${f.kiosk}/overview/recent${q}`,400);

  // timeline: every eligible photo exactly once, newest taken date first, undated last
  const seen: string[] = []; let cursor: string | null = null, pages = 0, years: TimelinePage['years'];
  do {
    const page = (await (await call(`${f.kiosk}/timeline?limit=10${cursor ? `&cursor=${cursor}` : ''}`,200)).json()) as TimelinePage;
    if (!cursor) years = page.years; else expect(page.years).toBeUndefined();
    seen.push(...page.photos.map(p => p.id)); cursor = page.nextCursor; pages++;
  } while (cursor && pages < 20);
  expect(seen).toHaveLength(59); expect(new Set(seen).size).toBe(59);
  expect(years!.reduce((a,y) => a + y.count,0)).toBe(59);
  const all = (await (await call(`${f.kiosk}/timeline?limit=120`,200)).json()) as TimelinePage;
  expect(all.nextCursor).toBeNull();
  const taken = all.photos.map(p => p.takenAt ?? '');
  expect(taken).toEqual([...taken].sort().reverse());
  const year = Number(taken.find(t => t.startsWith('20'))!.slice(0,4)) - 1;
  const jumped = (await (await call(`${f.kiosk}/timeline?year=${year}&limit=5`,200)).json()) as TimelinePage;
  expect(jumped.photos.every(p => !p.takenAt || Number(p.takenAt.slice(0,4)) <= year)).toBe(true);
  for (const q of ['?cursor=%%%','?cursor=bm9wZQ','?year=20','?limit=500']) await call(`${f.kiosk}/timeline${q}`,400);

  const thumb = await call(first.thumb,200);
  expect(thumb.headers.get('content-type')).toBe('image/jpeg');
  expect(thumb.headers.get('etag')).not.toBe((await call(first.src,200)).headers.get('etag'));
  await call(`${first.src}?size=original`,400);
  await call(`${f.kiosk}/photo/${assetId(62)}?size=thumb`,404);
  await call('/api/f/wrong/overview/recent',404); await call('/api/f/wrong/timeline',404);
});

it('lists likes and comments by others as notifications, marks them seen and syncs displays', async () => {
  await onboard(); const f = await frame();
  const p = assetId(1);
  // activity that exists before the first sync is history: listed, never unread
  await call('/__fake/add-activity',201,'POST',{albumId:ALBUM,assetId:p,type:'like',userId:KARI},{},immich);
  await call(`${f.admin}/sync`,200,'POST');
  const list = async (q = '') => (await (await call(`${f.kiosk}/notifications${q}`,200)).json()) as NotificationList;
  expect(await list()).toMatchObject({unread:0,items:[{type:'like',user:{name:'Kari'},unread:false}]});
  const sse = nextEvent(await call(`${f.kiosk}/events`,200));
  try {
    await call('/__fake/add-activity',201,'POST',{albumId:ALBUM,assetId:p,type:'comment',comment:'Kjekt!',userId:OLA},{},immich);
    await call(`${f.kiosk}/activity`,201,'POST',{type:'like',assetId:p});
    expect(await sse.next('notifications')).toMatchObject({type:'notifications',unread:1});
    const unread = await list();
    expect(unread.unread).toBe(1);
    expect(unread.items[0]).toMatchObject({type:'comment',comment:'Kjekt!',user:{name:'Ola'},unread:true,photo:{id:p,thumb:`${f.kiosk}/photo/${p}?size=thumb`}});
    // the frame's own like is never a notification
    expect(unread.items.some(n => n.user.id === FRAME_USER)).toBe(false);
    expect((await list('?limit=0')).items).toEqual([]);
    await call(`${f.kiosk}/notifications?limit=51`,400);
    // the admin preview cannot clear them; a real display can, and every display hears it
    await call(`${f.kiosk}/notifications/seen`,204,'POST',{upTo:unread.latestSeq},{'X-Frame-Preview':'1'});
    expect((await list()).unread).toBe(1);
    await call(`${f.kiosk}/notifications/seen`,400,'POST',{upTo:-1});
    await call(`${f.kiosk}/notifications/seen`,403,'POST',{upTo:unread.latestSeq},{Origin:'https://elsewhere.invalid'});
    await call('/api/f/wrong/notifications/seen',404,'POST',{upTo:1});
    await call(`${f.kiosk}/notifications/seen`,204,'POST',{upTo:unread.latestSeq + 1000});
    expect(await sse.next('notifications')).toMatchObject({unread:0,latestSeq:unread.latestSeq});
    expect(await list()).toMatchObject({unread:0,latestSeq:unread.latestSeq});
    expect((await list()).items.every(n => !n.unread)).toBe(true);
    // seen never moves past what exists: the next new comment is unread again
    const later = await (await call('/__fake/add-activity',201,'POST',{albumId:ALBUM,assetId:assetId(2),type:'like',userId:MARIT},{},immich)).json() as FrameActivity;
    expect(await sse.next('notifications')).toMatchObject({unread:1});
    expect((await list()).items[0]).toMatchObject({id:later.id,user:{name:'Marit'},unread:true});
    // an unlike removes it again
    await call(`/api/activities/${later.id}`,204,'DELETE',undefined,{'x-api-key':OWNER_KEY},immich);
    expect(await sse.next('notifications')).toMatchObject({unread:0});
    expect((await list()).items.some(n => n.id === later.id)).toBe(false);
  } finally { await sse.close(); }
  // excluded albums drop out of the list and the count
  await call(`${f.admin}/albums/${ALBUM}`,200,'PATCH',{excluded:true});
  await call(`${f.admin}/sync`,200,'POST');
  expect(await list()).toMatchObject({unread:0,items:[]});
});

it('serves albums, likes by person and a history of likes, comments and shares from the local cache (overview v2)', async () => {
  await onboard(); const f = await frame();
  const like = (i: number, userId: string, albumId = ALBUM) => call('/__fake/add-activity',201,'POST',{albumId,assetId:assetId(i),type:'like',userId},{},immich);
  // likes before the first sync come in with the album's activity baseline
  for (const u of [KARI,OLA,MARIT,FRAME_USER]) await like(1,u);
  for (const u of [KARI,FRAME_USER]) await like(2,u);
  await like(3,OLA);
  await call('/__fake/add-activity',201,'POST',{albumId:ALBUM,assetId:assetId(3),type:'comment',comment:'Fint!',userId:OLA},{},immich);
  await call(`${f.admin}/sync`,200,'POST');
  const get = async <T,>(path: string) => (await (await call(`${f.kiosk}${path}`,200)).json()) as T;

  // albums: included ones with eligible photos, by name, with a thumbnail cover
  const {albums} = await get<AlbumList>('/overview/albums');
  expect(albums.map(a => a.name)).toEqual([...albums.map(a => a.name)].sort((a,b) => a.localeCompare(b,'nn')));
  expect(albums.find(a => a.id === ALBUM)).toMatchObject({name:'Familiebilete',count:40,latestSharedAt:null});
  expect(albums.some(a => a.id === PRIVATE_ALBUM)).toBe(false);
  for (const a of albums) expect(a.cover?.thumb).toBe(`${f.kiosk}/photo/${a.cover!.id}?size=thumb`);
  const seen: string[] = []; let cursor: string | null = null, first: AlbumPage | null = null;
  do {
    const page: AlbumPage = await get<AlbumPage>(`/overview/albums/${ALBUM}?limit=15${cursor ? `&cursor=${cursor}` : ''}`);
    first ??= page; if (cursor) expect(page.album).toBeUndefined();
    seen.push(...page.photos.map(p => p.id)); cursor = page.nextCursor;
  } while (cursor);
  expect(first!.album).toMatchObject({id:ALBUM,count:40});
  expect(new Set(seen).size).toBe(40);
  await call(`${f.kiosk}/overview/albums/${PRIVATE_ALBUM}`,404);
  await call(`${f.kiosk}/overview/albums/${ALBUM}?limit=121`,400);

  // likes: everyone's (the frame's own too), filtered by person, sorted by count
  const most = await get<LikedPage>('/overview/liked?who=all&sort=most');
  expect(most.photos.map(p => [p.id,p.likes])).toEqual([[assetId(1),4],[assetId(2),2],[assetId(3),1]]);
  expect(most.photos[0]!.likedBy).toHaveLength(4);
  expect(most.people![0]).toMatchObject({id:FRAME_USER,isMine:true,count:2});
  expect(most.people!.find(p => p.id === KARI)).toMatchObject({name:'Kari',count:2,isMine:false});
  expect((await get<LikedPage>('/overview/liked?who=mine')).photos.map(p => p.id).sort()).toEqual([assetId(1),assetId(2)]);
  expect((await get<LikedPage>(`/overview/liked?who=${OLA}`)).photos.map(p => p.id).sort()).toEqual([assetId(1),assetId(3)]);
  const paged = await get<LikedPage>('/overview/liked?sort=most&limit=2');
  expect(paged.photos).toHaveLength(2);
  const rest = await get<LikedPage>(`/overview/liked?sort=most&limit=2&cursor=${paged.nextCursor}`);
  expect(rest).toMatchObject({nextCursor:null,photos:[{id:assetId(3)}]}); expect(rest.people).toBeUndefined();
  for (const q of ['?sort=best','?who=%3Cx%3E','?cursor=%%%','?limit=61']) await call(`${f.kiosk}/overview/liked${q}`,400);
  // the frame's own like shows at once (before the next poll); unliking removes it
  const mine = await (await call(`${f.kiosk}/activity`,201,'POST',{type:'like',assetId:assetId(5)})).json() as FrameActivity;
  expect((await get<LikedPage>('/overview/liked?who=mine')).photos.map(p => p.id)).toContain(assetId(5));
  await call(`${f.kiosk}/activity/${mine.id}`,204,'DELETE');
  expect((await get<LikedPage>('/overview/liked?who=mine')).photos.map(p => p.id)).not.toContain(assetId(5));
  // a like that arrives later is mirrored by the poller
  await like(4,KARI);
  await expect.poll(async () => (await get<LikedPage>(`/overview/liked?who=${KARI}`)).photos.map(p => p.id), {timeout:4000}).toContain(assetId(4));

  // history: likes and comments by others plus batches of new shares, newest first
  clock += 60_000;
  const {assetId:added} = await (await call('/__fake/add-asset-to-album',201,'POST',{albumId:ALBUM},{},immich)).json() as {assetId:string};
  await call(`${f.admin}/sync`,200,'POST');
  const hist = await get<HistoryPage>('/overview/history?limit=50');
  // (the fake stamps activity with the real clock, the server's clock is fixed: check the share by kind)
  expect(hist.items.filter(i => i.kind === 'share')).toHaveLength(1);
  expect(hist.items.find(i => i.kind === 'share')).toMatchObject({kind:'share',count:1,user:{name:'Marit'},albumName:'Familiebilete',photos:[{id:added}]});
  expect(hist.items.filter(i => i.kind !== 'share').every(i => i.user.id !== FRAME_USER)).toBe(true);
  expect(hist.items.some(i => i.kind === 'comment' && i.comment === 'Fint!')).toBe(true);
  const h1 = await get<HistoryPage>('/overview/history?limit=2');
  const h2 = await get<HistoryPage>(`/overview/history?limit=50&cursor=${h1.nextCursor}`);
  expect([...h1.items,...h2.items].map(i => i.id)).toEqual(hist.items.map(i => i.id));
  for (const q of ['?limit=0','?cursor=bm9wZQ']) await call(`${f.kiosk}/overview/history${q}`,400);
  const body = JSON.stringify([albums,most,hist]);
  expect(body).not.toContain(immich); expect(body).not.toContain(FRAME_KEY);

  // hidden photos on the display: list with display thumbnails, show again (not from the admin preview)
  await call(`${f.kiosk}/status`,204,'POST',{viewport:{width:800,height:600,dpr:1},themeId:'galleriveggen',chapterId:null,visibleAssetIds:[assetId(2),assetId(3)],fps:null,userAgent:'t',evening:false});
  await call(`${f.kiosk}/photo/${assetId(2)}/hide`,204,'POST');
  // the last status report forgets it (the admin's frame list shows its first visible photo)
  expect((await (await call(`${f.admin}/status`,200)).json() as {visibleAssetIds:string[]}).visibleAssetIds).toEqual([assetId(3)]);
  const hidden = await get<DisplayHiddenPhoto[]>('/hidden');
  expect(hidden).toMatchObject([{assetId:assetId(2),source:'display',thumb:`${f.kiosk}/hidden/${assetId(2)}/photo`}]);
  expect((await call(hidden[0]!.thumb!,200)).headers.get('content-type')).toBe('image/jpeg');
  await call(`${f.kiosk}/photo/${assetId(2)}`,404);
  await call(`${f.kiosk}/hidden/${assetId(5)}/photo`,404);
  expect((await get<LikedPage>('/overview/liked?who=mine')).photos.map(p => p.id)).not.toContain(assetId(2));
  await call(`${f.kiosk}/hidden/${assetId(2)}`,204,'DELETE',undefined,{'X-Frame-Preview':'1'});
  await call(`${f.kiosk}/hidden/${assetId(2)}`,403,'DELETE',undefined,{Origin:'https://elsewhere.invalid'});
  expect(await get<DisplayHiddenPhoto[]>('/hidden')).toHaveLength(1);
  await call(`${f.kiosk}/hidden/${assetId(2)}`,204,'DELETE');
  await call(`${f.kiosk}/hidden/${assetId(2)}`,404,'DELETE');
  expect(await get<DisplayHiddenPhoto[]>('/hidden')).toEqual([]);
  await call(`${f.kiosk}/photo/${assetId(2)}`,200);
  await call('/api/f/wrong/hidden',404); await call('/api/f/wrong/overview/albums',404);

  // excluding the album drops its albums card and likes
  await call(`${f.admin}/albums/${ALBUM}`,200,'PATCH',{excluded:true});
  await call(`${f.admin}/sync`,200,'POST');
  expect((await get<AlbumList>('/overview/albums')).albums.some(a => a.id === ALBUM)).toBe(false);
  expect((await get<LikedPage>('/overview/liked')).photos.filter(p => [assetId(1),assetId(3)].includes(p.id))).toEqual([]);
});

it('has no frame-wide pause: legacy pause endpoints are gone and a stored pause flag is ignored', async () => {
  await onboard(); const f = await frame(), other = await frame();
  const auth = {Authorization:`Bearer ${f.controlToken}`};
  const config = async () => ((await (await call(`${f.kiosk}/config`,200)).json()) as KioskConfig).overrides;
  const sse = nextEvent(await call(`${f.kiosk}/events`,200));
  try {
    // pause is per display (decision 0012): the display endpoint is gone and HA's commands are invalid
    await call(`${f.kiosk}/control`,404,'POST',{cmd:'pause'});
    for (const cmd of ['pause','resume']) expect(await (await call(`/api/control/${f.id}`,400,'POST',{cmd},auth)).json()).toEqual({error:'invalid_request'});
    // an override row written by an older server still carries paused:true; nobody may see or restore it
    runtime.service.store.run('UPDATE frames SET control_overrides=? WHERE id=?',JSON.stringify({evening:null,theme:null,dim:null,paused:true}),f.id);
    expect(await config()).toEqual(DEFAULT_FRAME_OVERRIDES);
    expect(await (await call(`/api/control/${f.id}/state`,200,'GET',undefined,auth)).json()).not.toHaveProperty('paused');
    await call(`/api/control/${f.id}`,204,'POST',{cmd:'dim',value:0.5},auth);
    expect(await sse.next('control')).toEqual({type:'control',command:{cmd:'dim',value:0.5}});
    expect(JSON.parse(runtime.service.store.get<{o:string}>('SELECT control_overrides AS o FROM frames WHERE id=?',f.id)!.o)).toEqual({evening:null,theme:null,dim:0.5});
    // per-frame rate limit on the display endpoints
    let limited = false;
    for (let i = 0; i < 260 && !limited; i++) limited = (await fetch(`${origin}${f.kiosk}/notifications?limit=0`)).status === 429;
    expect(limited).toBe(true);
    await call(`${other.kiosk}/notifications?limit=0`,200);
  } finally { await sse.close(); }
});

it('keeps per-device overrides that inherit the frame defaults, and fans device changes out (decision 0019)', async () => {
  await onboard();
  const f = await frame();
  const a = 'deviceA_0123456789', b = 'deviceB_0123456789';
  const configOf = async (id?: string, extra: HeadersInit = {}) =>
    await (await call(`${f.kiosk}/config${id ? `?device=${id}` : ''}`,200,'GET',undefined,extra)).json() as KioskConfig;
  // two browsers of the same display URL register as two devices with default names
  expect((await configOf(a)).device).toMatchObject({id:a,name:'Eining 1',overrides:{}});
  expect((await configOf(b)).device).toMatchObject({id:b,name:'Eining 2',overrides:{}});
  // the admin preview and a plain config fetch are no device
  expect((await configOf(undefined)).device).toBeUndefined();
  expect((await configOf('previewDevice_123',{'X-Frame-Preview':'1'})).device).toBeUndefined();
  await call(`${f.kiosk}/config?device=bad`,400);
  await call(`${f.kiosk}/devices/previewDevice_123`,403,'PUT',{name:'x'},{'X-Frame-Preview':'1'});

  const sse = nextEvent(await call(`${f.kiosk}/events`,200));
  try {
    const put = await (await call(`${f.kiosk}/devices/${a}`,200,'PUT',{name:'Surface',overrides:{themeId:'stille',appearance:'dark',tempo:'roleg',dim:0.6,timeZone:'Europe/Stockholm'}})).json() as KioskDevice;
    expect(put).toMatchObject({id:a,name:'Surface',overrides:{themeId:'stille',appearance:'dark',tempo:'roleg',dim:0.6,timeZone:'Europe/Stockholm'}});
    expect(await sse.next('device')).toMatchObject({type:'device',device:{id:a,name:'Surface'}});
    for (const bad of [{overrides:{themeId:'nope'}},{overrides:{dim:0.1}},{overrides:{tempo:'fast'}},{overrides:{timeZone:'+01:00'}},{overrides:{extra:1}},{name:''}]) {
      await call(`${f.kiosk}/devices/${a}`,400,'PUT',bad);
    }
    // device A's overrides never touch the shared settings or device B
    const frameAfter = await (await call(f.admin,200)).json() as AdminFrame;
    expect(frameAfter.settings).toMatchObject({themeId:DEFAULT_FRAME_SETTINGS.themeId,tempo:'normal',timeZone:'Europe/Oslo',appearance:{mode:'schedule'}});
    expect((await configOf(b)).device!.overrides).toEqual({});
    expect((await configOf(a)).device!.overrides).toMatchObject({themeId:'stille'});

    // null clears one override (back to inherit); the admin sees and edits the same record
    await call(`${f.kiosk}/devices/${a}`,200,'PUT',{overrides:{tempo:null}});
    const listed = await (await call(`${f.admin}/devices`,200)).json() as AdminDevice[];
    expect(listed.map(d => d.id).sort()).toEqual([a,b].sort());
    expect(listed.find(d => d.id === a)!.overrides).toEqual({themeId:'stille',appearance:'dark',dim:0.6,timeZone:'Europe/Stockholm'});
    const patched = await (await call(`${f.admin}/devices/${b}`,200,'PATCH',{name:'Kjøkken',overrides:{motion:'ingen',evening:'always'}})).json() as AdminDevice;
    expect(patched).toMatchObject({id:b,name:'Kjøkken',overrides:{motion:'ingen',evening:'always'}});
    expect(await sse.next('device')).toMatchObject({device:{id:a}});
    expect(await sse.next('device')).toMatchObject({device:{id:b,name:'Kjøkken'}});
    expect((await configOf(a)).device!.overrides).not.toHaveProperty('motion');

    // a status report updates the device's last report; the frame lists its devices
    const status = {viewport:{width:1440,height:960,dpr:1.5},themeId:'stille',chapterId:null,visibleAssetIds:[],fps:null,userAgent:'Test',evening:false,deviceId:a,scheme:'dark'};
    await call(`${f.kiosk}/status`,204,'POST',status);
    const withDevices = await (await call(f.admin,200)).json() as AdminFrame;
    expect(withDevices.devices.find(d => d.id === a)!.status).toMatchObject({themeId:'stille',scheme:'dark',viewport:{width:1440}});
    // settings from older admin clients (no appearance, evening.enabled) still save and upgrade
    const legacy = {...DEFAULT_FRAME_SETTINGS, appearance:undefined, evening:{enabled:false,start:'20:00',end:'07:00',themeId:'kino',dim:0.8}};
    const saved = await (await call(f.admin,200,'PATCH',{settings:legacy})).json() as AdminFrame;
    expect(saved.settings).toMatchObject({evening:{mode:'never',themeId:'kino'},appearance:{mode:'light'}});

    await call(`${f.admin}/devices/${b}`,204,'DELETE');
    await call(`${f.admin}/devices/${b}`,404,'PATCH',{name:'x'});
    expect((await (await call(`${f.admin}/devices`,200)).json() as AdminDevice[]).map(d => d.id)).toEqual([a]);
  } finally { await sse.close(); }
});
