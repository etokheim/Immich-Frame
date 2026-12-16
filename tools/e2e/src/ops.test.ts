import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { provision, type Fixture } from './fixture.js';

let fixture: Fixture;
let browser: Browser;
before(async () => {
  fixture = await provision(false,{offlineOps:true});
  browser = await chromium.launch({args:['--disable-gpu']});
});
after(async () => {
  try { await browser?.close(); } finally { await fixture?.close(); }
});

// any theme: a photo element carries data-id (Galleriveggen, Kino, Jul, …) or data-print (Lysbilete, Stille)
const scene = '.k-themes [data-id] img, .k-themes [data-print] img';
function waitForDecodedPhoto(page: Page) {
  return page.waitForFunction(selector => [...document.querySelectorAll<HTMLImageElement>(selector)]
    .some(img => img.naturalWidth > 0 && img.getBoundingClientRect().width > 0), scene, {timeout:15_000});
}

test('accelerated kiosk soak: scenes settle and heap and DOM remain bounded', {timeout:90_000}, async t => {
  const context = await browser.newContext({viewport:{width:860,height:560}});
  t.after(() => context.close());
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const cdp = await context.newCDPSession(page);
  const nextSettled = () => page.waitForResponse(r => r.url().endsWith(`${fixture.kiosk}/shown`) && r.status() === 204,{timeout:10_000});
  await page.clock.install();
  await Promise.all([nextSettled(),page.goto(fixture.frame.displayUrl)]);
  const samples: {heap:number; nodes:number; live:number}[] = [];
  const unique = new Set<string>();
  let programmePages = 0;
  page.on('response', r => { if (r.url().includes(`${fixture.kiosk}/programme?`) && r.ok()) programmePages++; });
  // Fast-forward only once the last transition completed (the director sends /shown after enter()).
  // Hold timers fire normally; WAAPI transitions, real images, network, and the worker are not mocked.
  for (let i = 1; i <= 48; i++) {
    const settled = nextSettled();
    await page.clock.fastForward(24_000);
    const request = (await settled).request().postDataJSON() as {assetIds:string[]};
    assert.ok(request.assetIds.length > 0, `Scene ${i} has photos`);
    unique.add(request.assetIds.join(','));
    if (i % 8 === 0) {
      await waitForDecodedPhoto(page);
      await cdp.send('HeapProfiler.collectGarbage');
      const {usedSize:heap} = await cdp.send('Runtime.getHeapUsage');
      const {nodes} = await cdp.send('Memory.getDOMCounters');
      const live = await page.locator('*').count();
      samples.push({heap,nodes,live});
    }
  }
  t.diagnostic(`48 settled scenes; ${unique.size} unique scenes; ${programmePages} programme fetches; post-GC samples ${JSON.stringify(samples)}`);
  assert.ok(unique.size >= 8, 'Playback must visit multiple real scenes');
  assert.ok(programmePages >= 3, 'Soak must cross multiple programme fetches');
  assert.deepEqual(errors,[]);
  // Discard warmup (decoded-photo LRU and 24-scene navigation history fill). Allow bounded noise
  // for JIT, theme compositions and decoded images, but reject sustained growth after warmup.
  const baseline = samples[2]!;
  for (const sample of samples.slice(3)) {
    assert.ok(sample.heap <= baseline.heap + 1_048_576, 'Post-GC JS heap exceeded warm baseline + 1 MiB');
    assert.ok(sample.nodes <= baseline.nodes + 225, 'Post-GC DOM nodes exceeded warm baseline + 225');
    assert.ok(sample.live <= baseline.live + 50, 'Connected DOM nodes exceeded warm baseline + 50');
  }
});

test('offline kiosk reloads, replays decoded cached photos, and invalidates revoked frames', {timeout:90_000}, async t => {
  const context = await browser.newContext({viewport:{width:860,height:560}});
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(fixture.frame.displayUrl);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  // Inspect the real worker cache to wait for warmup and verify both metadata and preview bytes.
  const snapshot = (kiosk: string) => (async () => {
    const names = (await caches.keys()).filter(key => key.startsWith('frame-kiosk-'));
    const name = names[0];
    if (!name) return null;
    const cache = await caches.open(name);
    const state = await (await cache.match(`${kiosk}/programme`))?.json() as
      {chapters: {id:string; photos:{id:string;src:string}[]}[];sizes:Record<string,number>} | undefined;
    if (!state || state.chapters.length < 2 || Object.keys(state.sizes).length < 3) return null;
    return {name, versions:names.length, chapters:state.chapters.length, bytes:Object.values(state.sizes).reduce((sum,n) => sum+n,0),
      photo:Object.keys(state.sizes)[0]!};
  })();
  const warm = async () => {
    for (let i = 0; i < 120; i++) {
      const cache = await page.evaluate(snapshot,fixture.kiosk);
      if (cache) return cache;
      await new Promise(resolve => setTimeout(resolve,250));
    }
    assert.fail('The real worker must warm the persistent programme and previews');
  };
  const cache = await warm();
  assert.equal(cache.versions,1);
  assert.ok(cache.chapters <= 6 && cache.bytes <= 32 * 1024 * 1024);

  // Simulate a second deploy in the isolated static directory. Chromium must activate it and remove
  // the prior shell/private cache rather than using old cached previews under a new worker.
  const worker = join(fixture.kioskDist!,'sw.js');
  const build = await readFile(worker,'utf8');
  const deployed = build.replace(/^const VERSION = "[a-f0-9]+";/,'const VERSION = "ops-test-deploy";');
  assert.notEqual(deployed,build);
  await writeFile(worker,deployed);
  await page.evaluate(async () => {
    const changed = new Promise<void>(resolve => navigator.serviceWorker.addEventListener('controllerchange',() => resolve(),{once:true}));
    await (await navigator.serviceWorker.ready).update();
    await changed;
  });
  // Wait for activation's asynchronous CacheStorage cleanup, not just controllerchange.
  let names = await page.evaluate(() => caches.keys());
  for (let i = 0; names.includes(cache.name) && i < 50; i++) {
    await new Promise(resolve => setTimeout(resolve,100));
    names = await page.evaluate(() => caches.keys());
  }
  assert.deepEqual(names,['frame-kiosk-ops-test-deploy']);
  await page.reload({waitUntil:'domcontentloaded'});
  const warmed = await warm();
  assert.notEqual(warmed.name,cache.name);

  await context.setOffline(true);
  const reload = await page.reload({waitUntil:'domcontentloaded'});
  assert.equal(reload?.fromServiceWorker(),true,'The built shell must load offline via the worker');
  await page.locator('.k-offline').waitFor({state:'visible'});
  await waitForDecodedPhoto(page);
  const offlinePage = await page.evaluate(async path => {
    const res = await fetch(`${path}/programme?count=4`,{cache:'no-store'});
    const {offline, chapters} = await res.json() as {offline:boolean;chapters: {photos:{src:string}[]}[]};
    const checks = await Promise.all(chapters.flatMap(c => c.photos).map(async p => {
      const r = await fetch(p.src,{cache:'no-store'});
      return r.ok && (await r.blob()).size > 0;
    }));
    return {offline, checks};
  },fixture.kiosk);
  assert.equal(offlinePage.offline,true);
  assert.ok(offlinePage.checks.length >= 3 && offlinePage.checks.every(Boolean));
  await assert.rejects(page.evaluate(() => fetch('/api/health'))); // not the admin/API shell
  await context.setOffline(false);
  // Keep the app up while taking fake Immich down. Direct HTTP must fail but the worker can supply a
  // cached preview and route subsequent programme requests to the cached playlist.
  await fixture.stopUpstream!();
  const direct = await context.request.get(warmed.photo);
  assert.ok(direct.status() >= 500, 'App server cannot fetch the preview from Immich with its disk cache disabled');
  const upstreamFallback = await page.evaluate(async ({photo,path}) => {
    const r = await fetch(photo,{cache:'no-store'});
    return {photo:r.ok && (await r.blob()).size > 0, offline:(await (await fetch(`${path}/programme?count=4`)).json()).offline};
  },{photo:warmed.photo,path:fixture.kiosk});
  assert.deepEqual(upstreamFallback,{photo:true,offline:true});

  await fixture.call(`/api/frames/${fixture.frame.id}/rotate-display-token`,200,'POST');
  assert.equal(await page.evaluate(async path => (await fetch(`${path}/config`,{cache:'no-store'})).status,fixture.kiosk),404);
  const oldEntries = await page.evaluate(async path => {
    const names = await caches.keys();
    const entries = await Promise.all(names.map(async name => (await (await caches.open(name)).keys()).map(k => new URL(k.url).pathname)));
    return entries.flat().filter(key => key.startsWith(`${path}/`)).length;
  },fixture.kiosk);
  assert.equal(oldEntries,0,'An authoritative unknown-frame response purges its private cache');
});
