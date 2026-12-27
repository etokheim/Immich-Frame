/* VERSION and SHELL are injected by Vite. Scope is /f/, not the admin or API. */
const PREFIX = 'frame-kiosk-';
const CACHE = PREFIX + VERSION;
const CHAPTERS = 6, PHOTOS = 12, FRAMES = 2;
const MIB = 1024 * 1024, PHOTO_BYTES = 2 * MIB, FRAME_BYTES = 32 * MIB, JSON_BYTES = MIB;
const MAX_AGE = 7 * 86_400_000;
const ORIGIN = self.location.origin;
const display = pathname => /^\/f\/([\w-]+)$/.exec(pathname)?.[1];
const apiRoot = token => `${ORIGIN}/api/f/${token}`;
const json = value => new Response(JSON.stringify(value), {headers:{'Content-Type':'application/json','Cache-Control':'private, no-store'}});
const stateKey = token => `${apiRoot(token)}/programme`;
const configKey = token => `${apiRoot(token)}/config`;
const chapterPhotos = state => new Set(state.chapters.flatMap(c => c.photos.map(p => new URL(p.src,ORIGIN).href)));

// Retain the handle, not just its name. An in-flight fetch in the outgoing worker may
// finish after a new worker deletes the cache; reopening by name would resurrect it.
let cacheHandle;
function storage() {
  return cacheHandle ??= (async () => {
    if (!await caches.has(CACHE)) return null;
    const cache = await caches.open(CACHE);
    // A restarted outgoing worker could race between has() and open(). Never use a recreated cache.
    if (await cache.match('/kiosk/offline.html')) return cache;
    await caches.delete(CACHE);
    return null;
  })().catch(() => null);
}

self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  try {
    await cache.addAll(SHELL.map(path => new Request(path,{cache:'reload',redirect:'error'})));
    cacheHandle = Promise.resolve(cache);
  } catch (error) {
    await caches.delete(CACHE);
    throw error;
  }
  await self.skipWaiting();
})()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  await Promise.all((await caches.keys()).filter(key => key.startsWith(PREFIX) && key !== CACHE).map(key => caches.delete(key)));
  await self.clients.claim();
})()));

// Serialize disk updates, but never hold the lock while downloading previews.
let writes = Promise.resolve();
function write(job) {
  const result = writes.then(job);
  writes = result.catch(() => {});
  return result;
}
async function read(cache, token) {
  return (await cache.match(stateKey(token)))?.json();
}
const fresh = state => state && Date.now() - state.at <= MAX_AGE;
const blank = epoch => ({epoch, at:Date.now(), chapters:[], sizes:{}});
const frameTokens = async cache => (await cache.keys()).flatMap(key => {
  const token = /^\/api\/f\/([\w-]+)\/programme$/.exec(new URL(key.url).pathname)?.[1];
  return token ? [token] : [];
});
async function forget(cache, token) {
  for (const key of await cache.keys()) if (key.url.startsWith(`${apiRoot(token)}/`)) await cache.delete(key);
}
async function save(cache, token, state) {
  const urls = chapterPhotos(state);
  let bytes = 0;
  // Keep newer chapters first when the byte budget is tighter than the chapter budget.
  const sizes = {};
  for (const url of [...urls].reverse()) {
    const size = state.sizes[url];
    if (size && bytes + size <= FRAME_BYTES) { sizes[url] = size; bytes += size; }
  }
  for (const url of Object.keys(state.sizes)) if (!sizes[url]) await cache.delete(url);
  await cache.put(stateKey(token),json({...state,sizes}));
  const others = await Promise.all((await frameTokens(cache)).filter(t => t !== token).map(async t => ({t,s:await read(cache,t)})));
  others.sort((a,b) => (b.s?.at ?? 0) - (a.s?.at ?? 0));
  for (const [i,{t,s}] of others.entries()) if (i >= FRAMES-1 || !fresh(s)) await forget(cache,t);
}

async function limitedBody(response, max) {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const {value,done} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > max) return null;
      chunks.push(value);
    }
    return new Blob(chunks);
  } finally {
    // Don't wait for a cloned response's other consumer to finish.
    void reader.cancel().catch(() => {});
  }
}
const timeout = ms => {
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms);
  // Chromium 100 (the kiosk build target) predates AbortSignal.timeout().
  const controller = new AbortController();
  setTimeout(() => controller.abort(),ms);
  return controller.signal;
};
const network = (request, ms = 5_000) => fetch(request, {
  cache:'no-store', signal:timeout(ms), redirect:'error',
}).catch(() => null);
function photoUrl(token, src) {
  const root = `${apiRoot(token)}/photo/`;
  const url = new URL(src,ORIGIN);
  return url.href.startsWith(root) && /^[\w%-]+$/.test(url.href.slice(root.length)) ? url.href : null;
}

let warming, dirty;
function warm(cache) {
  dirty = true;
  return warming ??= (async () => {
    while (dirty) {
      dirty = false;
      for (const token of await frameTokens(cache)) {
        const state = await read(cache,token);
        if (!fresh(state)) continue;
        if (!await cache.match(configKey(token))) {
          const response = await network(configKey(token));
          if (response?.ok && response.headers.get('X-Frame-Cache-Epoch') === state.epoch) {
            const body = await limitedBody(response,JSON_BYTES).catch(() => null);
            if (body) await write(async () => {
              if ((await read(cache,token))?.epoch === state.epoch) {
                await cache.put(configKey(token),json(JSON.parse(await body.text())));
              }
            });
          } else void response?.body?.cancel().catch(() => {});
        }
        let bytes = Object.values(state.sizes).reduce((a,b) => a+b,0);
        for (const url of [...chapterPhotos(state)].reverse()) {
          if (dirty || bytes >= FRAME_BYTES) break;
          if (state.sizes[url]) continue;
          const response = await network(url);
          const mime = response?.headers.get('Content-Type') ?? '';
          if (response?.status !== 200 || !mime.startsWith('image/')) {
            void response?.body?.cancel().catch(() => {});
            // A transport/upstream outage is not fixed by trying every image in the snapshot.
            if (!response || response.status >= 500) break;
            continue;
          }
          const body = await limitedBody(response, Math.min(PHOTO_BYTES,FRAME_BYTES-bytes)).catch(() => null);
          if (!body?.size) continue;
          await write(async () => {
            const current = await read(cache,token);
            if (!fresh(current) || current.epoch !== state.epoch || !chapterPhotos(current).has(url)) return;
            try {
              await cache.put(url,new Response(body,{headers:{'Content-Type':mime,'Cache-Control':'private, no-store'}}));
              current.sizes[url] = body.size;
              await save(cache,token,current);
              bytes += body.size;
            } catch (error) {
              await cache.delete(url);
              throw error;
            }
          });
        }
      }
    }
  })().finally(() => { warming = undefined; });
}

async function playlist(cache, token) {
  const state = await read(cache,token);
  if (!fresh(state)) return null;
  const chapters = state.chapters.map(c => ({...c,photos:c.photos.filter(p => state.sizes[new URL(p.src,ORIGIN).href])})).filter(c => c.photos.length);
  return chapters.length ? json({chapters,empty:false,offline:true}) : null;
}
async function dropPhotos(cache, token, ids) {
  const state = await read(cache,token);
  if (!fresh(state)) return;
  const urls = new Set(ids.map(id => `${apiRoot(token)}/photo/${encodeURIComponent(id)}`));
  state.chapters = state.chapters.map(c => ({...c,photos:c.photos.filter(p => !urls.has(new URL(p.src,ORIGIN).href))})).filter(c => c.photos.length);
  await save(cache,token,state);
}
self.addEventListener('message', event => {
  if (!event.source?.url || event.data?.type !== 'photos_hidden' || !Array.isArray(event.data.ids)) return;
  const client = new URL(event.source.url), token = display(client.pathname);
  if (client.origin !== ORIGIN || !token || client.searchParams.get('preview') === '1') return;
  event.waitUntil(storage().then(cache => cache && write(() => dropPhotos(cache,token,event.data.ids.slice(0,100)))).catch(() => {}));
});

const photoOutage = new Map();
async function serve(event, url, token, part) {
  const cache = await storage();
  if (part === 'asset') return await cache?.match(event.request).catch(() => undefined) ?? fetch(event.request);
  const response = await network(event.request);
  if (!cache) return response ?? Response.error();
  if (response?.status >= 200 && response.status < 500) {
    // Transport errors and 5xx may fall back. Authorization and other authoritative responses never do.
    const epoch = response.headers.get('X-Frame-Cache-Epoch');
    if (part !== 'shell' && [401,403,404].includes(response.status)) {
      await write(() => part === 'photo' && response.status === 404 && epoch
        ? dropPhotos(cache,token,[decodeURIComponent(url.pathname.split('/').at(-1))]) : forget(cache,token)).catch(() => {});
    }
    if ((part === 'config' || part === 'programme') && response.ok && epoch) {
      // Consume a bounded copy, then install the snapshot before a new request can fall back to it.
      const body = await limitedBody(response.clone(),JSON_BYTES).catch(() => null);
      if (body) try {
        const value = JSON.parse(await body.text());
        const useOffline = await write(async () => {
          let state = await read(cache,token);
          if (!fresh(state) || state.epoch !== epoch) { await forget(cache,token); state = blank(epoch); }
          if (part === 'config') {
            await save(cache,token,state);
            await cache.put(configKey(token),json(value));
          } else {
            if (value.empty) state.chapters = [];
            else if ((photoOutage.get(token) ?? 0) > Date.now()) return true;
            else {
              const chapters = value.chapters.slice(0,10).map(c => ({...c,photos:c.photos.slice(0,PHOTOS).filter(p => photoUrl(token,p.src))}));
              const ids = new Set(chapters.map(c => c.id));
              state.chapters = [...state.chapters.filter(c => !ids.has(c.id)), ...chapters].slice(-CHAPTERS);
            }
            state.at = Date.now();
            await save(cache,token,state);
          }
          return false;
        });
        if (part === 'programme') {
          if (useOffline) {
            const offline = await playlist(cache,token);
            if (offline) { void response.body?.cancel().catch(() => {}); return offline; }
          } else event.waitUntil(warm(cache).catch(() => {}));
        }
      } catch { /* CacheStorage/parse/quota failure must not prevent online playback. */ }
    }
    return response;
  }
  try {
    if (part === 'shell' && fresh(await read(cache,token))) return await cache.match('/kiosk/offline.html') ?? response ?? Response.error();
    if (part === 'programme') return await playlist(cache,token) ?? response ?? Response.error();
    const state = await read(cache,token);
    if (fresh(state)) {
      if (part === 'config') {
        const cached = await cache.match(configKey(token));
        // Use a live device clock when booting from an old config, not the snapshot's capture time.
        if (cached) return json({...await cached.json(),now:new Date().toISOString()});
      } else if (part === 'photo') {
        for (const [id,until] of photoOutage) if (until <= Date.now()) photoOutage.delete(id);
        if (photoOutage.size >= FRAMES && !photoOutage.has(token)) photoOutage.delete(photoOutage.keys().next().value);
        photoOutage.set(token,Date.now()+30_000);
        if (state.sizes[url.href]) return await cache.match(url.href) ?? response ?? Response.error();
      }
    }
  } catch { /* Best-effort storage. */ }
  return response ?? Response.error();
}

self.addEventListener('fetch', event => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== ORIGIN) return;
  // Live photo clips (decision 0022) stay with the browser: it asks for byte ranges, which a cached or
  // re-issued response would break, and offline the still is enough.
  if (request.destination === 'video' || request.headers.has('range')) return;
  if (request.mode === 'navigate') {
    const token = display(url.pathname);
    if (token && url.searchParams.get('preview') !== '1') event.respondWith(serve(event,url,token,'shell'));
    return;
  }
  if (SHELL.includes(url.pathname) && url.pathname.startsWith('/kiosk/assets/')) {
    event.respondWith(serve(event,url,null,'asset'));
    return;
  }
  const match = /^\/api\/f\/([\w-]+)\/(config|programme|photo\/[^/]+)$/.exec(url.pathname);
  if (!match || request.headers.has('X-Frame-Preview')) return;
  const [,token,path] = match;
  const part = path.startsWith('photo/') ? 'photo' : path;
  if (part === 'photo' && !photoUrl(token,url.href)) return; // no overview thumbnails
  event.respondWith((async () => {
    const client = await self.clients.get(event.clientId);
    const source = client && new URL(client.url);
    if (!source || display(source.pathname) !== token || source.searchParams.get('preview') === '1') return fetch(request);
    return serve(event,url,token,part);
  })());
});
