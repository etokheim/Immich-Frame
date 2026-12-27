/** Live photos (decision 0022): the motion endpoint, which passes on Immich's own encoded clip, and the livePhotos setting. */
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AdminFrame, KioskConfig, KioskDevice, NotificationList, TimelinePage } from '@frame/shared';
import { ALBUM, assetId, createFakeImmich, FRAME_KEY, LIVE_LANDSCAPE, LIVE_PORTRAIT, LIVE_UNCONVERTED, OLA, videoId } from '@frame/fake-immich';
import { readConfig } from '../src/config.js';
import { createServer } from '../src/index.js';

const FIXED = Date.parse('2026-12-14T07:00:00Z');
const whole = readFileSync(fileURLToPath(new URL('../../../tools/fake-immich/clips/landscape.mp4', import.meta.url)));
const PLAYBACK = '/video/playback';

let dir: string, clock: number;
let sockets: {close(): unknown; closeAllConnections?(): void}[], closers: (() => Promise<unknown>)[];
beforeEach(async () => {
  sockets = []; closers = []; clock = FIXED;
  const parent = resolve('data'); await mkdir(parent, {recursive: true}); dir = await mkdtemp(join(parent, 'motion-'));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  for (const s of sockets) { s.close(); s.closeAllConnections?.(); }
  for (const close of closers) await close();
  vi.restoreAllMocks();
  await rm(dir, {recursive: true, force: true});
});
async function listen(fetch: Parameters<typeof serve>[0]['fetch']) {
  const server = serve({fetch, port: 0, hostname: '127.0.0.1'});
  sockets.push(server as (typeof sockets)[number]);
  if (!server.listening) await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function app(o: {immich?: Parameters<typeof serve>[0]['fetch']} = {}) {
  const immich = await listen(o.immich ?? createFakeImmich({admin: true}).fetch);
  const runtime = createServer({now: () => clock, workers: false, config: readConfig({APP_SECRET: 'a sample integration secret not a real credential',
    APP_URL: 'https://frame.example.invalid', DATA_DIR: dir, IMMICH_URL: immich, KIOSK_DIST: join(dir, 'kiosk'), ADMIN_DIST: join(dir, 'admin')})});
  closers.push(() => runtime.service.close());
  const origin = await listen(runtime.app.fetch);
  let cookie = '';
  const get = (path: string, headers: Record<string, string> = {}, method = 'GET') => fetch(origin + path, {method, headers, signal: AbortSignal.timeout(20_000)});
  async function call<T = unknown>(path: string, status: number, method = 'GET', data?: unknown, base = origin): Promise<T> {
    const r = await fetch(base + path, {method, headers: {...(base === origin && cookie ? {Cookie: cookie} : {}), ...(data === undefined ? {} : {'Content-Type': 'application/json'})}, body: data === undefined ? undefined : JSON.stringify(data)});
    if (r.status !== status) throw new Error(`${method} ${path} returned ${r.status}, expected ${status}: ${await r.text()}`);
    cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    const text = await r.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }
  await call('/api/auth/onboarding', 201, 'POST', {username: 'kari', password: 'test-only passphrase'});
  const frame = async (name = 'Stova') => {
    const f = await call<AdminFrame>('/api/frames', 201, 'POST', {name}), admin = `/api/frames/${f.id}`, kiosk = `/api/f/${f.displayToken}`;
    await call(`${admin}/immich`, 200, 'PUT', {apiKey: FRAME_KEY});
    await call(`${admin}/sync`, 200, 'POST');
    return {id: f.id, token: f.displayToken, admin, kiosk, motion: (id: string) => `${kiosk}/photo/${id}/motion`};
  };
  return {runtime, origin, immich, get, call, frame};
}

/** The fake Immich, with `playback` answering for the clips instead (it may call the real one). */
const immichWith = (playback: (req: Request, next: () => Promise<Response>) => Response | Promise<Response>) => {
  const fake = createFakeImmich({admin: true});
  return (req: Request) => { const next = async () => fake.fetch(req); return new URL(req.url).pathname.endsWith(PLAYBACK) ? playback(req, next) : next(); };
};

it("passes on Immich's MP4: whole, ranges and HEAD", async () => {
  const asked: (string | null)[] = [];
  const x = await app({immich: immichWith((req, next) => { asked.push(req.headers.get('range')); return next(); })}), f = await x.frame();
  const size = whole.length;
  const r = await x.get(f.motion(LIVE_LANDSCAPE));
  expect(r.status).toBe(200);
  expect(Object.fromEntries(r.headers)).toMatchObject({'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=86400', 'content-length': String(size)});
  expect(Buffer.from(await r.arrayBuffer()).equals(whole)).toBe(true);
  const range = async (value: string, extra: Record<string, string> = {}) => {
    const part = await x.get(f.motion(LIVE_LANDSCAPE), {Range: value, ...extra});
    return {status: part.status, range: part.headers.get('content-range'), bytes: Buffer.from(await part.arrayBuffer())};
  };
  expect(await range('bytes=0-1')).toEqual({status: 206, range: `bytes 0-1/${size}`, bytes: whole.subarray(0, 2)});
  expect(await range(`bytes=${size - 5}-`)).toEqual({status: 206, range: `bytes ${size - 5}-${size - 1}/${size}`, bytes: whole.subarray(-5)});
  expect(await range(`bytes=${size}-`)).toMatchObject({status: 416});
  // Several ranges, nonsense and If-Range get the whole clip, and are not passed to Immich.
  asked.length = 0;
  for (const [value, extra] of [['bytes=0-1,4-5', {}], ['lines=1-2', {}], ['bytes=0-1', {'If-Range': r.headers.get('etag')!}]] as const) expect(await range(value, extra)).toMatchObject({status: 200, range: null});
  expect(asked).toEqual([null, null, null]);
  const head = await x.get(f.motion(LIVE_LANDSCAPE), {}, 'HEAD');
  expect(head.status).toBe(200); expect(head.headers.get('content-length')).toBe(String(size)); expect(await head.text()).toBe('');
});

it('announces clips on photos, and answers 404 without one and 503 until Immich has converted it', async () => {
  const x = await app(), f = await x.frame();
  const {photos} = await x.call<TimelinePage>(`${f.kiosk}/timeline?limit=120`, 200);
  expect(photos.filter(p => p.motion).map(p => [p.id, p.motion!.src]).sort()).toEqual([LIVE_PORTRAIT, LIVE_LANDSCAPE, LIVE_UNCONVERTED].map(id => [id, f.motion(id)]).sort());
  expect(photos.find(p => p.id === assetId(0))!.motion).toBeNull();
  expect(await x.call(f.motion(assetId(0)), 404)).toEqual({error: 'no_motion'});
  // The client cannot name a video, only a still.
  expect(await x.call(f.motion(videoId(LIVE_LANDSCAPE)), 404)).toEqual({error: 'unknown_asset'});
  const r = await x.get(f.motion(LIVE_UNCONVERTED));
  expect(r.status).toBe(503); expect(await r.json()).toEqual({error: 'motion_unavailable'}); expect(r.headers.get('cache-control')).toBe('private, no-store');
});

it('answers 503 when Immich fails or no longer has the clip, asking once', async () => {
  let status = 500, requests = 0;
  const x = await app({immich: immichWith(() => { requests++; return new Response('{}', {status}); })}), f = await x.frame();
  for (status of [500, 404, 403]) expect(await x.call(f.motion(LIVE_LANDSCAPE), 503)).toEqual({error: 'motion_unavailable'});
  expect(requests).toBe(3);
  expect((await x.get(`${f.kiosk}/photo/${LIVE_LANDSCAPE}`)).status).toBe(200);
});

it("refuses hidden photos and other frames' photos, also when hidden while Immich answers", async () => {
  let release = () => {}, asked = false;
  const gate = new Promise<void>(done => { release = done; });
  const x = await app({immich: immichWith(async (_req, next) => { asked = true; await gate; return next(); })}), f = await x.frame(), other = await x.frame('Hytta');
  await x.call(`${other.admin}/albums/${ALBUM}`, 200, 'PATCH', {excluded: true}); await x.call(`${other.admin}/sync`, 200, 'POST');
  expect(await x.call(other.motion(LIVE_PORTRAIT), 404)).toEqual({error: 'unknown_asset'});
  expect(await x.call('/api/f/wrong/photo/x/motion', 404)).toEqual({error: 'unknown_frame'});
  expect(asked).toBe(false);
  const pending = x.get(f.motion(LIVE_PORTRAIT));
  await expect.poll(() => asked).toBe(true);
  await x.call(`${f.kiosk}/photo/${LIVE_PORTRAIT}/hide`, 204, 'POST');
  release();
  expect((await pending).status).toBe(404);
  await x.call(f.motion(LIVE_PORTRAIT), 404);
});

it('lets go of the download from Immich when it is not passed on, or the client goes away', async () => {
  let open = 0, type = 'video/mp4';
  const endless = () => new Response(new ReadableStream({start() { open++; }, pull(c) { c.enqueue(new Uint8Array(65_536)); }, cancel() { open--; }}), {headers: {'Content-Type': type}});
  const x = await app({immich: immichWith(endless)}), f = await x.frame();
  await new Promise<void>((done, fail) => {
    const req = request(x.origin + f.motion(LIVE_LANDSCAPE), res => { res.once('data', () => { expect(open).toBe(1); req.destroy(); done(); }); }).on('error', e => { if (!req.destroyed) fail(e); });
    req.end();
  });
  await expect.poll(() => open, {timeout: 5000}).toBe(0);
  expect((await x.get(f.motion(LIVE_LANDSCAPE), {}, 'HEAD')).status).toBe(200);
  type = 'video/quicktime';
  await x.call(f.motion(LIVE_LANDSCAPE), 503);
  await expect.poll(() => open, {timeout: 5000}).toBe(0);
});

it('limits requests per frame', async () => {
  const x = await app(), f = await x.frame(), other = await x.frame('Hytta');
  for (let i = 0; i < 240; i++) await x.call(f.motion(assetId(0)), 404);
  const r = await x.get(f.motion(assetId(0)));
  expect(r.status).toBe(429); expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
  await x.call(other.motion(assetId(0)), 404); await x.call(`${f.kiosk}/timeline`, 200);
}, 30_000);

it('allows same-origin media on the kiosk pages only', async () => {
  const x = await app(), f = await x.frame(), csp = async (path: string) => (await x.get(path)).headers.get('content-security-policy');
  expect(await csp(`/f/${f.token}`)).toContain("media-src 'self';"); expect(await csp('/kiosk/offline.html')).toContain("media-src 'self';");
  for (const path of ['/', '/api/health']) expect(await csp(path)).not.toContain('media-src');
});

it('leaves live photos off on frames from before the setting, on for new ones, and lets a device decide for itself', async () => {
  const x = await app(), f = await x.frame(), device = 'device-0001';
  const config = () => x.call<KioskConfig>(`${f.kiosk}/config?device=${device}`, 200);
  expect((await config()).settings.livePhotos).toBe(true);
  x.runtime.service.store.run("UPDATE frames SET settings=json_remove(settings,'$.livePhotos') WHERE id=?", f.id);
  expect((await config()).settings.livePhotos).toBe(false);
  const override = async (livePhotos: boolean | null) => {
    await x.call<KioskDevice>(`${f.kiosk}/devices/${device}`, 200, 'PUT', {overrides: {livePhotos}});
    return (await config()).device!.overrides;
  };
  expect(await override(true)).toEqual({livePhotos: true});
  expect(await override(false)).toEqual({livePhotos: false});
  expect(await override(null)).toEqual({});
  await x.call(`${f.kiosk}/devices/${device}`, 400, 'PUT', {overrides: {livePhotos: 'yes'}});
});

it('syncs and keeps notifications when Immich 4 sends null user names', async () => {
  const fake = createFakeImmich({admin: true});
  const x = await app({immich: async req => {
    const r = await fake.fetch(req as Request);
    if (!r.headers.get('content-type')?.includes('json')) return r;
    return new Response((await r.text()).replaceAll(/"name":"(Ola|Marit)"/g, '"name":null'), {status: r.status, headers: {'Content-Type': 'application/json'}});
  }});
  const f = await x.frame();
  const {photos} = await x.call<TimelinePage>(`${f.kiosk}/timeline?limit=5`, 200);
  expect(photos).toHaveLength(5); expect(photos.every(p => p.uploader === null)).toBe(true);
  await x.runtime.service.poll(f.id);
  await x.call('/__fake/add-activity', 201, 'POST', {albumId: ALBUM, assetId: assetId(2), type: 'comment', comment: 'Fint!', userId: OLA}, x.immich);
  await x.runtime.service.poll(f.id);
  expect(await x.call<NotificationList>(`${f.kiosk}/notifications`, 200)).toMatchObject({unread: 1, items: [{comment: 'Fint!', user: {id: OLA, name: ''}}]});
  await x.call(`${f.admin}/sync`, 200, 'POST');
});
