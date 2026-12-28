import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { components } from '@frame/immich-types';
import { ALBUM, FRAME_KEY, FRAME_USER } from '@frame/fake-immich';
import { DEFAULT_FRAME_SETTINGS } from '@frame/shared';

const root = fileURLToPath(new URL('../../../', import.meta.url));
// Live-test targets come from the environment (or a gitignored root .env); see .env.example.
try { process.loadEnvFile(join(root,'.env')); } catch { /* optional */ }
const liveOrigin = process.env.LIVE_IMMICH_URL ?? '';
const liveAlbum = process.env.LIVE_IMMICH_ALBUM_ID ?? '';
export const activityPollMs = 1_000;
const secret = () => randomBytes(32).toString('base64url');

export async function launch(args: string[], env: NodeJS.ProcessEnv, ready: RegExp) {
  const child = spawn(process.execPath, args, {
    cwd: root, env: {PATH:process.env.PATH, HOME:homedir(), NODE_NO_WARNINGS:'1', ...env},
    stdio:['ignore','pipe','inherit'],
  });
  const exited = new Promise<void>(resolve => child.once('close', () => resolve()));
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    const force = setTimeout(() => child.kill('SIGKILL'),5_000).unref();
    try { await exited; } finally { clearTimeout(force); }
  };
  const stdout = createInterface({input:child.stdout});
  try {
    const port = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for loopback listener')),15_000).unref();
      child.once('error', reject);
      child.once('exit', code => reject(new Error(`Test process exited before listening (${code})`)));
      stdout.on('line', line => {
        const port = line.match(ready)?.[1];
        if (port) resolve(port);
      });
      void exited.then(() => clearTimeout(timer));
    });
    return {origin:`http://127.0.0.1:${port}`, stop};
  } catch (err) {
    await stop();
    throw err;
  } finally { stdout.close(); child.stdout.resume(); }
}

function client(origin: string, key?: string) {
  let cookie: string | undefined;
  return async <T = void>(path: string, expected: number, method = 'GET', data?: unknown, extra?: Record<string,string>): Promise<T> => {
    const response = await fetch(origin + path, {
      method, redirect:'error', signal:AbortSignal.timeout(30_000),
      headers:{...extra, ...(key ? {'x-api-key':key} : {}), ...(cookie ? {Cookie:cookie} : {}),
        ...(data === undefined ? {} : {'Content-Type':'application/json'})},
      body:data === undefined ? undefined : JSON.stringify(data),
    });
    if (response.status !== expected) {
      await response.body?.cancel();
      throw new Error(`${method} ${path.replace(/\/api\/f\/[^/]+/, '/api/f/[redacted]')} returned ${response.status}, expected ${expected}`);
    }
    cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    return expected === 204 ? undefined as T : await response.json() as T;
  };
}

type Activity = components['schemas']['ActivityResponseDto'];
type Frame = {id:string; displayToken:string; controlToken:string; displayUrl:string; settings:typeof DEFAULT_FRAME_SETTINGS};

export async function provision(live: boolean, options: { offlineOps?: boolean; haOrigin?: string } = {}) {
  const { haOrigin } = options;
  // The live target comes from LIVE_IMMICH_URL / LIVE_IMMICH_ALBUM_ID; the external fixture manifest must agree.
  const fixtures = process.env.LIVE_FIXTURES_DIR ?? join(homedir(),'src','immich-frame-fixtures');
  const albumId = live ? liveAlbum : ALBUM;
  let key = FRAME_KEY;
  if (live) {
    if (!liveOrigin || !liveAlbum) throw new Error('Set LIVE_IMMICH_URL and LIVE_IMMICH_ALBUM_ID (see .env.example)');
    const manifest = JSON.parse(await readFile(join(fixtures,'album.json'),'utf8')) as {albumId?: string};
    if (manifest.albumId !== liveAlbum) throw new Error('Unexpected live fixture album; refusing to run');
    key = (await readFile(join(fixtures,'.scoped-key'),'utf8')).trim();
    if (!key) throw new Error('The live scoped key file is empty');
  }

  const dir = await mkdtemp(join(tmpdir(),'frame-e2e-'));
  const cleanups: (() => Promise<void>)[] = [() => rm(dir,{recursive:true,force:true})];
  const close = async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  };
  try {
    const fake = live ? null : await launch(['--import','tsx','tools/fake-immich/src/cli.ts'],
      {FAKE_IMMICH_PORT:'0'}, /^Fake Immich listening on http:\/\/127\.0\.0\.1:(\d+)$/);
    if (fake) cleanups.push(fake.stop);
    const upstream = fake?.origin ?? liveOrigin;
    const api = client(upstream,key);
    const actor = await api<{id:string}>('/api/users/me',200);
    if (!live && actor.id !== FRAME_USER) throw new Error('Fake key used the wrong identity');
    const album = await api<{id:string;isActivityEnabled:boolean}>(`/api/albums/${albumId}`,200);
    if (album.id !== albumId || !album.isActivityEnabled) throw new Error('Fixture album mismatch or activity disabled');

    const kioskDist = options.offlineOps ? join(dir,'kiosk-dist') : undefined;
    if (kioskDist) await cp(join(root,'apps/kiosk/dist'),kioskDist,{recursive:true});
    const server = await launch(['apps/server/dist/server.mjs'], {
      // Isolate the deployed worker and disable the server's disk cache to exercise Immich outages.
      ...(kioskDist ? {KIOSK_DIST:kioskDist,IMAGE_CACHE_MB:'0'} : {}),
      NODE_ENV:'production', HOST:'127.0.0.1', PORT:'0', DATA_DIR:dir, APP_SECRET:secret(),
      IMMICH_URL:upstream, IMMICH_ALBUM_IDS:albumId, ACTIVITY_POLL_MS:String(live ? 60_000 : activityPollMs),
      ...(haOrigin ? { HA_ORIGIN: haOrigin } : {}),
    }, /^Frame server listening on port (\d+)$/);
    cleanups.push(server.stop);
    const call = client(server.origin);
    await call('/api/health',200);
    await call('/api/auth/onboarding',201,'POST',{username:'e2e',password:secret()});
    const frame = await call<Frame>('/api/frames',201,'POST',{name:'Playwright test frame'});
    const admin = `/api/frames/${frame.id}`, kiosk = `/api/f/${frame.displayToken}`;
    if (frame.displayUrl !== `${server.origin}/f/${frame.displayToken}`) throw new Error('App origin differs from its bound port');
    // The integration assertions exercise playback and controls, not animation timing on software GL, nor live photos:
    // Playwright's Chromium cannot decode H.264 (the harness plays them).
    await call(admin,200,'PATCH',{settings:{...frame.settings, motion:live ? frame.settings.motion : 'ingen', livePhotos:live, evening:{...frame.settings.evening, mode:'never'}}});
    const configured = await call<{frameUser:{id:string}}>(`${admin}/immich`,200,'PUT',{apiKey:key});
    if (configured.frameUser.id !== actor.id) throw new Error('Frame and direct API identities differ');
    const scope = await call<{id:string}[]>(`${admin}/albums`,200);
    if (scope.length !== 1 || scope[0]?.id !== albumId) throw new Error('Frame is not isolated to the designated test album');
    const sync = () => call<{assets:number;added:number}>(`${admin}/sync`,200,'POST');
    const synced = await sync();
    if (synced.assets < 2 || synced.added !== 0) throw new Error('Initial sync must seed at least two existing photos as old');
    return {frame, kiosk, call, close, albumId, synced, sync, actorId:actor.id,
      fakeAdmin:fake ? client(fake.origin) : null, kioskDist, stopUpstream:fake?.stop,
      activities:(assetId:string) => api<Activity[]>(`/api/activities?${new URLSearchParams({albumId,assetId})}`,200),
      deleteActivity:(id:string) => api(`/api/activities/${encodeURIComponent(id)}`,204,'DELETE'),
    };
  } catch (err) {
    await close();
    throw err;
  }
}
export type Fixture = Awaited<ReturnType<typeof provision>>;
