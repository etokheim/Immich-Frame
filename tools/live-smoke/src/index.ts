import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { createServer } from '@frame/server';
import { readConfig } from '../../../apps/server/src/config.js';
import type { FrameActivity, PhotoActivity, ProgrammePage } from '@frame/shared';
import { requests } from './http.js';

// Live targets come from the environment (or a gitignored root .env); see .env.example.
try { process.loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url))); } catch { /* optional */ }
const fixtures = process.env.LIVE_FIXTURES_DIR ?? join(homedir(),'src/immich-frame-fixtures');
const immich = process.env.LIVE_IMMICH_URL ?? '';
const data = fileURLToPath(new URL('../../../data/', import.meta.url));
const secret = () => randomBytes(32).toString('base64url');

async function main() {
  if (!immich) throw new Error('Set LIVE_IMMICH_URL (see .env.example)');
  const key = (await readFile(join(fixtures,'.scoped-key'),'utf8')).trim();
  const {albumId} = JSON.parse(await readFile(join(fixtures,'album.json'),'utf8')) as {albumId?: string};
  if (!key || !albumId || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(albumId)) throw new Error('Missing scoped key or invalid test album ID');
  await mkdir(data,{recursive:true,mode:0o700});
  const dir = await mkdtemp(join(data,'live-smoke-'));
  try {
    const {app,service} = createServer({allowedAlbums:[albumId], workers:false, config:readConfig({APP_URL:'http://127.0.0.1',APP_SECRET:secret(),DATA_DIR:dir,
      IMMICH_URL:immich,IMAGE_CACHE_MB:'8',BUILD_ID:'live-smoke',KIOSK_DIST:join(dir,'kiosk')})});
    const server = serve({fetch:app.fetch,hostname:'127.0.0.1',port:0});
    try {
      if (!server.listening) await new Promise<void>((resolve,reject) => {server.once('listening',resolve); server.once('error',reject);});
      const req = requests(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      await req('/api/health',200);
      await req('/api/auth/onboarding',201,'POST',{username:'smoke',password:secret()});
      const frame = await (await req('/api/frames',201,'POST',{name:'Immich live smoke'})).json() as {id:string;displayToken:string};
      await req(`/api/frames/${frame.id}/immich`,200,'PUT',{url:immich,apiKey:key});
      const synced = await (await req(`/api/frames/${frame.id}/sync`,200,'POST')).json() as {assets:number;added:number};
      if (synced.assets < 1) throw new Error('The designated test album returned no photos');
      console.log(`Synced ${synced.assets} test-album photos; ${synced.added} marked new`);
      const path = `/api/f/${frame.displayToken}`;
      await req(`${path}/config`,200);
      const page = await (await req(`${path}/programme?count=10`,200)).json() as ProgrammePage;
      if (page.empty || !page.chapters.length) throw new Error('Programme returned no chapters');
      const photos = [...new Map(page.chapters.flatMap(c => c.photos).map(p => [p.id,p])).values()];
      if (!photos.length || photos.some(p => p.albumId !== albumId || !p.src.startsWith(`${path}/photo/`))) throw new Error('Programme exceeded the designated test album or did not use the local proxy');
      let liked: FrameActivity | undefined;
      for (const photo of photos) {
        if (!photo.activityEnabled) continue;
        const url = `${path}/activity?assetId=${encodeURIComponent(photo.id)}`;
        const get = async () => await (await req(url,200)).json() as PhotoActivity;
        if ((await get()).items.some(a => a.isMine && a.type === 'like')) continue;
        const response = await req(photo.src,200);
        const image = new Uint8Array(await response.arrayBuffer());
        if (!response.headers.get('Content-Type')?.match(/^image\/(jpeg|webp)$/) || image.length < 128) throw new Error('The preview did not return image bytes');
        console.log(`Programme: ${page.chapters.length} chapters; preview: ${image.length} bytes`);
        liked = await (await req(`${path}/activity`,201,'POST',{type:'like',assetId:photo.id})).json() as FrameActivity;
        try {
          if (!liked.isMine || liked.albumId !== albumId || !(await get()).items.some(a => a.id === liked?.id)) throw new Error('The created like was not found in the test album');
        } finally { await req(`${path}/activity/${liked.id}`,204,'DELETE'); }
        if ((await get()).items.some(a => a.id === liked?.id)) throw new Error('The like was not removed');
        break;
      }
      if (!liked) throw new Error('No activity-enabled test photo without an existing frame-user like');
      console.log('Scoped key: live like created, read back, deleted, and absence verified');
    } finally {
      server.close(); if ('closeAllConnections' in server) server.closeAllConnections(); await service.close();
    }
  } finally { await rm(dir,{recursive:true,force:true}); }
}
main().catch(e => { console.error(e instanceof Error ? e.message : 'Live smoke failed'); process.exitCode = 1; });
