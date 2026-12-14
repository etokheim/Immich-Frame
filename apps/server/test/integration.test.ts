import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { FrameActivity, FrameEvent, KioskConfig, PhotoActivity, ProgrammePage } from '@frame/shared';
import { DEFAULT_FRAME_SETTINGS } from '@frame/shared';
import { ALBUM, MARIT, assetId, createFakeImmich, FRAME_KEY, FRAME_USER, LIMITED_KEY, OWNER_KEY, PRIVATE_ALBUM, SECOND_ALBUM } from '@frame/fake-immich';
import { createServer } from '../src/index.js';
import { ImmichClient } from '../src/immich.js';

const FIXED = Date.parse('2026-12-14T07:00:00Z');
const password = 'test-only passphrase';
let runtime: ReturnType<typeof createServer>;
let origin: string, immich: string, dir: string, cookie: string;
let socketServers: ReturnType<typeof serve>[];
async function listen(app: {fetch: Parameters<typeof serve>[0]['fetch']}) {
  const listener = serve({fetch:app.fetch,port:0,hostname:'127.0.0.1'});
  socketServers.push(listener);
  if (!listener.listening) await new Promise<void>((resolve,reject) => {listener.once('listening',resolve); listener.once('error',reject);});
  return `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
}
beforeEach(async () => {
  socketServers = []; cookie = '';
  const parent = resolve('data'); await mkdir(parent,{recursive:true}); dir = await mkdtemp(join(parent,'integration-'));
  immich = await listen(createFakeImmich({admin:true}));
  runtime = createServer({now:() => FIXED, config:{appUrl:'https://frame.example.invalid',secret:'a sample integration secret not a real credential',dataDir:dir,
    immichUrl:immich,ancestors:"'self' https://ha.example.invalid",cacheBytes:10*1024**2,syncMs:300_000,pollMs:80,heartbeatMs:100,port:0,host:'127.0.0.1',buildId:'tests',kioskDist:join(dir,'kiosk')}});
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
async function frame(apiKey = FRAME_KEY) {
  const created = await (await call('/api/frames',201,'POST',{name:'Familieramma'})).json() as {id:string;displayToken:string;controlToken:string};
  const admin = `/api/frames/${created.id}`, kiosk = `/api/f/${created.displayToken}`;
  const configured = await (await call(`${admin}/immich`,200,'PUT',{url:immich,apiKey})).text();
  expect(configured).not.toContain(apiKey);
  expect(runtime.service.store.frame(created.id)?.api_key_enc).not.toContain(apiKey);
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
  expect(await (await call(`${f.admin}/albums`,200)).json()).toEqual(expect.arrayContaining([expect.objectContaining({id:ALBUM}),expect.objectContaining({id:SECOND_ALBUM,activityEnabled:false})]));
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
    expect(await (await call(f.admin,200)).json()).toMatchObject({status});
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

it('shows a missing Immich permission without exposing the key', async () => {
  await onboard(); const f = await frame(LIMITED_KEY);
  expect(await (await call(`${f.admin}/sync`,403,'POST')).json()).toEqual({error:'immich_error',detail:'Missing required permission: asset.read'});
  const saved = await (await call(f.admin,200)).text();
  expect(saved).toContain('Missing required permission: asset.read'); expect(saved).not.toContain(LIMITED_KEY);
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
  await call(`${f.admin}/rotate-control-token`,200,'POST');
  await call(`/api/control/${f.id}`,401,'POST',{cmd:'next'},{Authorization:`Bearer ${f.controlToken}`});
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
  expect((await viewer.albums()).map(a => a.id)).toEqual([ALBUM,SECOND_ALBUM]);
  expect((await owner.albums()).map(a => a.id)).toContain(PRIVATE_ALBUM);
  await expect(viewer.activities(PRIVATE_ALBUM)).rejects.toMatchObject({status:404});
  await expect(viewer.createActivity({albumId:PRIVATE_ALBUM,type:'like'})).rejects.toMatchObject({status:403});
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
