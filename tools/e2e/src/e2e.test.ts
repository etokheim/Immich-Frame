import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import type { AdminDevice, AdminFrame, ControlState, FrameActivity, FrameSettings, NotificationList, ProgrammePage, ProgrammePreview } from '@frame/shared';
import { KARI, MARIT, OLA } from '@frame/fake-immich';
import { activityPollMs, provision, type Fixture } from './fixture.js';

const live = process.env.FRAME_E2E_LIVE === '1';
const backend = live ? 'live Immich' : 'fake Immich';
const printSelector = '.k-themes :is([data-id], [data-print])';
const photoSelector = `${printSelector} img`;
let haOrigin: string | undefined;
let haServer: Server | undefined;
let fixture: Fixture;
let browser: Browser;

before(async () => {
  if (!live) {
    // A real loopback top document has the same browser network address space
    // as the fixture frame. A fulfilled Playwright route does not.
    haServer = createServer((_req, res) => {
      const frameUrl = fixture.frame.displayUrl;
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(`
        <style>iframe{width:48%;height:600px;border:0}</style>
        <iframe id="left" name="left" allow="screen-wake-lock" src="${frameUrl}"></iframe>
        <iframe id="right" name="right" allow="screen-wake-lock" src="${frameUrl}"></iframe>
        <script>window.ready=new Set(); addEventListener('message',e=>{
          if(e.origin!==${JSON.stringify(new URL(frameUrl).origin)}||e.data?.type!=='immich-family-frame:screen-pause-ready')return;
          for(const f of document.querySelectorAll('iframe')) if(e.source===f.contentWindow)ready.add(f.id);
        });</script>`);
    });
    const server = haServer;
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert(addr && typeof addr !== 'string');
    haOrigin = `http://127.0.0.1:${addr.port}`;
  }
  fixture = await provision(live, { haOrigin });
  browser = await chromium.launch(live ? {args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']} : {args:['--disable-gpu']});
}, {timeout:120_000});
after(async () => {
  try { await browser?.close(); } finally {
    haServer?.closeAllConnections();
    haServer?.close();
    await fixture?.close();
  }
});

async function withKiosk(width: number, height: number, run?: (page: Page) => Promise<void>) {
  const context = await browser.newContext({viewport:{width,height}, hasTouch:true});
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  try {
    // CI runners are slow (software GL, cold proxy cache): allow 60 s and count prints seen cumulatively,
    // since the first scene may legitimately hold a single photo (hovud).
    const deadline = Date.now() + 60_000;
    const response = await page.goto(fixture.frame.displayUrl,{waitUntil:'domcontentloaded',timeout:30_000});
    assert.equal(response?.status(),200);
    try {
      await page.waitForFunction(selector => {
        const w = window as unknown as { __seenPrints?: Set<string> };
        const seen = (w.__seenPrints ??= new Set<string>());
        for (const img of Array.from(document.querySelectorAll<HTMLImageElement>(selector))) {
          if (img.naturalWidth > 0 && img.getBoundingClientRect().width > 0 && getComputedStyle(img).visibility === 'visible') {
            const id = img.closest<HTMLElement>('[data-id]')?.dataset.id; if (id) seen.add(id);
          }
        }
        return seen.size >= 2 && !document.querySelector('.k-state:not([hidden])');
      },photoSelector,{timeout:Math.max(deadline - Date.now(),1), polling:250});
    } catch (error) {
      await page.screenshot({path:`e2e-failure-${width}x${height}.png`}).catch(() => undefined);
      throw error;
    }
    await run?.(page);
  } finally {
    await context.close();
    assert.deepEqual(errors,[], 'No browser console errors or uncaught page exceptions');
  }
}

async function interactions(page: Page) {
  // Boot may count a decoded photo while its incoming scene is still transitioning.
  // Advance once and wait for the settlement report before interacting with a live print.
  await Promise.all([
    page.waitForRequest(r => new URL(r.url()).pathname === `${fixture.kiosk}/shown`, {timeout:30_000}),
    page.keyboard.press('ArrowRight'),
  ]);
  const {fixtureId, beforeIds} = await selectPhoto(page);
  const dialog = page.getByRole('dialog');
  const like = dialog.locator('.k-like');
  const comment = `Playwright e2e ${randomUUID()}`;
  const mine = async () => (await fixture.activities(fixtureId)).filter(a => a.user.id === fixture.actorId);
  const isMineLike = (a: {type:string;id:string}) => a.type === 'like' && !beforeIds.has(a.id);
  const isTestComment = (a: {type:string;comment?:string|null}) => a.type === 'comment' && a.comment === comment;
  try {
    const added = await pageMutation<FrameActivity>(page,'POST',`${fixture.kiosk}/activity`,201,() => like.click());
    assert.equal(added.type,'like');
    assert.ok((await mine()).some(a => a.id === added.id && isMineLike(a)), 'Direct Immich readback: frame-user like exists');
    await page.locator('.k-like[aria-pressed="true"]').waitFor();

    await pageMutation(page,'DELETE',`${fixture.kiosk}/activity/${added.id}`,204,() => like.click());
    assert.ok(!(await mine()).some(isMineLike), 'Direct Immich readback: frame-user like removed');

    await dialog.getByRole('textbox').fill(comment);
    const posted = await pageMutation<FrameActivity>(page,'POST',`${fixture.kiosk}/activity`,201,() => dialog.getByRole('button',{name:'Send',exact:true}).click());
    assert.equal(posted.type,'comment');
    await dialog.getByText(comment,{exact:true}).waitFor();
    assert.ok((await mine()).some(a => a.id === posted.id && isTestComment(a)), 'Direct Immich readback: frame-user comment exists');
    await dialog.getByRole('button',{name:'Lukk',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
  } finally {
    if (live) {
      // Reconcile even if a click succeeded upstream but its browser response/assertion failed.
      const additions = (await mine()).filter(a => isMineLike(a) || isTestComment(a));
      for (const activity of additions) await fixture.deleteActivity(activity.id);
      assert.ok(!(await mine()).some(a => isMineLike(a) || isTestComment(a)), 'Direct Immich readback: no test like/comment remains');
    }
  }
}

async function selectPhoto(page: Page) {
  const candidates = await page.locator(`${photoSelector}:visible`).evaluateAll(imgs => [...new Set(imgs
    .filter(img => (img as HTMLImageElement).naturalWidth > 0)
    .map(img => img.closest<HTMLElement>('[data-id]')?.dataset.id))]);
  for (const fixtureId of candidates) {
    if (!fixtureId) continue;
    assert.match(fixtureId,/^[\da-f-]+$/i);
    const baseline = await fixture.activities(fixtureId);
    if (baseline.some(a => a.user.id === fixture.actorId && a.type === 'like')) continue;
    const photo = page.locator(`${printSelector}[data-id="${fixtureId}"]:visible`).last();
    // Keep clicks out of the reveal-controls band and away from tilted edges where Chromium's
    // touch adjustment can snap onto a neighbouring print. Touch gestures are tested separately.
    const point = await photo.evaluate(print => {
      const box = print.getBoundingClientRect();
      const limitY = innerHeight - Math.min(96, Math.max(48, innerHeight * 0.08));
      for (const yRatio of [0.5, 0.35, 0.65, 0.2]) for (const xRatio of [0.5, 0.35, 0.65]) {
        const x = box.left + box.width * xRatio, y = box.top + box.height * yRatio;
        if (y < limitY && print.contains(document.elementFromPoint(x, y))) return {x,y};
      }
      return null;
    });
    if (!point) continue;
    const activityPath = `${fixture.kiosk}/activity?assetId=${fixtureId}`;
    const diag: {asset: string | null; status: number}[] = [];
    const onResponse = (res: import('playwright').Response) => {
      const url = new URL(res.url());
      if (url.pathname === `${fixture.kiosk}/activity`) diag.push({asset:url.searchParams.get('assetId'), status:res.status()});
    };
    page.on('response', onResponse);
    try {
      await Promise.all([
        page.waitForResponse(res => res.url().endsWith(activityPath) && res.ok()),
        page.mouse.click(point.x, point.y),
      ]);
    } catch (error) {
      console.log('focus diagnostic', {expected:fixtureId, seen:diag, point, state:await page.evaluate(({x,y}) => ({
        dialog:!!document.querySelector('.k-focus:not([hidden])'),
        hit:document.elementFromPoint(x,y)?.closest('[data-id]')?.getAttribute('data-id'),
        theme:document.querySelector('.k-chrome')?.getAttribute('data-chrome-theme'),
      }), point)});
      throw error;
    } finally { page.off('response', onResponse); }
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    // The button is enabled before the activity JSON has been consumed by the kiosk.
    await dialog.locator('.k-liketext').filter({hasText:/\S/}).waitFor();
    await dialog.locator('.k-like[aria-pressed="false"]:enabled').waitFor();
    return {fixtureId, beforeIds:new Set(baseline.map(a => a.id))};
  }
  throw new Error('No visible test photo without a pre-existing frame-user like');
}

async function pageMutation<T = void>(page: Page, method: string, path: string, status: number, click: () => Promise<void>) {
  const [response] = await Promise.all([
    page.waitForResponse(res => new URL(res.url()).pathname === path && res.request().method() === method),
    click(),
  ]);
  assert.equal(response.status(),status,`${method} kiosk activity`);
  return status === 204 ? undefined as T : await response.json() as T;
}

async function fakeUpdates(page: Page) {
  const admin = fixture.fakeAdmin;
  assert.ok(admin);
  const visibleAsset = await page.locator(`${photoSelector}:visible`).first().evaluate(img => img.closest<HTMLElement>('[data-id]')?.dataset.id);
  assert.ok(visibleAsset);
  const comment = 'Helsing frå ein annan brukar';
  const other = await admin<{id:string;user:{id:string}}>('/__fake/add-activity',201,'POST',{
    albumId:fixture.albumId, assetId:visibleAsset, type:'comment', comment,
  });
  assert.equal(other.user.id,MARIT);
  // Permit local scheduling and rendering overhead beyond one poll interval.
  await page.locator('.k-toast:not([hidden])').filter({hasText:comment}).waitFor({timeout:activityPollMs + 2_000});

  const added: string[] = [];
  for (let i = 0; i < 2; i++) {
    added.push((await admin<{assetId:string}>('/__fake/add-asset-to-album',201,'POST',{albumId:fixture.albumId})).assetId);
  }
  assert.equal(new Set(added).size,2);
  assert.deepEqual(await fixture.sync(),{assets:fixture.synced.assets + 2, added:2});
  const programme = await fixture.call<ProgrammePage>(`${fixture.kiosk}/programme?count=6`,200);
  assert.equal(programme.chapters.length,6);
  const first = programme.chapters[0]!;
  assert.equal(first.info.kind,'new');
  assert.deepEqual(first.photos.map(p => p.id).sort(),added.sort());
  assert.ok(first.photos.every(p => p.isNew));
  assert.ok(programme.chapters.slice(1).every(c => c.info.kind !== 'new'));

  // Verify the two-photo scene, not a class name emitted by a particular theme.
  const newScene = (timeout: number) => page.waitForFunction(({selector, ids}) => {
    const visible = new Set([...document.querySelectorAll<HTMLImageElement>(selector)].flatMap(img => {
      const cell = img.closest<HTMLElement>('[data-id]');
      if (!cell?.dataset.id || !img.naturalWidth || img.getBoundingClientRect().width < 1) return [];
      if (!img.checkVisibility({opacityProperty:true, visibilityProperty:true})) return [];
      return [cell.dataset.id];
    }));
    return visible.size === ids.length && ids.every(id => visible.has(id));
  }, {selector:photoSelector, ids:added}, {timeout});
  const appeared = await newScene(5_000).then(() => true, () => false);
  if (!appeared) {
    await fixture.call(`/api/control/${fixture.frame.id}`,204,'POST',{cmd:'show_new'},{Authorization:`Bearer ${fixture.frame.controlToken}`});
    await newScene(20_000).catch(async error => {
      const dom = await page.evaluate(selector => ({
        prints: [...document.querySelectorAll<HTMLImageElement>(selector)].map(img => {
          const b = img.getBoundingClientRect();
          return {box:[b.x,b.y,b.width,b.height], loaded:img.naturalWidth > 0, visible:img.checkVisibility({opacityProperty:true, visibilityProperty:true})};
        }),
        state: document.querySelector('.k-state:not([hidden])')?.getAttribute('data-state') ?? null,
        focus: document.querySelector('[data-focus]') !== null,
      }),photoSelector);
      console.log('show_new debug', JSON.stringify(dom));
      throw error;
    });
  }
  console.log(`SSE toast and two-photo new scene verified (${appeared ? 'natural progression' : 'show_new control'})`);
}


/** Visible print ids of the scene on the wall (sorted), the e2e notion of "which scene". */
const sceneIds = (page: Page) => page.evaluate(selector => [...new Set([...document.querySelectorAll<HTMLElement>(selector)]
  .filter(el => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.width > 0 && cs.visibility === 'visible' && Number(cs.opacity) > 0.5; })
  .map(el => el.dataset.id!))].sort().join(','), printSelector);

async function swipe(page: Page, dx: number) {
  const cdp = await page.context().newCDPSession(page);
  const vp = page.viewportSize()!, y = Math.round(vp.height * 0.55), x0 = Math.round(vp.width / 2 - dx / 2);
  await cdp.send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[{x:x0, y}]});
  for (let i = 1; i <= 6; i++) {
    await cdp.send('Input.dispatchTouchEvent', {type:'touchMove', touchPoints:[{x:Math.round(x0 + dx * i / 6), y:y + i}]});
    await new Promise(r => setTimeout(r, 16));
  }
  await cdp.send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]});
  await cdp.detach();
}

/** A point on bare wall (no print, no text), else the bottom edge band that also reveals the controls. */
const wallPoint = (page: Page) => page.evaluate(() => {
  for (const fy of [0.5, 0.35, 0.65, 0.2, 0.8]) for (const fx of [0.03, 0.97, 0.5, 0.25, 0.75]) {
    const x = Math.round(innerWidth * fx), y = Math.round(innerHeight * fy), hit = document.elementFromPoint(x, y);
    if (hit?.closest('.k-themes') && !hit.closest('[data-id], [data-print], .gv-txt, .gv-mast')) return {x, y};
  }
  return {x:Math.round(innerWidth / 2), y:innerHeight - 16};
});

async function navigation(page: Page) {
  const nav = page.locator('.k-nav');
  const haState = () => fixture.call<ControlState>(`/api/control/${fixture.frame.id}/state`,200,'GET',undefined,{Authorization:`Bearer ${fixture.frame.controlToken}`});
  // tap on bare wall reveals the bar (and does not open focus mode)
  const wall = await wallPoint(page);
  await page.touchscreen.tap(wall.x, wall.y);
  await nav.waitFor({state:'visible'});
  assert.equal(await page.locator('.k-focus:not([hidden])').count(), 0);
  // the bar hides by itself after ~4 s
  await nav.waitFor({state:'hidden', timeout:8_000});

  // swipe right-to-left = next, left-to-right = back to the same scene
  const first = await sceneIds(page);
  assert.ok(first);
  await swipe(page, -Math.round(page.viewportSize()!.width * 0.4));
  let next = first;
  for (const deadline = Date.now() + 15_000; Date.now() < deadline && (next === first || !next); ) { await page.waitForTimeout(250); next = await sceneIds(page); }
  assert.notEqual(next, first, 'swipe left shows the next scene');
  assert.equal(await page.locator('.k-focus:not([hidden])').count(), 0, 'a swipe never opens focus mode');
  await page.waitForTimeout(600);
  await swipe(page, Math.round(page.viewportSize()!.width * 0.4));
  let back = next;
  for (const deadline = Date.now() + 15_000; Date.now() < deadline && back !== first; ) { await page.waitForTimeout(250); back = await sceneIds(page); }
  assert.equal(back, first, 'swipe right returns to the previous scene');

  // pause belongs to this display only (decision 0012): no request, nothing in HA's state; play resumes
  // (a swipe showed the bar: let it go first, since a tap on the wall toggles it)
  await nav.waitFor({state:'hidden', timeout:8_000});
  await page.touchscreen.tap(wall.x, wall.y);
  await nav.waitFor({state:'visible'});
  const controlPosts: string[] = [];
  page.on('request', r => { if (new URL(r.url()).pathname.endsWith('/control')) controlPosts.push(r.url()); });
  await page.locator('.k-nav-pause').tap();
  await page.locator('.k-nav-pause[aria-pressed="true"]').waitFor();
  assert.equal('paused' in await haState(), false, 'HA state has no frame-wide pause');
  await page.locator('.k-paused').waitFor({state:'visible', timeout:8_000});
  await page.locator('.k-paused').tap();
  await nav.waitFor({state:'visible'});
  await page.locator('.k-nav-pause').tap();
  await page.locator('.k-paused').waitFor({state:'hidden'});
  await page.locator('.k-nav-pause[aria-pressed="false"]').waitFor();
  assert.deepEqual(controlPosts, [], 'the pause button never posts to the server');

  // a comment by someone else lights the badge with the server's unread count
  const admin = fixture.fakeAdmin!;
  const comment = 'Ola: for ein fin tur!';
  const unread = async () => (await fixture.call<NotificationList>(`${fixture.kiosk}/notifications?limit=10`,200)).unread;
  const before = await unread();
  await admin('/__fake/add-activity',201,'POST',{albumId:fixture.albumId, assetId:first.split(',')[0], type:'comment', comment, userId:OLA});
  for (const deadline = Date.now() + 5_000; Date.now() < deadline && (await unread()) <= before; ) await page.waitForTimeout(200);
  const count = await unread();
  assert.equal(count, before + 1, 'one new unread notification (the frame\'s own activity never counts)');
  await page.locator('.k-badge').filter({hasText:String(count)}).waitFor({timeout:activityPollMs + 4_000});

  // the badge opens the overview at «Varsel»; showing the list marks it seen for the whole frame
  const seen = page.waitForResponse(res => new URL(res.url()).pathname === `${fixture.kiosk}/notifications/seen` && res.request().method() === 'POST');
  const thumbs = page.waitForResponse(res => res.url().includes('?size=thumb') && res.ok());
  await page.locator('.k-badge').tap();
  const ov = page.locator('.k-ov');
  await ov.waitFor({state:'visible'});
  await ov.locator('.k-ov-noteb').filter({hasText:comment}).waitFor();
  assert.equal((await seen).status(), 204);
  assert.equal(await unread(), 0, 'opening the list marks notifications seen');
  assert.equal(await page.locator('.k-badge:not([hidden])').count(), 0);
  assert.equal(await ov.locator('.k-ov-tab[aria-selected="true"]').getAttribute('data-tab'),'varsel');
  // «Album»: the frame's album with a cover; opening it lists its photos
  await ov.getByRole('tab',{name:'Album'}).tap();
  await ov.locator('.k-ov-album img').first().waitFor();
  await ov.locator('.k-ov-album').first().tap();
  await ov.locator('[data-k="album-grid"] .k-ov-cell img').first().waitFor();
  // «Likt»: renders (liked photos or the empty note) with its filters
  await ov.getByRole('tab',{name:'Likt'}).tap();
  await ov.locator('[data-who="all"][aria-pressed="true"]').waitFor();
  await ov.locator('[data-k="liked"] .k-ov-cell, [data-k="liked-sentinel"] .k-ov-note').first().waitFor();
  await ov.getByRole('tab',{name:'Nytt'}).tap();
  await ov.locator('.k-ov-strip [data-id] img').first().waitFor();
  const recent = await ov.locator('.k-ov-strip [data-id]').evaluateAll(els => els.map(e => (e as HTMLElement).dataset.id));
  assert.ok(recent.length >= 2);
  await ov.locator('.k-ov-cell').first().waitFor();
  assert.ok((await thumbs).headers()['content-type']?.startsWith('image/'), 'timeline thumbnails come through the photo proxy');
  // a photo opens focus mode over the overview; closing returns to the overview, then back to the slideshow
  await ov.locator('.k-ov-cell').first().scrollIntoViewIfNeeded();
  await ov.locator('.k-ov-cell').first().tap();
  const panel = page.locator('.k-focus:not([hidden]) .k-panel');
  await panel.waitFor();
  await panel.getByRole('button',{name:'Lukk',exact:true}).click();
  await page.locator('.k-focus').waitFor({state:'hidden'});
  assert.ok(await ov.isVisible(), 'closing focus returns to the overview');
  await ov.getByRole('button',{name:'Tilbake til lysbilete'}).tap();
  await ov.waitFor({state:'hidden'});
  console.log(`navigation verified: swipe next/prev, controls, per-display pause, badge ${count} → overview (${recent.length} recent) → seen`);
}

test(`${backend}: 1480x1040 boot and ${live ? 'scoped live activity with cleanup' : 'activity, SSE toast, new scene, navigation and overview'}`,{timeout:180_000},async () => {
  await withKiosk(1480,1040, async page => {
    await interactions(page);
    if (!live) {
      await fakeUpdates(page);
      await navigation(page);
    }
  });
  console.log(`${fixture.synced.assets} fixture photos synced; like, unlike and comment verified directly${live ? '; live comment removed' : ''}`);
});

test(`${backend}: 560x560 boot`,{timeout:30_000},async () => {
  await withKiosk(560,560);
});

if (!live) test('fake Immich: confirm hiding a display photo; preview cannot hide', {timeout:90_000}, async () => {
  await withKiosk(1480,1040, async page => {
    const panel = page.getByRole('dialog');
    // «Skjul frå ramma» sits in the ⋯ («Fleire val») menu, away from Lik and Lukk
    const more = panel.getByRole('button',{name:'Fleire val',exact:true});
    const hide = panel.getByRole('menuitem',{name:'Skjul frå ramma',exact:true});
    const confirm = panel.getByText('Skjule dette biletet frå ramma? Det blir ikkje sletta frå Immich.',{exact:true});
    const mutations: string[] = [];
    page.on('request', r => { if (r.method() === 'POST' && new URL(r.url()).pathname.endsWith('/hide')) mutations.push(new URL(r.url()).pathname); });
    const preview = new URL(fixture.frame.displayUrl);
    preview.searchParams.set('preview','1');
    await page.goto(preview.href);
    await page.locator('.k-state').waitFor({state:'hidden',timeout:45_000});
    await page.locator(`${printSelector}:visible`).first().click({timeout:45_000});
    await more.click();
    await hide.waitFor();
    assert.ok(await hide.isDisabled());
    assert.deepEqual(mutations,[]);

    await page.goto(fixture.frame.displayUrl);
    await page.locator('.k-state').waitFor({state:'hidden',timeout:45_000});
    const { fixtureId: id } = await selectPhoto(page);
    assert.equal(await hide.isVisible(), false, 'the menu starts closed');
    await more.click();
    await hide.click();
    await confirm.waitFor();
    await panel.getByRole('button',{name:'Avbryt',exact:true}).click();
    await confirm.waitFor({state:'hidden'});
    assert.deepEqual(mutations,[]);
    const path = `${fixture.kiosk}/photo/${encodeURIComponent(id)}`;
    await more.click();
    await hide.click();
    await pageMutation(page,'POST',`${path}/hide`,204,() => panel.getByRole('button',{name:'Skjul',exact:true}).click());
    await page.locator('.k-focus').waitFor({state:'hidden'});
    await page.waitForFunction(({selector, asset}) => !document.querySelector(`${selector}[data-id="${CSS.escape(asset)}"]`)
      && !!document.querySelector(selector), {selector:printSelector, asset:id});
    assert.deepEqual(mutations,[`${path}/hide`]);
    const rows = await fixture.call<{assetId: string; source: string}[]>(`/api/frames/${fixture.frame.id}/hidden`,200);
    assert.ok(rows.some(row => row.assetId === id && row.source === 'display'));
    // the overview's «Skjulte» tab lists it (veiled until asked) and shows it on the frame again
    await page.mouse.move(300,300); await page.mouse.move(320,320);
    await page.locator('.k-nav-home').click();
    const ov = page.locator('.k-ov');
    await ov.getByRole('tab',{name:'Skjulte'}).click();
    const row = ov.locator(`.k-ov-hid[data-asset="${id}"]`);
    await row.waitFor();
    assert.equal(await row.locator('img').count(),0);
    await ov.getByRole('button',{name:'Sjå bileta'}).click();
    await page.waitForFunction(asset => { const i = document.querySelector<HTMLImageElement>(`.k-ov-hid[data-asset="${CSS.escape(asset)}"] img`); return !!i && i.complete && i.naturalWidth > 0; }, id);
    await pageMutation(page,'DELETE',`${fixture.kiosk}/hidden/${encodeURIComponent(id)}`,204,() => row.getByRole('button',{name:/^Vis biletet frå .* på ramma igjen$/}).click());
    await row.waitFor({state:'detached'});
    const after = await fixture.call<{assetId: string}[]>(`/api/frames/${fixture.frame.id}/hidden`,200);
    assert.ok(!after.some(r => r.assetId === id));
    // likes from several people (seeded in fake Immich, mirrored by the poller): «Mest likt» and a person filter
    await fixture.fakeAdmin!('/__fake/seed-social',201,'POST');
    await page.waitForTimeout(activityPollMs * 3);
    await ov.getByRole('tab',{name:'Likt'}).click();
    await ov.locator(`[data-who="${KARI}"]`).waitFor({timeout:activityPollMs * 6});
    await ov.locator('.k-ov-segb[data-sort="most"]').click();
    await page.waitForFunction(() => Number(document.querySelector('[data-k="liked"] .k-ov-likes span')?.textContent) >= 4);
    await ov.locator(`[data-who="${KARI}"]`).click();
    await page.waitForFunction(() => document.querySelector(`[data-who][aria-pressed="true"]`)?.textContent?.includes('Kari') && document.querySelectorAll('[data-k="liked"] .k-ov-cell').length === 3);
  });
});

if (!live) test('fake Immich: screen pause is local and resumes the same embedded frame', {timeout:80_000}, async () => {
  const context = await browser.newContext({viewport:{width:1200,height:650}});
  try {
    const page = await context.newPage();
    const frameUrl = fixture.frame.displayUrl;
    const origin = new URL(frameUrl).origin;
    assert(haOrigin);
    const shown: string[] = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname !== `${fixture.kiosk}/shown`) return;
      const f = request.frame();
      shown.push(f.name());
    });
    page.on('console', m => { if (m.type() === 'error') console.error(m.text().replaceAll(fixture.frame.displayToken,'[display]')); });
    page.on('pageerror', e => console.error(e.message.replaceAll(fixture.frame.displayToken,'[display]')));
    page.on('requestfailed', r => { if (r.url() === frameUrl) console.error('display document failed:', r.failure()?.errorText); });
    const response = await page.request.get(frameUrl);
    assert.equal(response.status(), 200);
    assert(response.headers()['content-security-policy']?.includes(`frame-ancestors 'self' ${haOrigin}`));
    await page.goto(haOrigin);
    await page.waitForFunction(() => (window as unknown as {ready:Set<string>}).ready.size === 2, null, {timeout:7000})
      .catch(async error => {
        console.error('embed diagnostic', await page.evaluate(() => ({origin:location.origin, ready:[...(window as unknown as {ready:Set<string>}).ready]})), page.frames().map(f => f.url().replaceAll(fixture.frame.displayToken,'[display]')));
        throw error;
      });
    const left = await (await page.locator('#left').elementHandle())!.contentFrame();
    const right = await (await page.locator('#right').elementHandle())!.contentFrame();
    assert(left && right);
    await Promise.all([left.waitForSelector(photoSelector), right.waitForSelector(photoSelector)]);
    for (const deadline = Date.now() + 12_000; (!shown.includes('left') || !shown.includes('right')) && Date.now() < deadline;) await page.waitForTimeout(100);
    assert(shown.includes('left') && shown.includes('right'), 'both displays must show a settled scene before testing pause');
    await left.evaluate(() => { document.body.dataset.mountSentinel = 'original'; });
    const pause = (paused: boolean) => page.locator('#left').evaluate((iframe, data) => {
      (iframe as HTMLIFrameElement).contentWindow!.postMessage({type:'immich-family-frame:screen-pause', paused:data.paused}, data.origin);
    }, {paused, origin});
    await pause(true);
    const frameIds = () => Promise.all([left.frameElement().then(el => el.getAttribute('id')), right.frameElement().then(el => el.getAttribute('id'))]);
    assert.deepEqual(await frameIds(), ['left','right']);
    const leftCount = shown.filter(n => n === 'left').length;
    const rightCount = shown.filter(n => n === 'right').length;
    for (const deadline = Date.now() + 26_000; shown.filter(n => n === 'right').length <= rightCount && Date.now() < deadline;) await page.waitForTimeout(150);
    assert(shown.filter(n => n === 'right').length > rightCount, 'other display did not keep playing');
    assert.equal(shown.filter(n => n === 'left').length, leftCount, 'paused display advanced');
    const state = await fixture.call<ControlState>(`/api/control/${fixture.frame.id}/state`,200,'GET',undefined,{Authorization:`Bearer ${fixture.frame.controlToken}`});
    assert.equal('paused' in state, false, 'screen pause wrote a frame-wide setting');
    // Use the real button inside the embedded display. Waking HA's screen must not clear its local pause.
    const local = left.locator('.k-nav-pause');
    await left.locator('.k-themes').hover({position:{x:6,y:6}});
    await local.click({timeout:6000});
    assert.equal(await local.getAttribute('aria-pressed'), 'true');
    const nextShown = (f: typeof left) => page.waitForRequest(r => new URL(r.url()).pathname === `${fixture.kiosk}/shown` && r.frame() === f, {timeout:26_000});
    await Promise.all([nextShown(right), pause(false)]);
    assert.equal(shown.filter(n => n === 'left').length, leftCount, 'screen wake left the local pause intact');
    if (!(await local.isVisible())) await left.locator('.k-paused').click({timeout:8000});
    await Promise.all([nextShown(left), local.click()]);
    assert.equal(await left.evaluate(() => document.body.dataset.mountSentinel), 'original');
  } finally { await context.close(); }
});

if (!live) test('fake Immich: the pause button pauses only its own display, and a reload never restores it', {timeout:150_000}, async () => {
  const context = await browser.newContext({viewport:{width:860,height:560}, hasTouch:true});
  const errors: string[] = [];
  const shown = new Map<Page, number>();
  const open = async () => {
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('request', r => {
      const path = new URL(r.url()).pathname;
      if (path === `${fixture.kiosk}/shown`) shown.set(page, (shown.get(page) ?? 0) + 1);
      if (path.endsWith('/control')) errors.push(`unexpected control request ${r.method()}`);
    });
    await page.goto(fixture.frame.displayUrl, {waitUntil:'domcontentloaded', timeout:30_000});
    await page.locator(photoSelector).first().waitFor({timeout:60_000});
    await page.locator('.k-state:not([hidden])').waitFor({state:'detached', timeout:30_000});
    return page;
  };
  /** Wait until `page` reports one more settled scene than `from`. */
  const advances = async (page: Page, from: number, ms = 40_000) => {
    for (const deadline = Date.now() + ms; Date.now() < deadline;) {
      if ((shown.get(page) ?? 0) > from) return true;
      await page.waitForTimeout(200);
    }
    return false;
  };
  try {
    const a = await open(), b = await open();
    assert(await advances(a, 0) && await advances(b, 0), 'both displays play');
    // pause display A from its own control bar
    const wall = await wallPoint(a);
    await a.touchscreen.tap(wall.x, wall.y);
    await a.locator('.k-nav').waitFor({state:'visible'});
    await a.locator('.k-nav-pause').tap();
    await a.locator('.k-nav-pause[aria-pressed="true"]').waitFor();
    await a.locator('.k-paused').waitFor({state:'visible', timeout:8_000});
    const aPaused = shown.get(a) ?? 0;
    // B keeps playing and shows no pause
    assert(await advances(b, shown.get(b) ?? 0), 'the other display kept playing');
    assert(await advances(b, shown.get(b) ?? 0), 'the other display kept playing (second scene)');
    assert.equal(await b.locator('.k-paused:not([hidden])').count(), 0, 'no paused pill on the other display');
    // reloading B (same frame, same browser profile) never picks up A's pause
    const bBefore = shown.get(b) ?? 0;
    await b.reload({waitUntil:'domcontentloaded'});
    await b.locator(photoSelector).first().waitFor({timeout:60_000});
    assert(await advances(b, bBefore), 'the reloaded display plays');
    assert(await advances(b, shown.get(b) ?? 0), 'the reloaded display keeps playing');
    assert.equal(await b.locator('.k-paused:not([hidden])').count(), 0);
    // A stayed paused the whole time
    assert.equal(shown.get(a) ?? 0, aPaused, 'the paused display did not advance');
    assert.equal(await a.locator('.k-paused:not([hidden])').count(), 1, 'A still shows its paused pill');
    // A reload of A plays again too: the pause lives in this page only
    const aBefore = shown.get(a) ?? 0;
    await a.reload({waitUntil:'domcontentloaded'});
    await a.locator(photoSelector).first().waitFor({timeout:60_000});
    assert(await advances(a, aBefore) && await advances(a, shown.get(a) ?? 0), 'a reloaded display does not restore a pause');
    assert.deepEqual(errors, [], 'No browser console errors or control requests');
  } finally { await context.close(); }
});

if (!live) test('fake Immich: previews birthdays and holidays through the built server', async () => {
  const previewFixture = await provision(false);
  try {
    const admin = `/api/frames/${previewFixture.frame.id}`;
    const birthday = await previewFixture.call(`${admin}/birthdays`,201,'POST',{name:'Sigrid',date:'2015-01-02'});
    assert.deepEqual(await previewFixture.call(`${admin}/birthdays`,200),[birthday]);
    for (const [at,kind,title] of [
      ['2027-01-01T12:00:00+01:00','birthday','Sigrid fyller 12'],
      ['2026-12-24T12:00:00+01:00','occasion','God jul'],
      ['2027-05-17T12:00:00+02:00','occasion','Gratulerer med dagen'],
    ] as const) {
      const chapters = await previewFixture.call<ProgrammePreview>(`${admin}/programme-preview?${new URLSearchParams({at,count:'6'})}`,200);
      assert.equal(chapters.length,6);
      assert.equal(chapters[0]?.kind,kind);
      assert.equal(chapters[0]?.title,title);
      assert.ok(chapters[0]!.photoCount > 0);
    }
  } finally { await previewFixture.close(); }
});

if (!live) test('fake Immich: motion «ingen» leaves every theme idle between fades (fan-quiet device override)', {timeout:240_000}, async () => {
  // Wall-mounted Surfaces run with a device override of motion «ingen»: scenes only crossfade and nothing
  // may animate while a scene holds (no rAF loop, no running CSS/WAAPI animation), so the GPU can idle.
  const admin = `/api/frames/${fixture.frame.id}`;
  const original = (await fixture.call<AdminFrame>(admin,200)).settings;
  await fixture.call<AdminFrame>(admin,200,'PATCH',{settings:{...original, motion:'full', tempo:'roleg', matchContent:false}});
  const context = await browser.newContext({viewport:{width:1280,height:800}});
  await context.addInitScript(() => {
    const w = window as unknown as { __raf: number };
    w.__raf = 0;
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = cb => raf(t => { w.__raf++; cb(t); });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message.replaceAll(fixture.frame.displayToken,'[display]')));
  const report: Record<string, unknown> = {};
  try {
    await page.goto(fixture.frame.displayUrl,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(() => !!localStorage.getItem('immich-family-frame:device-id'),null,{polling:250});
    const id = await page.evaluate(() => localStorage.getItem('immich-family-frame:device-id'));
    for (const theme of ['galleriveggen','kjokkenbordet','stille','lysbilete','kino','jul','nyttar','bursdag']) {
      await fixture.call<AdminDevice>(`${admin}/devices/${id}`,200,'PATCH',{overrides:{themeId:theme, motion:'ingen'}});
      await page.reload({waitUntil:'domcontentloaded'});
      await page.waitForFunction(t => document.querySelector<HTMLElement>('.k-root')?.dataset.motion === 'ingen'
        && document.querySelector<HTMLElement>('.k-theme')?.dataset.theme === t
        && !document.querySelector('.k-state:not([hidden])')
        && Array.from(document.querySelectorAll<HTMLImageElement>('.k-themes img, .k-themes canvas')).some(i => i.getBoundingClientRect().width > 0),
        theme,{polling:250});
      await page.waitForTimeout(2500); // the entry fade (≤ 400 ms) and image decode settle
      const before = await page.evaluate(() => (window as unknown as { __raf: number }).__raf);
      await page.waitForTimeout(3000);
      const idle = await page.evaluate(() => ({
        raf: (window as unknown as { __raf: number }).__raf,
        running: document.getAnimations().filter(a => a.playState === 'running').map(a => {
          const t = (a.effect as KeyframeEffect | null)?.target as HTMLElement | null;
          return `${(a as CSSAnimation).animationName ?? a.constructor.name} on ${t?.className || t?.tagName || '?'}`;
        }),
      }));
      report[theme] = {rafCallbacks: idle.raf - before, running: idle.running};
    }
  } finally {
    await context.close();
    await fixture.call<AdminFrame>(admin,200,'PATCH',{settings:original});
  }
  assert.deepEqual(errors,[]);
  const busy = Object.entries(report).filter(([, r]) => (r as {rafCallbacks:number}).rafCallbacks > 2 || (r as {running:string[]}).running.length);
  assert.deepEqual(busy,[], `themes still animating under motion «ingen»: ${JSON.stringify(report)}`);
});

if (!live) test('fake Immich: two devices of one frame keep their own overrides; HA scheme drives appearance (decision 0019)', {timeout:150_000}, async () => {
  const admin = `/api/frames/${fixture.frame.id}`;
  const original = (await fixture.call<AdminFrame>(admin,200)).settings;
  const put = (settings: FrameSettings) => fixture.call<AdminFrame>(admin,200,'PATCH',{settings});
  // shared defaults: always light, no evening, full motion, no content matching (independent of the wall clock)
  await put({...original, motion:'full', matchContent:false, appearance:{mode:'light'}, evening:{...original.evening, mode:'never', themeId:null}});
  const open = async (width: number, height: number) => {
    const context = await browser.newContext({viewport:{width,height}});
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    page.on('pageerror', e => console.error(e.message.replaceAll(fixture.frame.displayToken,'[display]')));
    await page.goto(fixture.frame.displayUrl,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(() => !!document.querySelector('.k-theme[data-theme]') && !document.querySelector('.k-state:not([hidden])'),null,{timeout:60_000});
    return {context, page};
  };
  const look = (page: Page) => page.evaluate(() => {
    const r = document.querySelector<HTMLElement>('.k-root')!;
    return {scheme:r.dataset.scheme ?? null, motion:r.dataset.motion ?? null, theme:document.querySelector<HTMLElement>('.k-theme')?.dataset.theme ?? null};
  });
  const a = await open(1100,760), b = await open(860,560);
  try {
    assert.deepEqual(await look(a.page), {scheme:'light', motion:'full', theme:(await look(a.page)).theme});
    // Device A: open the settings page from the overview's gear and pick its own theme, appearance and tempo
    // reveal the control bar (it ignores input until the first scene is on screen, and hides again)
    for (let i = 0; ; i++) {
      await a.page.mouse.move(300 + i * 7,300); await a.page.mouse.move(320 + i * 7,320);
      try { await a.page.locator('.k-nav-home').click({timeout:2_000}); break; }
      catch (e) { if (i >= 10) throw e; }
    }
    await a.page.locator('.k-ov-gear').click();
    await a.page.waitForFunction(() => !document.querySelector<HTMLElement>('.k-set')!.hidden);
    for (const [row, v] of [['themeId','stille'],['appearance','dark'],['tempo','livleg'],['motion','ingen']]) {
      await a.page.locator(`[data-row="${row}"] [data-v="${v}"]`).click();
      await a.page.waitForFunction(([r,x]) => document.querySelector(`[data-row="${r}"] [data-v="${x}"]`)?.getAttribute('aria-pressed') === 'true',[row,v]);
    }
    // applied live: scheme and motion at once; the new theme with the next scene (shown at once behind the page)
    await a.page.waitForFunction(() => document.querySelector<HTMLElement>('.k-root')!.dataset.scheme === 'dark' && document.querySelector<HTMLElement>('.k-root')!.dataset.motion === 'ingen');
    await a.page.locator('.k-set .k-ov-back').click();
    await a.page.waitForFunction(() => document.querySelector<HTMLElement>('.k-set')!.hidden);
    await a.page.locator('.k-ov .k-ov-back').click();
    await a.page.waitForFunction(() => document.querySelector<HTMLElement>('.k-ov')!.hidden);
    await a.page.waitForFunction(() => document.querySelector<HTMLElement>('.k-theme')?.dataset.theme === 'stille',null,{timeout:30_000});
    // stored as A's overrides; B and the shared settings are untouched
    const idOf = (page: Page) => page.evaluate(() => localStorage.getItem('immich-family-frame:device-id'));
    const [idA, idB] = [await idOf(a.page), await idOf(b.page)];
    assert(idA && idB && idA !== idB, 'each browser is its own device');
    const devices = await fixture.call<AdminDevice[]>(`${admin}/devices`,200);
    assert.deepEqual(devices.find(d => d.id === idA)?.overrides, {themeId:'stille', appearance:'dark', tempo:'livleg', motion:'ingen'});
    assert.deepEqual(devices.find(d => d.id === idB)?.overrides, {});
    assert.deepEqual((await fixture.call<AdminFrame>(admin,200)).settings.appearance, {mode:'light'});
    await b.page.waitForTimeout(1500);
    const lb = await look(b.page);
    assert.equal(lb.scheme, 'light'); assert.equal(lb.motion, 'full'); assert.notEqual(lb.theme, 'stille');
    // A keeps its overrides across a reload (server record + local cache)
    await a.page.reload({waitUntil:'domcontentloaded'});
    await a.page.waitForFunction(() => document.querySelector<HTMLElement>('.k-theme')?.dataset.theme === 'stille' && document.querySelector<HTMLElement>('.k-root')!.dataset.scheme === 'dark',null,{timeout:60_000});
    // the admin edits B; B follows live (SSE) without a reload, A does not change
    const other = devices.find(d => d.id === idB)!;
    await fixture.call<AdminDevice>(`${admin}/devices/${other.id}`,200,'PATCH',{overrides:{appearance:'dark', motion:'redusert'}});
    await b.page.waitForFunction(() => document.querySelector<HTMLElement>('.k-root')!.dataset.scheme === 'dark' && document.querySelector<HTMLElement>('.k-root')!.dataset.motion === 'redusert',null,{timeout:15_000});
    assert.equal((await look(a.page)).motion, 'ingen');
    // clearing B's override inherits the shared default again
    await fixture.call<AdminDevice>(`${admin}/devices/${other.id}`,200,'PATCH',{overrides:{appearance:null, motion:null}});
    await b.page.waitForFunction(() => document.querySelector<HTMLElement>('.k-root')!.dataset.scheme === 'light' && document.querySelector<HTMLElement>('.k-root')!.dataset.motion === 'full',null,{timeout:15_000});
  } finally { await a.context.close(); await b.context.close(); }

  // Home Assistant's dark mode drives a device that follows it (embedded dashboard, postMessage + ?scheme=)
  await put({...original, motion:'full', matchContent:false, appearance:{mode:'home_assistant'}, evening:{...original.evening, mode:'never', themeId:null}});
  const ctx = await browser.newContext({viewport:{width:1200,height:650}});
  try {
    const page = await ctx.newPage();
    assert(haOrigin);
    await page.goto(haOrigin);
    const left = await (await page.locator('#left').elementHandle())!.contentFrame();
    assert(left);
    await left.waitForFunction(() => !!document.querySelector('.k-theme[data-theme]'),null,{timeout:60_000});
    const origin = new URL(fixture.frame.displayUrl).origin;
    const scheme = (value: 'dark' | 'light') => page.locator('#left').evaluate((iframe, data) => {
      (iframe as HTMLIFrameElement).contentWindow!.postMessage({type:'immich-family-frame:scheme', scheme:data.value}, data.origin);
    }, {value, origin});
    const theme = await left.evaluate(() => document.querySelector<HTMLElement>('.k-theme')!.dataset.theme);
    await scheme('dark');
    await left.waitForFunction(() => document.querySelector<HTMLElement>('.k-root')!.dataset.scheme === 'dark');
    await scheme('light');
    // a theme with only a dark variant (Kino/Jul) stays dark; the others follow
    if (!['kino','jul','nyttar','lysbilete'].includes(theme ?? '')) await left.waitForFunction(() => document.querySelector<HTMLElement>('.k-root')!.dataset.scheme === 'light');
    // a message from another origin is ignored
    await left.evaluate(() => window.postMessage({type:'immich-family-frame:scheme', scheme:'dark'}, '*'));
    await page.waitForTimeout(500);
    if (!['kino','jul','nyttar','lysbilete'].includes(theme ?? '')) assert.equal(await left.evaluate(() => document.querySelector<HTMLElement>('.k-root')!.dataset.scheme), 'light');
    // ?scheme=dark from the display URL applies at boot
    const direct = await ctx.newPage();
    await direct.goto(`${fixture.frame.displayUrl}?scheme=dark`,{waitUntil:'domcontentloaded'});
    await direct.waitForFunction(() => document.querySelector<HTMLElement>('.k-root')?.dataset.scheme === 'dark',null,{timeout:60_000});
  } finally {
    await ctx.close();
    await put(original);
  }
});
