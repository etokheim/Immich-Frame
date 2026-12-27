/** Live photos (decision 0022): clip conversion, the clip cache, the motion endpoint, and the livePhotos setting. */
import { serve } from '@hono/node-server';
import { execFileSync, spawnSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { createServer as createHttp, request } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminFrame, KioskConfig, KioskDevice, NotificationList, TimelinePage } from '@frame/shared';
import { ALBUM, assetId, createFakeImmich, FRAME_KEY, LIVE_CORRUPT, LIVE_LANDSCAPE, LIVE_PORTRAIT, OLA, videoId } from '@frame/fake-immich';
import { ClipService, ClipUnavailable, type Clip } from '../src/clips.js';
import { readConfig } from '../src/config.js';
import { ImmichClient } from '../src/immich.js';
import { createServer } from '../src/index.js';
import { byteRange } from '../src/motion.js';

const FIXED = Date.parse('2026-12-14T07:00:00Z');
const FFMPEG = process.env.FFMPEG_PATH ?? 'ffmpeg';
const hasFfmpeg = [FFMPEG, 'ffprobe'].every(tool => spawnSync(tool, ['-version']).status === 0);
if (!hasFfmpeg) console.warn('SKIPPED: the live photo conversion tests need ffmpeg and ffprobe on the PATH');
const withFfmpeg = describe.skipIf(!hasFfmpeg);
const fixture = (name: string) => fileURLToPath(new URL(`../../../tools/fake-immich/clips/${name}`, import.meta.url));
const loads = (name: string) => (file: string) => copyFile(fixture(name), file);

let dir: string, clock: number;
let sockets: {close(): unknown; closeAllConnections?(): void}[], closers: (() => Promise<unknown>)[];
beforeEach(async () => {
  sockets = []; closers = []; clock = FIXED;
  const parent = resolve('data'); await mkdir(parent, {recursive: true}); dir = await mkdtemp(join(parent, 'clips-'));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  for (const s of sockets) { s.close(); s.closeAllConnections?.(); }
  for (const close of closers) await close();
  vi.restoreAllMocks();
  await rm(dir, {recursive: true, force: true});
});
/** An ffmpeg that notes each conversion in `count`, then runs `before` (shell), then the real one. */
async function wrapper(before = '') {
  const path = join(dir, 'ffmpeg.sh');
  await writeFile(path, `#!/bin/sh\ncase "$*" in *libx264*) echo x >> '${dir}/count'; env > '${dir}/env'; ${before || ':'};; esac\nexec '${FFMPEG}' "$@"\n`);
  await chmod(path, 0o755);
  return path;
}
const conversions = () => existsSync(join(dir, 'count')) ? readFileSync(join(dir, 'count'), 'utf8').trim().split('\n').length : 0;
function clipService(o: {maxBytes?: number; ffmpeg?: string; convertMs?: number} = {}) {
  const service = new ClipService({dir: join(dir, 'clips'), maxBytes: 64 * 1024 ** 2, ffmpeg: FFMPEG, now: () => clock, ...o});
  closers.push(() => service.close());
  return service;
}
const bytesOf = async (clip: Clip) => Buffer.from(await new Response(clip.stream(0, clip.size - 1)).arrayBuffer());
const stored = () => readdirSync(join(dir, 'clips')).filter(name => name !== 'tmp');
const temporary = () => existsSync(join(dir, 'clips', 'tmp')) ? readdirSync(join(dir, 'clips', 'tmp')) : [];
const openFiles = () => readdirSync('/proc/self/fd').filter(fd => { try { return readlinkSync(`/proc/self/fd/${fd}`).includes(join(dir, 'clips')); } catch { return false; } }).length;
type Probe = {streams: {codec_type: string; codec_name: string; profile: string; level: number; pix_fmt: string; color_range: string; width: number; height: number; avg_frame_rate: string; side_data_list?: unknown[]; tags?: Record<string, string>}[]; format: {duration: string; tags?: Record<string, string>}};
async function probe(bytes: Buffer): Promise<Probe> {
  const file = join(dir, 'probe.mp4'); await writeFile(file, bytes);
  return JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], {encoding: 'utf8'}));
}
/** A test clip in the format iPhones use, from an ffmpeg test source. */
const source = async (lavfi: string, ...args: string[]) => {
  const file = join(dir, 'source.mov');
  execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', lavfi, '-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error', '-tag:v', 'hvc1', ...args, file]);
  return (to: string) => copyFile(file, to);
};
/** Average luma of the four quarters of the first frame: enough to tell which way up a picture is. */
const quarters = (file: string) => [...execFileSync(FFMPEG, ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', 'scale=2:2:flags=area,format=gray', '-f', 'rawvideo', '-'])];

describe('byte ranges', () => {
  it('reads single ranges, ignores what it does not support, and refuses ranges outside the clip', () => {
    expect(byteRange('bytes=0-1', 100)).toEqual({start: 0, end: 1});
    expect(byteRange('bytes=10-', 100)).toEqual({start: 10, end: 99});
    expect(byteRange('bytes=10-5000', 100)).toEqual({start: 10, end: 99});
    expect(byteRange('bytes=-10', 100)).toEqual({start: 90, end: 99});
    expect(byteRange('bytes=-500', 100)).toEqual({start: 0, end: 99});
    for (const ignored of [undefined, '', 'bytes=-', 'bytes=5-2', 'bytes=0-1,4-5', 'items=0-1', 'bytes=a-b']) expect(byteRange(ignored, 100)).toBeNull();
    for (const outside of ['bytes=100-', 'bytes=100-200', 'bytes=-0']) expect(byteRange(outside, 100)).toBe('none');
  });
});

withFfmpeg('clip conversion', () => {
  it('makes a small silent H.264 MP4 without metadata from an iPhone-like clip', async () => {
    const original = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', fixture('landscape.mov')], {encoding: 'utf8'})) as Probe;
    expect(original.streams.map(s => s.codec_name)).toEqual(['hevc', 'aac']);
    expect(JSON.stringify(original.format.tags)).toContain('+59.9100+010.7500');
    const bytes = await bytesOf(await clipService().open('a', loads('landscape.mov')));
    const {streams, format} = await probe(bytes);
    expect(streams).toHaveLength(1);
    expect(streams[0]).toMatchObject({codec_type: 'video', codec_name: 'h264', profile: 'High', level: 40, pix_fmt: 'yuv420p', color_range: 'tv', width: 960, height: 720, avg_frame_rate: '30/1'});
    expect(Number(format.duration)).toBeCloseTo(2.5, 1);
    // Only container bookkeeping is left; the place, time and camera are gone from the tags and from the bytes.
    expect(Object.keys(format.tags ?? {}).filter(k => !['major_brand', 'minor_version', 'compatible_brands'].includes(k))).toEqual([]);
    expect(Object.keys(streams[0]!.tags ?? {}).filter(k => !['language', 'handler_name', 'vendor_id', 'encoder'].includes(k))).toEqual([]);
    for (const secret of ['+59.9', 'Apple', 'quicktime']) expect(bytes.includes(secret)).toBe(false);
    // faststart: the index comes before the pictures
    expect(bytes.indexOf('moov')).toBeLessThan(bytes.indexOf('mdat'));
    expect(temporary()).toEqual([]);
  }, 30_000);
  it('applies the rotation of a portrait clip', async () => {
    const bytes = await bytesOf(await clipService().open('a', loads('portrait.mov')));
    const {streams} = await probe(bytes);
    expect(streams[0]).toMatchObject({width: 720, height: 960});
    expect(streams[0]!.side_data_list).toBeUndefined();
    const photo = quarters(fileURLToPath(new URL('../../../design/sketches/assets/photos/06-family-fishing.jpg', import.meta.url)));
    quarters(join(dir, 'probe.mp4')).forEach((luma, i) => expect(Math.abs(luma - photo[i]!)).toBeLessThan(12));
  }, 30_000);
  it('keeps at most five seconds and 30 frames a second, and takes 10-bit HDR', async () => {
    const load = await source('testsrc2=size=1440x1080:rate=60:duration=6', '-pix_fmt', 'yuv420p10le', '-color_primaries', 'bt2020', '-color_trc', 'arib-std-b67', '-colorspace', 'bt2020nc');
    const {streams, format} = await probe(await bytesOf(await clipService().open('a', load)));
    expect(streams[0]).toMatchObject({codec_name: 'h264', pix_fmt: 'yuv420p', width: 960, height: 720, avg_frame_rate: '30/1'});
    expect(Number(format.duration)).toBeGreaterThan(4.8); expect(Number(format.duration)).toBeLessThan(5.1);
  }, 60_000);
  it('never enlarges, evens out odd sizes, keeps a lower frame rate, and refuses frames that would not fit in memory', async () => {
    const service = clipService();
    const small = await probe(await bytesOf(await service.open('small', await source('testsrc2=size=321x241:rate=24:duration=1', '-pix_fmt', 'yuv444p'))));
    expect(small.streams[0]).toMatchObject({width: 320, height: 240, pix_fmt: 'yuv420p', avg_frame_rate: '24/1'});
    const largest = await probe(await bytesOf(await service.open('largest', await source('testsrc2=size=1920x1440:rate=30:duration=0.2', '-pix_fmt', 'yuv420p'))));
    expect(largest.streams[0]).toMatchObject({width: 960, height: 720});
    await expect(service.open('4k', await source('testsrc2=size=3840x2160:rate=30:duration=0.1', '-pix_fmt', 'yuv420p'))).rejects.toThrow(ClipUnavailable);
  }, 60_000);
  it('gives ffmpeg none of the server\'s environment', async () => {
    vi.stubEnv('APP_SECRET', 'must not leak');
    try { await (await clipService({ffmpeg: await wrapper()}).open('a', loads('landscape.mov'))).close(); }
    finally { vi.unstubAllEnvs(); }
    expect(readFileSync(join(dir, 'env'), 'utf8')).not.toContain('must not leak');
  }, 30_000);
  it('does not follow a playlist posing as a clip', async () => {
    const load = (file: string) => writeFile(file, `#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXTINF:3,\n${fixture('landscape.mov')}\n#EXT-X-ENDLIST\n`);
    await expect(clipService().open('a', load)).rejects.toThrow(ClipUnavailable);
  }, 30_000);
});

withFfmpeg('clip cache', () => {
  it('converts once for many simultaneous requests, then serves from disk with private file modes', async () => {
    const service = clipService({ffmpeg: await wrapper()}), load = vi.fn(loads('landscape.mov'));
    const all = await Promise.all((await Promise.all(Array.from({length: 12}, () => service.open('a', load)))).map(bytesOf));
    expect(new Set(all.map(b => b.toString('base64'))).size).toBe(1);
    expect(load).toHaveBeenCalledTimes(1); expect(conversions()).toBe(1);
    await (await service.open('a', load)).close();
    // A restarted server finds the clip too.
    await (await clipService({ffmpeg: await wrapper()}).open('a', load)).close();
    expect(load).toHaveBeenCalledTimes(1); expect(conversions()).toBe(1);
    expect(stored()).toHaveLength(1);
    expect(statSync(join(dir, 'clips')).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, 'clips', stored()[0]!)).mode & 0o777).toBe(0o600);
    expect(openFiles()).toBe(0);
  }, 30_000);
  it('runs one conversion at a time and turns away more than a few waiting ones', async () => {
    const service = clipService({ffmpeg: await wrapper()});
    let running = 0, most = 0;
    const load = async (file: string) => { most = Math.max(most, ++running); await new Promise(r => setTimeout(r, 30)); await loads('landscape.mov')(file); running--; };
    const results = await Promise.allSettled(Array.from({length: 12}, (_, i) => service.open(`clip ${i}`, load).then(c => c.close())));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(9); // one running and eight waiting
    expect(most).toBe(1);
    // Being turned away is not held against a clip.
    const rejected = results.findIndex(r => r.status === 'rejected');
    await (await service.open(`clip ${rejected}`, load)).close();
  }, 60_000);
  it('evicts the least recently used clip when the disk cache is full', async () => {
    const size = (await clipService().open('size', loads('landscape.mov')).then(async c => { await c.close(); return c.size; }));
    const service = clipService({maxBytes: Math.floor(size * 2.5)}), load = vi.fn(loads('landscape.mov'));
    await rm(join(dir, 'clips', stored()[0]!));
    const get = async (key: string) => { await (await service.open(key, load)).close(); };
    await get('a'); const [a] = stored();
    await get('b'); const b = stored().find(x => x !== a)!;
    await utimes(join(dir, 'clips', a!), 1000, 1000); await utimes(join(dir, 'clips', b), 2000, 2000);
    await get('a'); // used again, so b is now the oldest
    await get('c');
    expect(stored()).toHaveLength(2); expect(stored()).toContain(a); expect(stored()).not.toContain(b);
    expect(load).toHaveBeenCalledTimes(3);
    await get('b'); expect(load).toHaveBeenCalledTimes(4);
  }, 60_000);
  it('works with the disk cache disabled, leaving nothing on disk and converting once per playback', async () => {
    await mkdir(join(dir, 'clips')); await writeFile(join(dir, 'clips', 'a'.repeat(64)), 'from before it was disabled');
    const service = clipService({maxBytes: 0}), load = vi.fn(loads('landscape.mov'));
    expect(existsSync(join(dir, 'clips'))).toBe(false);
    const bytes = await bytesOf(await service.open('a', load));
    expect((await probe(bytes)).streams[0]!.codec_name).toBe('h264');
    const clip = await service.open('a', load);
    expect(Buffer.from(await new Response(clip.stream(4, 7)).arrayBuffer()).toString()).toBe('ftyp');
    expect(load).toHaveBeenCalledTimes(1); expect(stored()).toEqual([]); expect(temporary()).toEqual([]);
    clock += 5 * 60_000;
    await service.open('a', load); expect(load).toHaveBeenCalledTimes(2);
  }, 30_000);
  it('removes temp files after failures and at startup, and does not retry a broken clip for a while', async () => {
    await mkdir(join(dir, 'clips', 'tmp', 'clip-stale'), {recursive: true}); await writeFile(join(dir, 'clips', 'tmp', 'clip-stale', 'in'), 'x');
    const service = clipService(), load = vi.fn((file: string) => writeFile(file, 'not a film'));
    expect(temporary()).toEqual([]);
    await expect(service.open('a', load)).rejects.toThrow(ClipUnavailable);
    await expect(service.open('a', load)).rejects.toThrow(ClipUnavailable);
    expect(load).toHaveBeenCalledTimes(1); expect(temporary()).toEqual([]); expect(stored()).toEqual([]);
    clock += 11 * 60_000;
    await (await service.open('a', loads('landscape.mov'))).close();
  }, 30_000);
  it('kills a conversion that takes too long, and one that is running when the server stops', async () => {
    const slow = clipService({ffmpeg: await wrapper('exec sleep 30'), convertMs: 300}), started = Date.now();
    await expect(slow.open('a', loads('landscape.mov'))).rejects.toThrow(ClipUnavailable);
    expect(Date.now() - started).toBeLessThan(5000); expect(temporary()).toEqual([]);
    const stopping = clipService({ffmpeg: await wrapper('exec sleep 30')});
    const pending = expect(stopping.open('b', loads('landscape.mov'))).rejects.toThrow(ClipUnavailable);
    await expect.poll(conversions, {timeout: 5000}).toBe(2);
    await stopping.close(); await pending;
    expect(Date.now() - started).toBeLessThan(10_000); expect(temporary()).toEqual([]);
  }, 30_000);
});

it('looks for ffmpeg once and does not fetch clips without it', async () => {
  const service = clipService({ffmpeg: join(dir, 'no-such-ffmpeg')}), load = vi.fn(loads('landscape.mov'));
  for (const key of ['a', 'b', 'a']) await expect(service.open(key, load)).rejects.toThrow(ClipUnavailable);
  expect(load).not.toHaveBeenCalled(); expect(console.warn).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(dir);
});

async function listen(fetch: Parameters<typeof serve>[0]['fetch']) {
  const server = serve({fetch, port: 0, hostname: '127.0.0.1'});
  sockets.push(server as (typeof sockets)[number]);
  if (!server.listening) await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('clip download', () => {
  it('streams the clip to a private file with the viewer key and reports an unknown one as 404', async () => {
    const client = new ImmichClient(await listen(createFakeImmich().fetch), FRAME_KEY), file = join(dir, 'clip');
    await client.video(videoId(LIVE_PORTRAIT), file);
    expect(readFileSync(file).equals(readFileSync(fixture('portrait.mov')))).toBe(true);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    await expect(client.video(assetId(0), join(dir, 'other'))).rejects.toMatchObject({status: 404});
  });
  it('stops at the size limit, announced or not, and at its own timeout', async () => {
    let requests = 0;
    const server = createHttp((req, res) => {
      requests++;
      if (req.url!.includes('announced')) res.writeHead(200, {'Content-Length': '5000'});
      res.write(Buffer.alloc(3000));
      if (!req.url!.includes('stalled')) res.end(Buffer.alloc(2000));
    }).listen(0, '127.0.0.1');
    await once(server, 'listening'); sockets.push(server);
    const client = new ImmichClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, 'key'), file = join(dir, 'clip');
    for (const id of ['announced', 'chunked']) await expect(client.video(id, file, {limit: 4000})).rejects.toMatchObject({status: 413});
    expect(requests).toBe(2); // not retried
    await expect(client.video('stalled', file, {timeout: 100})).rejects.toMatchObject({status: 502});
    await client.video('chunked', file); expect((await stat(file)).size).toBe(5000);
  });
});

async function app(o: {ffmpeg?: string; env?: Record<string, string>; immich?: Parameters<typeof serve>[0]['fetch']} = {}) {
  const immich = await listen(o.immich ?? createFakeImmich({admin: true}).fetch);
  const runtime = createServer({now: () => clock, workers: false, config: readConfig({APP_SECRET: 'a sample integration secret not a real credential',
    APP_URL: 'https://frame.example.invalid', DATA_DIR: dir, IMMICH_URL: immich, KIOSK_DIST: join(dir, 'kiosk'), ADMIN_DIST: join(dir, 'admin'), FFMPEG_PATH: o.ffmpeg ?? FFMPEG, ...o.env})});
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

withFfmpeg('GET /photo/{assetId}/motion', () => {
  it('serves whole clips, ranges, validators and HEAD, converting once', async () => {
    const x = await app({ffmpeg: await wrapper()}), f = await x.frame();
    const r = await x.get(f.motion(LIVE_LANDSCAPE));
    expect(r.status).toBe(200);
    expect(Object.fromEntries(r.headers)).toMatchObject({'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=86400'});
    const whole = Buffer.from(await r.arrayBuffer()), size = whole.length, etag = r.headers.get('etag')!;
    expect(r.headers.get('content-length')).toBe(String(size));
    expect((await probe(whole)).streams.map(s => s.codec_name)).toEqual(['h264']);
    const range = async (value: string, extra: Record<string, string> = {}) => {
      const part = await x.get(f.motion(LIVE_LANDSCAPE), {Range: value, ...extra});
      return {status: part.status, range: part.headers.get('content-range'), bytes: Buffer.from(await part.arrayBuffer())};
    };
    expect(await range('bytes=0-1')).toEqual({status: 206, range: `bytes 0-1/${size}`, bytes: whole.subarray(0, 2)});
    expect(await range(`bytes=${size - 5}-`)).toEqual({status: 206, range: `bytes ${size - 5}-${size - 1}/${size}`, bytes: whole.subarray(-5)});
    expect(await range('bytes=-7')).toMatchObject({status: 206, bytes: whole.subarray(-7)});
    expect(await range(`bytes=${size}-`)).toMatchObject({status: 416, range: `bytes */${size}`});
    expect(await range('bytes=0-1', {'If-Range': etag})).toMatchObject({status: 206});
    expect((await range('bytes=0-1', {'If-Range': '"older"'}))).toMatchObject({status: 200, range: null});
    const same = await x.get(f.motion(LIVE_LANDSCAPE), {'If-None-Match': etag});
    expect(same.status).toBe(304); expect(same.headers.get('etag')).toBe(etag);
    const head = await x.get(f.motion(LIVE_LANDSCAPE), {}, 'HEAD');
    expect(head.status).toBe(200); expect(head.headers.get('content-length')).toBe(String(size)); expect(await head.text()).toBe('');
    expect(conversions()).toBe(1);
    await expect.poll(openFiles).toBe(0);
  }, 30_000);
  it('announces clips on photos, and answers 404 without one and 503 for a broken one', async () => {
    const x = await app({ffmpeg: await wrapper()}), f = await x.frame();
    const {photos} = await x.call<TimelinePage>(`${f.kiosk}/timeline?limit=120`, 200);
    expect(photos.filter(p => p.motion).map(p => [p.id, p.motion!.src]).sort()).toEqual([LIVE_PORTRAIT, LIVE_LANDSCAPE, LIVE_CORRUPT].map(id => [id, f.motion(id)]).sort());
    expect(photos.find(p => p.id === assetId(0))!.motion).toBeNull();
    expect(await x.call(f.motion(assetId(0)), 404)).toEqual({error: 'no_motion'});
    // The client cannot name a video, only a still.
    expect(await x.call(f.motion(videoId(LIVE_LANDSCAPE)), 404)).toEqual({error: 'unknown_asset'});
    for (let i = 0; i < 2; i++) {
      const r = await x.get(f.motion(LIVE_CORRUPT));
      expect(r.status).toBe(503); expect(await r.json()).toEqual({error: 'motion_unavailable'}); expect(r.headers.get('cache-control')).toBe('private, no-store');
    }
    expect(conversions()).toBe(1);
  }, 30_000);
  it('refuses hidden photos and other frames\' photos, also when hidden during the conversion', async () => {
    const x = await app({ffmpeg: await wrapper(`while [ ! -e '${dir}/go' ]; do sleep 0.05; done`)}), f = await x.frame(), other = await x.frame('Hytta');
    await x.call(`${other.admin}/albums/${ALBUM}`, 200, 'PATCH', {excluded: true}); await x.call(`${other.admin}/sync`, 200, 'POST');
    expect(await x.call(other.motion(LIVE_PORTRAIT), 404)).toEqual({error: 'unknown_asset'});
    expect(await x.call('/api/f/wrong/photo/x/motion', 404)).toEqual({error: 'unknown_frame'});
    const pending = x.get(f.motion(LIVE_PORTRAIT));
    await expect.poll(conversions, {timeout: 10_000}).toBe(1);
    await x.call(`${f.kiosk}/photo/${LIVE_PORTRAIT}/hide`, 204, 'POST');
    await writeFile(join(dir, 'go'), '');
    expect((await pending).status).toBe(404);
    await x.call(f.motion(LIVE_PORTRAIT), 404);
    expect(openFiles()).toBe(0);
    // Like a hidden photo's preview, the clip stays in the cache and is there when the photo is shown again.
    await x.call(`${f.kiosk}/hidden/${LIVE_PORTRAIT}`, 204, 'DELETE');
    expect((await x.get(f.motion(LIVE_PORTRAIT))).status).toBe(200); expect(conversions()).toBe(1);
  }, 30_000);
  it('closes the file when the client goes away, before or during the answer', async () => {
    const x = await app({ffmpeg: await wrapper('sleep 0.5')}), f = await x.frame();
    const early = new AbortController(), gone = fetch(x.origin + f.motion(LIVE_LANDSCAPE), {signal: early.signal}).catch(() => 'aborted');
    await expect.poll(conversions, {timeout: 10_000}).toBe(1);
    early.abort(); expect(await gone).toBe('aborted');
    // The work is not wasted: the clip is ready for the next scene.
    await expect.poll(stored, {timeout: 10_000}).toHaveLength(1);
    // A clip larger than the socket buffers, so that the answer is still going when the client leaves.
    const cached = join(dir, 'clips', stored()[0]!); await writeFile(cached, Buffer.alloc(32 * 1024 ** 2));
    for (let i = 0; i < 5; i++) await new Promise<void>((done, fail) => {
      const req = request(x.origin + f.motion(LIVE_LANDSCAPE), res => { res.once('data', () => { expect(openFiles()).toBeGreaterThan(0); req.destroy(); done(); }); }).on('error', e => { if (!req.destroyed) fail(e); });
      req.end();
    });
    await expect.poll(openFiles, {timeout: 5000}).toBe(0);
    expect(conversions()).toBe(1);
  }, 30_000);
  it('limits requests per frame', async () => {
    const x = await app(), f = await x.frame(), other = await x.frame('Hytta');
    for (let i = 0; i < 240; i++) await x.call(f.motion(assetId(0)), 404);
    const r = await x.get(f.motion(assetId(0)));
    expect(r.status).toBe(429); expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
    await x.call(other.motion(assetId(0)), 404); await x.call(`${f.kiosk}/timeline`, 200);
  }, 30_000);
});

it('answers 503 without ffmpeg while photos keep working', async () => {
  const x = await app({ffmpeg: join(dir, 'no-such-ffmpeg')}), f = await x.frame();
  expect(await x.call(f.motion(LIVE_LANDSCAPE), 503)).toEqual({error: 'motion_unavailable'});
  expect((await x.get(`${f.kiosk}/photo/${LIVE_LANDSCAPE}`)).status).toBe(200);
});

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
