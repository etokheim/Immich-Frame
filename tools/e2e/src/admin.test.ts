/**
 * Admin SPA end to end against the production server and fake Immich: onboarding → login → frame →
 * Immich key (missing-permission and valid paths) → albums → theme settings → kiosk config → display
 * URL → kiosk photos, plus users, account and instance screens. Screenshots of every screen at
 * 1280×800 and 390×844 land in tools/harness/out/admin/.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { FRAME_KEY, LIMITED_KEY, LIVE_UNCONVERTED } from '@frame/fake-immich';
import type { KioskConfig } from '@frame/shared';
import { launch } from './fixture.js';

const outDir = fileURLToPath(new URL('../../harness/out/admin/', import.meta.url));
const password = `e2e ${randomBytes(9).toString('base64url')}`;
const desktop = {width:1280, height:800}, phone = {width:390, height:844};
let origin = '';
let immichOrigin = '';
let browser: Browser;
const cleanups: (() => Promise<void>)[] = [];

before(async () => {
  const dir = await mkdtemp(join(tmpdir(),'frame-admin-e2e-'));
  cleanups.push(() => rm(dir,{recursive:true,force:true}));
  const fake = await launch(['--import','tsx','tools/fake-immich/src/cli.ts'],{FAKE_IMMICH_PORT:'0'},/^Fake Immich listening on http:\/\/127\.0\.0\.1:(\d+)$/);
  cleanups.push(fake.stop);
  immichOrigin = fake.origin;
  const server = await launch(['apps/server/dist/server.mjs'],{NODE_ENV:'production', HOST:'127.0.0.1', PORT:'0', DATA_DIR:dir,
    APP_SECRET:randomBytes(32).toString('base64url'), IMMICH_URL:fake.origin, ACTIVITY_POLL_MS:'60000'},/^Frame server listening on port (\d+)$/);
  cleanups.push(server.stop);
  origin = server.origin;
  await mkdir(join(outDir,'1280x800'),{recursive:true});
  await mkdir(join(outDir,'390x844'),{recursive:true});
  browser = await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
}, {timeout:60_000});
after(async () => {
  try { await browser?.close(); } finally { for (const c of cleanups.reverse()) await c(); }
});

// Expected HTTP failures (401 on the signed-out /auth/me probe, 403 for the limited key) are logged by
// Chromium as resource errors; anything else on the console fails the test.
const unconvertedClip = new RegExp(`/photo/${LIVE_UNCONVERTED}/motion$`);
const expectedResource = /Failed to load resource: the server responded with a status of 40[13]/;
async function open(viewport: {width:number; height:number}): Promise<{context:BrowserContext; page:Page; errors:string[]}> {
  const context = await browser.newContext({viewport, deviceScaleFactor:1, locale:'nn-NO', timezoneId:'Europe/Oslo'});
  await context.grantPermissions(['clipboard-read','clipboard-write'],{origin});
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => {
    if (m.type() !== 'error' || expectedResource.test(m.text())) return;
    const url = m.location().url;
    // The admin preview asks for the live photo that Immich has not converted; the still stays (decision 0022).
    if (unconvertedClip.test(url) && m.text().includes('status of 503')) return;
    errors.push(url ? `${m.text()} (${new URL(url).pathname.replace(/\/api\/f\/[^/]+/, '/api/f/[redacted]')})` : m.text());
  });
  return {context, page, errors};
}
/**
 * Sticky chrome (top bar, step nav, dirty save bar) is captured mid-page in full-page and tall element
 * screenshots and looks like it covers content. Unstick it for the capture only; real overlap is
 * asserted separately in `anchorsClearTopbar`.
 */
async function unstuck<T>(page: Page, capture: () => Promise<T>, label = ''): Promise<T | undefined> {
  const style = await page.addStyleTag({content:'html{scroll-behavior:auto!important}.topbar,.steps-nav,.savebar.is-dirty{position:static!important}'});
  // Screenshots are review artefacts, not assertions: a capture that hangs (seen intermittently with
  // full-page clips in headless Chromium) must not fail the functional flow. Log it and carry on.
  try { return await capture(); }
  catch (error) { console.warn(`screenshot skipped (${label}): ${error instanceof Error ? error.message.split('\n')[0] : error}`); return undefined; }
  finally { await style.evaluate(el => (el as Element).remove()); }
}
async function shot(page: Page, name: string) {
  const vp = page.viewportSize()!;
  await page.evaluate(async () => { scrollTo(0,0); await document.fonts.ready; });
  await unstuck(page,() => page.screenshot({path:join(outDir,`${vp.width}x${vp.height}`,`${name}.png`), fullPage:true, animations:'disabled'}),`${name} ${vp.width}x${vp.height}`);
}
/** Element capture as a clip of the full page (with sticky chrome unstuck), so no scroll-and-stabilise step. */
async function elShot(page: Page, selector: string, name: string, timeout?: number) {
  const vp = page.viewportSize()!;
  const box = await page.locator(selector).evaluate(el => {
    const r = el.getBoundingClientRect();
    return {x:r.left + scrollX, y:r.top + scrollY, width:r.width, height:r.height};
  });
  await unstuck(page,() => page.screenshot({path:join(outDir,`${vp.width}x${vp.height}`,`${name}.png`), fullPage:true, clip:box, timeout}),`${name} ${vp.width}x${vp.height}`);
}
/** Jumping to each setup step via its anchor leaves the step heading below the sticky top bar. */
async function anchorsClearTopbar(page: Page) {
  for (const id of ['immich','album','tema','skjerm','home-assistant','synk','skjulte']) {
    await page.evaluate(x => { location.hash = ''; document.getElementById(x)!.scrollIntoView({block:'start',behavior:'instant'}); }, id);
    const gap = await page.evaluate(x => {
      const bar = document.querySelector('.topbar')!.getBoundingClientRect().bottom;
      return document.querySelector(`#${x} h2`)!.getBoundingClientRect().top - bar;
    }, id);
    assert.ok(gap >= 0, `#${id} heading is ${-gap}px under the sticky top bar`);
  }
  await page.evaluate(() => scrollTo(0,0));
}
/** No horizontal page overflow; on failure, name the widest offenders. */
async function noOverflow(page: Page) {
  const wide = await page.evaluate(() => {
    const w = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth <= w) return [];
    return Array.from(document.querySelectorAll<HTMLElement>('body *')).filter(el => {
      if (el.getBoundingClientRect().right <= w + 1) return false;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (getComputedStyle(p).overflowX !== 'visible') return false;
      return true;
    })
      .slice(0, 8).map(el => `${el.tagName.toLowerCase()}.${el.className} ${Math.round(el.getBoundingClientRect().right)}px`);
  });
  assert.deepEqual(wide,[],`Horizontal overflow on ${page.url()}`);
}
async function segmentedGeometry(page: Page) {
  const groups = await page.locator('.segmented:visible').evaluateAll(elements => elements.map(group => {
    const style = getComputedStyle(group);
    const buttons = Array.from(group.querySelectorAll('button'));
    const inset = parseFloat(style.paddingTop) + parseFloat(style.borderTopWidth);
    const outer = parseFloat(style.borderTopLeftRadius);
    return {
      name: group.getAttribute('aria-label') ?? document.getElementById(group.getAttribute('aria-labelledby')!)?.textContent,
      rows: new Set(buttons.map(b => b.getBoundingClientRect().top)).size,
      matched: buttons.every(b => parseFloat(getComputedStyle(b).borderTopLeftRadius) + inset === outer),
      overflow: group.scrollWidth > group.clientWidth || buttons.some(b => b.scrollWidth > b.clientWidth),
      oneTabStop: buttons.filter(b => b.tabIndex === 0).length === 1 &&
        buttons.find(b => b.tabIndex === 0)?.getAttribute('aria-checked') === 'true',
    };
  }));
  const evening = groups.find(g => g.name === 'Kveldsmodus');
  assert.equal(evening?.rows, page.viewportSize()?.width === phone.width ? 2 : 1);
  for (const group of groups) {
    assert.ok(group.matched, `${group.name}: radii must match across the inset`);
    assert.ok(!group.overflow, `${group.name}: content must fit the strip`);
    assert.ok(group.oneTabStop, `${group.name}: only the checked option should be tabbable`);
  }
}
async function signIn(page: Page) {
  await page.goto(`${origin}/login`);
  await page.getByLabel('Brukarnamn').fill('ola');
  await page.getByLabel('Passord',{exact:true}).fill(password);
  await page.getByRole('button',{name:'Logg inn'}).click();
  await page.getByRole('heading',{name:'Rammene dine'}).waitFor();
}
async function loadedPhotos(target: Page | import('playwright').Frame, min: number) {
  await target.waitForFunction(n => {
    // A holiday or birthday can content-match on the live clock; use the theme API's print markers.
    const ids = new Set(Array.from(document.querySelectorAll<HTMLImageElement>('[data-id] img, [data-print] img'))
      .filter(img => img.naturalWidth > 0 && img.getBoundingClientRect().width > 0)
      .flatMap(img => {
        const id = img.closest<HTMLElement>('[data-id]')?.dataset.id;
        return id ? [id] : [];
      }));
    return ids.size >= n && !document.querySelector('.k-state:not([hidden])');
  },min,{timeout:30_000});
}

let frameId = '';
let displayUrl = '';

test('admin: onboarding, login, frame setup, settings reach the kiosk, display URL plays photos', {timeout:180_000}, async () => {
  const {context, page, errors} = await open(desktop);
  try {
    // Empty install → onboarding, which explains it is not the Immich login.
    await page.goto(`${origin}/`);
    await page.waitForURL(`${origin}/onboarding`);
    await page.getByText('ikkje Immich-kontoen din').waitFor();
    await shot(page,'01-onboarding');
    const small = await open(phone);
    await small.page.goto(`${origin}/onboarding`);
    await small.page.getByText('ikkje Immich-kontoen din').waitFor();
    await shot(small.page,'01-onboarding');
    await small.context.close();
    assert.deepEqual(small.errors,[]);
    await page.goto(`${origin}/login?error=oidc_access_denied`);
    await page.waitForURL(`${origin}/onboarding?error=oidc_access_denied`);
    await page.getByText('SSO-kontoen din har ikkje tilgang').waitFor();
    await page.getByRole('button',{name:'Lag administrator'}).click();
    await page.getByText('Skriv eit brukarnamn.').waitFor();
    await page.getByLabel('Brukarnamn').fill('ola');
    await page.getByLabel('Passord',{exact:true}).fill(password);
    await page.getByLabel('Gjenta passordet').fill(password);
    await page.getByRole('button',{name:'Lag administrator'}).click();
    await page.getByRole('heading',{name:'Rammene dine'}).waitFor();
    await page.getByText('Du har ingen rammer enno.').waitFor();
    await shot(page,'02-frames-empty');

    // Logout → login; a bad password and an SSO error from ?error= are shown in Nynorsk.
    await page.getByRole('button',{name:'Logg ut'}).click();
    await page.waitForURL(`${origin}/login`);
    await page.getByLabel('Brukarnamn').fill('ola');
    await page.getByLabel('Passord',{exact:true}).fill('wrong password!');
    await page.getByRole('button',{name:'Logg inn'}).click();
    await page.getByText('Feil brukarnamn eller passord.').waitFor();
    await page.goto(`${origin}/login?error=oidc_access_denied`);
    await page.getByText('SSO-kontoen din har ikkje tilgang').waitFor();
    await shot(page,'03-login-error');
    await signIn(page);

    // New frame.
    await page.getByRole('button',{name:'+ Ny ramme'}).first().click();
    await page.getByLabel('Namn på ramma').fill('Stova hjå mormor');
    await shot(page,'04-new-frame-dialog');
    await page.getByRole('button',{name:'Lag ramma'}).click();
    await page.waitForURL(/\/frames\/[0-9a-f-]+$/);
    frameId = page.url().split('/').pop()!;
    await page.getByRole('heading',{name:/Stova hjå mormor/}).waitFor();
    await page.getByText('Kople ramma til Immich først').waitFor();
    // Until setup is done the header leads with the next action.
    assert.equal(await page.locator('.next-step .next-label').textContent(),'Kople til Immich');
    await shot(page,'05-frame-new');
    await anchorsClearTopbar(page);

    // Deep link and the permission checklist come from the shared contract.
    const deep = await page.getByRole('link',{name:/Opne API-nøklar i Immich/}).getAttribute('href');
    assert.match(deep ?? '',/\/user-settings\?isOpen=api-keys$/);
    assert.equal(await page.locator('.perm').count(),8);

    // A key without asset.read, activity.delete and person.read is rejected and the gaps are listed.
    await page.getByLabel('API-nøkkel').fill(LIMITED_KEY);
    await page.getByRole('button',{name:'Kontroller og lagre'}).click();
    await page.getByText('Nøkkelen manglar 3 løyve').waitFor();
    const missing = await page.locator('.perm-missing').evaluateAll(els => els.map(e => (e as HTMLElement).dataset.permission));
    assert.deepEqual(missing,['asset.read','activity.delete','person.read']);
    assert.equal(await page.locator('.perm-ok').count(),5);
    // Recovery sits by the retry button: plain labels first, exact Immich names second.
    const recovery = page.locator('.immich-form .notice-error');
    await recovery.getByText('Legg til desse 3 løyva i Immich, og kontroller på nytt').waitFor();
    assert.deepEqual(await recovery.locator('.missing-list li').allTextContents(),
      ['Lese dato, stad og personar på bileta asset.read','Angre eigne likarklikk og kommentarar activity.delete','Kjenne att personar, til bursdagar person.read']);
    await elShot(page,'#immich','06-immich-missing');

    // The real frame key connects and names the Immich frame user.
    await page.getByLabel('API-nøkkel').fill(FRAME_KEY);
    await page.getByRole('button',{name:'Kontroller på nytt'}).click();
    await page.getByText('Nøkkelen verkar. Ramma er kopla til som Bileteramme.').waitFor();
    await page.getByText('Tilkopla som Bileteramme').waitFor();
    assert.equal(await page.locator('.perm-ok').count(),8);
    // After the first sync, the next step is getting the link onto the screen.
    await page.locator('.next-step .next-label',{hasText:'Kopier lenkja til skjermen'}).waitFor();
    await elShot(page,'.detail-head','05b-next-step');

    // Albums visible to the frame user, with sharer, count and the activity-off warning.
    await page.locator('.album').nth(5).waitFor();
    const albums = await page.locator('.album h3').allTextContents();
    // fake-immich seed: the two base albums plus the Phase 3 collection fixtures
    assert.deepEqual([...albums].sort(),['17. mai','Familiebilete','Feiring i hagen','Jul 2019','På tur','Sommar i Bergen']);
    const tur = page.locator('.album',{hasText:'På tur'});
    await tur.getByText('Likarklikk og kommentarar er av').waitFor();
    await page.locator('.album',{hasText:'Familiebilete'}).getByText('Delt av Marit').waitFor();
    await tur.getByRole('switch').click();
    await tur.getByText('Lagra').waitFor();
    await page.getByText('5 av 6 album blir viste').waitFor();
    await page.locator('.album',{hasText:'Familiebilete'}).getByRole('combobox').selectOption('galleriveggen');
    await page.locator('.album',{hasText:'Familiebilete'}).getByText('Lagra').waitFor();
    await elShot(page,'#album','07-albums');

    // Theme and display settings: tempo, motion, captions → save → kiosk config reflects them.
    const tema = page.locator('#tema');
    await tema.getByRole('radio',{name:'Roleg'}).click();
    await tema.getByRole('radio',{name:'Redusert'}).click();
    await tema.getByRole('switch',{name:'Tekstar'}).click();
    await tema.getByText('Du har endringar som ikkje er lagra.').waitFor();
    await elShot(page,'#tema','08-theme-dirty');
    await tema.getByRole('button',{name:'Lagre'}).click();
    await tema.getByText('✓ Lagra').waitFor();

    // Copy the display URL (clipboard), then fetch the kiosk config with it.
    const skjerm = page.locator('#skjerm');
    await skjerm.getByRole('button',{name:'Kopier'}).click();
    await skjerm.getByText('✓ Kopiert').waitFor();
    // The "link is the key" warning sits in the same box as Kopier; rotating says the screen stops.
    await skjerm.locator('.copy-group').getByText('Lenkja er sjølve nøkkelen.').waitFor();
    await skjerm.locator('.rotate-row').getByText('sluttar å vise bilete til du gjev han den nye lenkja').waitFor();
    await skjerm.locator('.preview-title').getByText('Direkte').waitFor();
    displayUrl = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(displayUrl,await page.locator('#display-url').textContent());
    assert.match(displayUrl,new RegExp(`^${origin}/f/[A-Za-z0-9_-]{20,}$`));
    const token = displayUrl.split('/f/')[1]!;
    const config = await (await fetch(`${origin}/api/f/${token}/config`)).json() as KioskConfig;
    assert.equal(config.settings.tempo,'roleg');
    assert.equal(config.settings.motion,'redusert');
    assert.equal(config.settings.captions,false);
    assert.equal(config.frameUser.name,'Bileteramme');
    assert.deepEqual(Object.values(config.albumThemes),['galleriveggen']);

    // Birthdays.
    const bd = page.locator('#bursdagar');
    await bd.getByLabel('Namn').fill('Mormor');
    await bd.getByLabel('Fødselsdato').fill('1950-03-10');
    await bd.getByRole('button',{name:'+ Legg til'}).click();
    await bd.getByText('10. mars 1950').waitFor();

    // Sync now, then the embedded live preview shows photos.
    await page.locator('#synk').getByRole('button',{name:'Synk no'}).click();
    await page.locator('#synk').getByText(/Ferdig: \d+ bilete/).waitFor();
    const previewConfig = page.waitForRequest(r => new URL(r.url()).pathname === `/api/f/${token}/config`);
    const previewReports: string[] = [];
    page.on('request', r => {
      const path = new URL(r.url()).pathname;
      if (path === `/api/f/${token}/status` || path === `/api/f/${token}/shown`) previewReports.push(path);
    });
    await skjerm.getByRole('button',{name:'Førehandsvising'}).click();
    const configRequest = await previewConfig;
    assert.equal(new URL(configRequest.frame().url()).searchParams.get('preview'),'1');
    assert.equal(configRequest.headers()['x-frame-preview'],'1');
    await loadedPhotos(configRequest.frame(),1);
    // Wait past the kiosk's initial status report (5 s after boot) before checking the stored status.
    await new Promise(resolve => setTimeout(resolve,5500));
    const liveStatus = await page.request.get(`${origin}/api/frames/${config.frameId}/status`);
    assert.equal(liveStatus.status(),200);
    assert.equal(await liveStatus.json(),null);
    assert.deepEqual(previewReports,[],'The preview must not send status or shown reports');

    // YAML always references a secret. Only the separate token field can reveal the value.
    const ha = page.locator('#home-assistant');
    const yaml = (await ha.locator('pre').textContent())!;
    assert.match(yaml,/Authorization: !secret family_frame_[a-f0-9_]+_authorization/);
    assert.ok(yaml.includes(`${origin}/api/control/${frameId}/state`));
    assert.match(yaml,/^rest_command:\n/m);
    assert.match(yaml,/^rest:\n/m);
    const tokenField = ha.locator('#control-token');
    assert.match(await tokenField.inputValue(),/^•{24}$/);
    await ha.getByRole('button',{name:'Vis',exact:true}).click();
    const controlToken = await tokenField.inputValue();
    assert.match(controlToken,/^[A-Za-z0-9_-]{20,}$/);
    assert.equal(await ha.locator('pre').textContent(),yaml);
    assert.ok(!yaml.includes(controlToken));
    await ha.getByRole('button',{name:'Skjul',exact:true}).click();
    await elShot(page,'#skjerm','09b-display-preview',60_000);
    // Full-page capture without the running kiosk iframe (SwiftShader makes it very slow).
    await page.reload();
    await page.getByText('Tilkopla som Bileteramme').waitFor();
    await page.locator('.album').nth(1).waitFor();
    await shot(page,'09-frame-detail');

    // Frames list now shows the configured frame.
    await page.getByRole('link',{name:'← Alle rammer'}).click();
    await page.getByRole('link',{name:'Opne Stova hjå mormor'}).waitFor();
    await page.getByText('Kveld 20:00–07:00').waitFor();
    await shot(page,'10-frames');
  } finally {
    await context.close();
    assert.deepEqual(errors,[],'No unexpected browser console errors on the admin pages');
  }

  // The copied display URL opens the kiosk and shows photos.
  const kiosk = await open({width:1280, height:800});
  try {
    const response = await kiosk.page.goto(displayUrl,{waitUntil:'domcontentloaded'});
    assert.equal(response?.status(),200);
    await loadedPhotos(kiosk.page,2);
  } finally {
    await kiosk.context.close();
    assert.deepEqual(kiosk.errors,[],'No kiosk console errors');
  }
});

test('admin: users, account and instance screens', {timeout:90_000}, async () => {
  const {context, page, errors} = await open(desktop);
  try {
    await signIn(page);
    await page.getByRole('link',{name:'Brukarar'}).click();
    const me = page.locator('.user-row',{hasText:'ola'});
    await me.getByText('Einaste administrator').waitFor();
    assert.ok(await me.getByRole('button',{name:'Gjer til vanleg brukar'}).isDisabled());
    assert.ok(await me.getByRole('button',{name:'Slett ola'}).isDisabled());
    // The disabled self-delete says why, and deleting sits apart from routine role changes.
    await me.locator('.user-danger').getByText('Du kan ikkje slette din eigen konto.').waitFor();
    await page.getByLabel('Brukarnamn').fill('marit');
    const temp = await page.getByLabel('Mellombels passord').inputValue();
    assert.ok(temp.length >= 10);
    await page.getByRole('button',{name:'Lag kontoen'}).click();
    await page.getByText('Kontoen «marit» er laga.').waitFor();
    const handoff = page.locator('.handoff');
    await handoff.getByText('Vis berre no – kopier og gje vidare.').waitFor();
    assert.equal(await handoff.locator('code').nth(1).textContent(),temp);
    const marit = page.locator('.user-row',{hasText:'marit'});
    await marit.getByRole('button',{name:'Gjer til administrator'}).click();
    await marit.getByText('Administrator',{exact:true}).waitFor();
    await me.getByRole('button',{name:'Gjer til vanleg brukar'}).waitFor({state:'visible'});
    assert.ok(!(await me.getByRole('button',{name:'Gjer til vanleg brukar'}).isDisabled()));
    await shot(page,'11-users');
    await marit.getByRole('button',{name:'Slett marit'}).click();
    await page.getByRole('dialog').getByText('Slette marit?').waitFor();
    await shot(page,'12-users-delete-confirm');
    await page.getByRole('dialog').getByRole('button',{name:'Slett'}).click();
    await marit.waitFor({state:'detached'});

    await page.getByRole('link',{name:'Instansen'}).click();
    await page.getByText(origin,{exact:true}).waitFor();
    await page.getByText("'self'",{exact:true}).waitFor();
    await shot(page,'13-instance');

    await page.getByRole('link',{name:'Kontoen min'}).click();
    await page.getByLabel('Noverande passord').fill(password);
    await page.getByLabel('Nytt passord').fill(password);
    await page.getByLabel('Gjenta passordet').fill(password);
    await page.getByRole('button',{name:'Byt passord'}).click();
    await page.getByText('Det nye passordet må vere ulikt det gamle.').waitFor();
    await shot(page,'14-account');
  } finally {
    await context.close();
    assert.deepEqual(errors,[],'No unexpected browser console errors');
  }
});

test('admin: phone-width screenshots', {timeout:90_000}, async () => {
  const {context, page, errors} = await open(phone);
  try {
    await page.goto(`${origin}/login?error=invalid_oidc_flow`);
    await page.getByText('SSO-innlogginga vart avbroten').waitFor();
    await shot(page,'03-login-error');
    await signIn(page);
    await shot(page,'10-frames');
    await page.goto(`${origin}/frames/${frameId}`);
    await page.getByText('Tilkopla som Bileteramme').waitFor();
    // Once a screen has reported in, settled sections start collapsed; open the albums for the capture.
    const albumToggle = page.locator('#album .step-toggle');
    if (await albumToggle.count() && await albumToggle.getAttribute('aria-expanded') === 'false') await albumToggle.click();
    await page.locator('.album').nth(1).waitFor();
    await shot(page,'09-frame-detail');
    await noOverflow(page);
    // Phones fold advanced options; anchors still clear the (taller, wrapped) top bar.
    assert.equal(await page.locator('#home-assistant details.advanced').evaluate(d => (d as HTMLDetailsElement).open),false);
    assert.equal(await page.locator('#tema details.advanced').evaluate(d => (d as HTMLDetailsElement).open),false);
    await anchorsClearTopbar(page);
    await page.locator('#tema').getByRole('radio',{name:'Livleg'}).click();
    await page.locator('#tema').scrollIntoViewIfNeeded();
    await elShot(page,'#tema','08-theme-dirty');
    await page.goto(`${origin}/users`);
    await page.locator('.user-row').first().waitFor();
    await shot(page,'11-users');
    await noOverflow(page);
    await page.goto(`${origin}/instance`);
    await page.getByText(origin,{exact:true}).waitFor();
    await shot(page,'13-instance');
    await noOverflow(page);
    await page.goto(`${origin}/account`);
    await page.getByRole('heading',{name:'Byt passord'}).waitFor();
    await shot(page,'14-account');
    await page.getByRole('button',{name:'Logg ut'}).click();
    await page.waitForURL(`${origin}/login`);
  } finally {
    await context.close();
    assert.deepEqual(errors,[],'No unexpected browser console errors');
  }
});

/**
 * WCAG contrast of visible text against its composited background (alpha layers blended up to the
 * first opaque ancestor). Returns offenders below 4.5:1 (3:1 for ≥ 24px or bold ≥ 18.66px).
 * A string script, so tsx's __name helper does not leak into the page.
 */
const CONTRAST_AUDIT = `(() => {
  const parse = c => { const m = c.match(/rgba?\\(([^)]+)\\)/); if (!m) return [0,0,0,0]; const p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return [p[0],p[1],p[2],p.length > 3 ? p[3] : 1]; };
  const lum = ([r,g,b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126*f(r) + 0.7152*f(g) + 0.0722*f(b); };
  const over = (top, under) => { const a = top[3]; return [top[0]*a + under[0]*(1-a), top[1]*a + under[1]*(1-a), top[2]*a + under[2]*(1-a), 1]; };
  const bgOf = el => { const layers = []; for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c[3] > 0) { layers.push(c); if (c[3] >= 1) break; } } let base = [255,255,255,1]; for (const l of layers.reverse()) base = over(l, base); return base; };
  const out = [];
  for (const el of document.querySelectorAll('h1,h2,h3,p,span,a,button,label,dt,dd,li,code,legend,summary')) {
    const text = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join('');
    if (!text) continue;
    const r = el.getBoundingClientRect(), st = getComputedStyle(el);
    if (!r.width || !r.height || st.visibility === 'hidden' || Number(st.opacity) < 0.95 || el.closest('[aria-hidden="true"],.sr-only,:disabled,[hidden],.is-excluded,iframe,.code-block')) continue;
    const fg = over(parse(st.color), bgOf(el)), bg = bgOf(el);
    const L1 = lum(fg), L2 = lum(bg), ratio = (Math.max(L1,L2) + 0.05) / (Math.min(L1,L2) + 0.05);
    const size = parseFloat(st.fontSize), large = size >= 24 || (size >= 18.66 && Number(st.fontWeight) >= 700);
    if (ratio < (large ? 3 : 4.5)) out.push(text.slice(0,40) + ' ' + ratio.toFixed(2));
  }
  return [...new Set(out)].slice(0, 12);
})()`;
async function contrastOk(page: Page, label: string) {
  const bad = await page.evaluate(CONTRAST_AUDIT) as string[];
  assert.deepEqual(bad,[],`Low contrast (${label})`);
}

test('admin: saved keys, all albums with exclusions, hidden photos, collapse, dark mode and live preview', {timeout:240_000}, async () => {
  const {context, page, errors} = await open(desktop);
  const fakeAdmin = (path: string, body: unknown) => fetch(`${immichOrigin}${path}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}).then(async r => {
    assert.equal(r.status,201); return r.json() as Promise<{id:string}>;
  });
  try {
    await signIn(page);
    // A second frame reuses the saved key: the dialog lists it without any secret.
    await page.getByRole('button',{name:'+ Ny ramme'}).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Namn på ramma').fill('Hytta');
    const saved = dialog.getByRole('radio',{name:/^Bileteramme · 127\.0\.0\.1:\d+ · brukt av 1 ramme$/});
    await saved.waitFor();
    assert.ok(!(await dialog.textContent())!.includes(FRAME_KEY));
    await saved.check();
    await shot(page,'15-new-frame-saved-key');
    await dialog.getByRole('button',{name:'Lag ramma'}).click();
    await page.waitForURL(/\/frames\/[0-9a-f-]+$/);
    const hytta = page.url().split('/').pop()!;
    await page.getByText('Tilkopla som Bileteramme').waitFor();
    const keys = await (await page.request.get(`${origin}/api/immich-keys`)).json() as {frameCount:number}[];
    assert.deepEqual(keys.map(k => k.frameCount),[2]);

    // All albums is the default; exclude one; a newly shared album joins at the next sync.
    const album = page.locator('#album');
    await album.getByRole('radio',{name:'Alle album',exact:true}).waitFor();
    assert.equal(await album.getByRole('radio',{name:'Alle album',exact:true}).getAttribute('aria-checked'),'true');
    await album.locator('.album').nth(5).waitFor();
    await album.locator('.album',{hasText:'Jul 2019'}).getByRole('switch').click();
    await album.getByText('5 av 6 album blir viste').waitFor();
    await fakeAdmin('/__fake/add-album',{name:'Påske på hytta',assetIds:[]});
    await page.locator('#synk').getByRole('button',{name:'Synk no'}).click();
    await page.locator('#synk').getByText(/Ferdig: \d+ bilete/).waitFor();
    await page.reload();
    const fresh = album.locator('.album',{hasText:'Påske på hytta'});
    await fresh.getByText('Nytt',{exact:true}).waitFor();
    assert.equal(await fresh.getByRole('switch').getAttribute('aria-checked'),'true');
    await album.getByText('6 av 7 album blir viste').waitFor();
    // Explicit selection keeps what is shown; albums shared later wait for a choice.
    await album.getByRole('radio',{name:'Berre valde'}).click();
    await album.getByText('Berre albuma du vel, blir viste.').waitFor();
    await album.getByText('6 av 7 album blir viste').waitFor();
    await fakeAdmin('/__fake/add-album',{name:'Seinare album',assetIds:[]});
    await page.locator('#synk').getByRole('button',{name:'Synk no'}).click();
    await page.locator('#synk').getByText(/Ferdig: \d+ bilete/).waitFor();
    await page.reload();
    const later = album.locator('.album',{hasText:'Seinare album'});
    await later.waitFor();
    assert.equal(await later.getByRole('switch').getAttribute('aria-checked'),'false');
    await elShot(page,'#album','16-albums-selected');
    await album.getByRole('radio',{name:'Alle album',exact:true}).click();
    await album.getByText('7 av 8 album blir viste').waitFor();
    await elShot(page,'#album','16b-albums-all-except');

    // Hide from the display endpoint (the kiosk focus button) and through the admin API. The admin page keeps
    // only a folded list at the very end (decision 0020): no «on screen now» block, nothing in the step nav.
    const frame = await (await page.request.get(`${origin}/api/frames/${hytta}`)).json() as {displayToken:string};
    const kiosk = `${origin}/api/f/${frame.displayToken}`;
    const programme = await (await page.request.get(`${kiosk}/programme?count=3`)).json() as {chapters:{photos:{id:string}[]}[]};
    const [first, second, third] = [...new Set(programme.chapters.flatMap(c => c.photos.map(p => p.id)))];
    assert.ok(first && second && third, 'the fixture must supply three distinct photos');
    assert.equal((await page.request.post(`${kiosk}/photo/${first}/hide`)).status(),204);
    // A real screen reports two photos, which also completes setup for the collapse check below.
    assert.equal((await page.request.post(`${kiosk}/status`,{data:{viewport:{width:1480,height:1040,dpr:1},themeId:'galleriveggen',chapterId:null,
      visibleAssetIds:[second,third],fps:58,userAgent:'e2e',evening:false}})).status(),204);
    assert.equal((await page.request.post(`${origin}/api/frames/${hytta}/hidden`,{data:{assetId:second}})).status(),204);
    await page.reload();
    const hidden = page.locator('#skjulte');
    assert.equal(await page.locator('.steps > section').last().getAttribute('id'),'skjulte','hidden photos come last');
    assert.equal(await page.locator('.steps-nav a[href="#skjulte"]').count(),0);
    assert.equal(await hidden.locator('.step-summary').textContent(),'2 skjulte bilete');
    assert.equal(await hidden.locator('.on-screen').count(),0);
    assert.ok(!(await hidden.locator('.hidden-list').isVisible()));
    await hidden.getByRole('button',{name:'Endre Skjulte bilete'}).click();
    await hidden.locator('.hidden-list .thumb').nth(1).waitFor();
    await hidden.getByText('Skjult frå skjermen').waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('#skjulte img')].every(i => i.complete && i.naturalWidth > 0));
    await elShot(page,'#skjulte','17-hidden');
    const ids = (await (await page.request.get(`${kiosk}/programme?count=10`)).json() as {chapters:{photos:{id:string}[]}[]}).chapters.flatMap(c => c.photos.map(p => p.id));
    assert.ok(!ids.includes(first!) && !ids.includes(second!));
    await hidden.locator(`[data-asset="${first}"]`).getByRole('button',{name:/^Vis biletet frå .* igjen$/}).click();
    await hidden.locator(`[data-asset="${first}"]`).waitFor({state:'detached'});
    assert.equal(await hidden.locator('.hidden-list .thumb').count(),1);

    // «Einingar» (decision 0019): a browser registers via GET /config?device=, the preview never does;
    // the admin edits its overrides and name without touching the shared settings.
    const deviceId = 'e2e-device-0001';
    assert.equal((await page.request.get(`${kiosk}/config?device=${deviceId}`,{headers:{'X-Frame-Preview':'1'}})).status(),200);
    assert.equal((await (await page.request.get(`${origin}/api/frames/${hytta}/devices`)).json() as unknown[]).length,0,'the preview is not a device');
    const registered = await (await page.request.get(`${kiosk}/config?device=${deviceId}`)).json() as {device?:{id:string; name:string; overrides:object}};
    assert.deepEqual([registered.device?.id, registered.device?.name, registered.device?.overrides],[deviceId,'Eining 1',{}]);
    assert.equal((await page.request.get(`${kiosk}/config?device=bad id`)).status(),400);
    assert.equal((await page.request.post(`${kiosk}/status`,{data:{viewport:{width:1280,height:800,dpr:1.5},themeId:'stille',chapterId:null,
      visibleAssetIds:[],fps:60,userAgent:'e2e',evening:true,deviceId,scheme:'dark'}})).status(),204);
    await page.reload();
    const einingar = page.locator('#einingar');
    const card = einingar.locator(`[data-device="${deviceId}"]`);
    await card.getByText('Eining 1',{exact:true}).waitFor();
    await card.getByText('No: Stille · mørk · kveldsmodus').waitFor();
    await card.getByText('Følgjer standarden').waitFor();
    await card.getByRole('button',{name:'Endre val'}).click();
    const tempo = card.locator('[data-field="tempo"]');
    const inheritTempo = tempo.getByRole('radio',{name:/^Standard \(/});
    assert.equal(await inheritTempo.getAttribute('aria-checked'),'true');
    await card.locator('[data-field="appearance"]').getByRole('radio',{name:'Alltid mørk',exact:true}).click();
    await card.getByText('Eitt val er endra på denne eininga').waitFor();
    await tempo.getByRole('radio',{name:'Roleg',exact:true}).click();
    await card.getByText('2 val er endra på denne eininga').waitFor();
    await card.getByLabel('Namn').fill('Stova');
    await card.getByRole('button',{name:'Lagre namn'}).click();
    await card.getByText('Stova',{exact:true}).waitFor();
    const listed = await (await page.request.get(`${origin}/api/frames/${hytta}/devices`)).json() as {name:string; overrides:object}[];
    assert.deepEqual(listed.map(d => [d.name,d.overrides]),[['Stova',{appearance:'dark',tempo:'roleg'}]]);
    const kioskView = await (await page.request.get(`${kiosk}/config?device=${deviceId}`)).json() as {device:{name:string; overrides:object}; settings:{appearance:{mode:string}; tempo:string}};
    assert.deepEqual([kioskView.device.name,kioskView.device.overrides,kioskView.settings.tempo],['Stova',{appearance:'dark',tempo:'roleg'},'normal']);
    await elShot(page,'#einingar','23-devices');
    // «Standard» clears one override
    await inheritTempo.click();
    await card.getByText('Eitt val er endra på denne eininga').waitFor();
    // A report already in flight may still name the second (hidden) photo. Keep the screen's status
    // for the collapse check, but ensure the hidden photo cannot become a broken admin card thumbnail.
    assert.equal((await page.request.post(`${kiosk}/status`,{data:{viewport:{width:1480,height:1040,dpr:1},themeId:'galleriveggen',chapterId:null,
      visibleAssetIds:[second,third],fps:58,userAgent:'e2e',evening:false}})).status(),204);
    const status = await (await page.request.get(`${origin}/api/frames/${hytta}/status`)).json() as {visibleAssetIds:string[]};
    assert.deepEqual(status.visibleAssetIds,[third]);

    // Revisiting a set-up frame: settled sections are folded to one-line summaries.
    await page.reload();
    const immichHead = page.locator('#immich .step-summary');
    assert.match((await immichHead.textContent())!,/^Tilkopla som Bileteramme · 127\.0\.0\.1:\d+$/);
    assert.equal(await page.locator('#album .step-summary').textContent(),'Alle album unnateke 1');
    assert.equal(await page.locator('#home-assistant .step-summary').textContent(),'Styringsnøkkel og oppsett er klare');
    assert.ok(!(await page.locator('#album .album').first().isVisible()));
    await shot(page,'18-frame-collapsed');
    await page.getByRole('button',{name:'Endre Album'}).click();
    await page.locator('#album .album').first().waitFor();
    await page.reload();
    await page.locator('#album .album').first().waitFor();
    assert.equal(await page.locator('#immich .step-toggle').getAttribute('aria-expanded'),'false');
    // The step nav opens a folded section.
    await page.locator('.steps-nav').getByRole('link',{name:'Home Assistant'}).click();
    await page.locator('#home-assistant pre').waitFor();
    await contrastOk(page,'light');

    // Live preview with unsaved settings, a size switcher and a forced evening.
    const tema = page.locator('#tema');
    await segmentedGeometry(page);
    const evening = tema.getByRole('radiogroup',{name:'Kveldsmodus'});
    const schedule = evening.getByRole('radio',{name:'Tidsplan'});
    const never = evening.getByRole('radio',{name:'Aldri'});
    await schedule.press('ArrowLeft');
    assert.equal(await never.getAttribute('aria-checked'),'true');
    assert.ok(await never.evaluate(el => el === document.activeElement));
    await never.press('ArrowRight');
    assert.equal(await schedule.getAttribute('aria-checked'),'true');
    await schedule.press('ArrowDown');
    const device = evening.getByRole('radio',{name:'Følg eininga'});
    assert.equal(await device.getAttribute('aria-checked'),'true');
    await device.press('ArrowRight');
    assert.ok(await evening.getByRole('radio',{name:'Følg Home Assistant'}).evaluate(el => el === document.activeElement));
    await tema.getByText('Kveldsmodus når Home Assistant er i mørk modus').waitFor();
    await tema.locator('.appearance-mode').getByRole('radio',{name:'Alltid mørk'}).click();
    await tema.getByText('Alltid den mørke varianten.').waitFor();
    await tema.locator('.appearance-mode').getByRole('radio',{name:'Tidsplan'}).click();
    await tema.locator('input[type=range]').fill('50');
    const skjerm = page.locator('#skjerm');
    // Day first: the e2e clock is real time, and Galleriveggen is what loadedPhotos understands.
    await skjerm.getByRole('radio',{name:'Dag',exact:true}).click();
    const previewConfig = page.waitForRequest(r => new URL(r.url()).pathname === `/api/f/${frame.displayToken}/config`);
    await skjerm.getByRole('button',{name:'Førehandsvising'}).click();
    const configRequest = await previewConfig;
    assert.equal(configRequest.headers()['x-frame-preview'],'1');
    await skjerm.getByText('Viser endringane i «Tema og visning» som ikkje er lagra enno.').waitFor();
    const inner = configRequest.frame();
    await loadedPhotos(inner,1);
    // «Kveld» previews the dark variant with dimmed photos: a dark wall gets no overlay, the photos 50 %
    await skjerm.getByRole('radio',{name:'Kveld',exact:true}).click();
    await inner.waitForFunction(() => {
      const r = document.querySelector<HTMLElement>('.k-root')!;
      return r.dataset.scheme === 'dark' && r.style.getPropertyValue('--k-photo-dim') === '0.5' && Number(document.querySelector<HTMLElement>('.k-dim')?.style.opacity) === 0;
    });
    await skjerm.getByRole('radio',{name:'Dag',exact:true}).click();
    // back to day: no dimming, and the light variant unless a dark-only theme (Jul in December) has the wall
    await inner.waitForFunction(() => {
      const r = document.querySelector<HTMLElement>('.k-root')!;
      const darkOnly = ['kino','jul','nyttar','lysbilete'].includes(document.querySelector<HTMLElement>('.k-theme')?.dataset.theme ?? '');
      return (darkOnly || r.dataset.scheme === 'light') && !('dimmed' in r.dataset);
    });
    await skjerm.getByRole('radio',{name:'3:4 ståande'}).click();
    assert.equal(await skjerm.locator('iframe').getAttribute('width'),'768');
    await inner.waitForFunction(() => innerWidth === 768 && innerHeight === 1024);
    await elShot(page,'#skjerm','19-preview-portrait',60_000);
    // Unsaved: the stored settings did not change.
    const stored = await (await page.request.get(`${origin}/api/frames/${hytta}`)).json() as {settings:{evening:{mode:string; dim:number}}};
    assert.deepEqual([stored.settings.evening.mode,stored.settings.evening.dim],['schedule',0.8]);
    await tema.getByRole('button',{name:'Angre'}).click();

    // Dark mode: system by default, manual choice persists per browser.
    await page.reload();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme),'light');
    await page.getByRole('radio',{name:'Mørkt',exact:true}).click();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme),'dark');
    await page.reload();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme),'dark');
    await page.locator('#immich .step-summary').waitFor();
    await segmentedGeometry(page);
    await contrastOk(page,'dark, collapsed');
    await shot(page,'20-frame-dark');
    await page.getByRole('button',{name:'Endre Kople til Immich'}).click();
    await page.locator('#immich summary').click();
    await page.locator('#immich .perms').waitFor();
    await contrastOk(page,'dark, expanded');
    await shot(page,'21-frame-dark-expanded');
    await page.goto(`${origin}/`);
    await page.getByRole('link',{name:'Opne Hytta'}).waitFor();
    await contrastOk(page,'dark, frames');
    await shot(page,'22-frames-dark');
    await page.getByRole('radio',{name:'Som eininga'}).click();
    assert.equal(await page.evaluate(() => localStorage.getItem('bileteramma.appearance')),null);
  } finally {
    await context.close();
    assert.deepEqual(errors,[],'No unexpected browser console errors');
  }

  // The system preference is followed when no choice is stored; phone captures in both schemes.
  for (const scheme of ['dark','light'] as const) {
    const small = await browser.newContext({viewport:phone, deviceScaleFactor:1, locale:'nn-NO', timezoneId:'Europe/Oslo', colorScheme:scheme});
    const pg = await small.newPage();
    pg.setDefaultTimeout(20_000);
    const errs: string[] = [];
    pg.on('pageerror', e => errs.push(e.message));
    try {
      await pg.goto(`${origin}/login`);
      await pg.getByRole('heading',{name:'Logg inn'}).waitFor();
      assert.equal(await pg.evaluate(() => document.documentElement.dataset.theme),scheme);
      await shot(pg,`03b-login-${scheme}`);
      await signIn(pg);
      await shot(pg,`10-frames-${scheme}`);
      await pg.goto(`${origin}/frames/${frameId}`);
      await pg.getByText('Tilkopla som Bileteramme').first().waitFor();
      await noOverflow(pg);
      await segmentedGeometry(pg);
      await contrastOk(pg,`phone ${scheme}`);
      await shot(pg,`09-frame-detail-${scheme}`);
      await pg.goto(`${origin}/`);
      await pg.getByRole('link',{name:'Opne Hytta'}).click();
      await pg.locator('#skjulte').getByRole('button',{name:'Endre Skjulte bilete'}).click();
      await pg.locator('#skjulte .hidden-list .thumb').first().waitFor();
      await elShot(pg,'#skjulte',`17-hidden-${scheme}`);
      await pg.locator('#einingar [data-device]').getByRole('button',{name:'Endre val'}).click();
      await noOverflow(pg);
      await contrastOk(pg,`phone devices ${scheme}`);
      await elShot(pg,'#einingar',`23-devices-${scheme}`);
    } finally {
      await small.close();
      assert.deepEqual(errs,[]);
    }
  }
  // Desktop login in both schemes (the gallery wall panel).
  for (const scheme of ['light','dark'] as const) {
    const ctx = await browser.newContext({viewport:{width:1440,height:900}, deviceScaleFactor:1, locale:'nn-NO', colorScheme:scheme});
    const pg = await ctx.newPage();
    try {
      await pg.goto(`${origin}/login`);
      await pg.getByRole('heading',{name:'Logg inn'}).waitFor();
      await pg.evaluate(async () => { await document.fonts.ready; });
      await pg.screenshot({path:join(outDir,'1280x800',`03c-login-wall-${scheme}.png`)});
      // The prints sit side by side without overlapping, and the tagline sits below them on the wall.
      const boxes = await pg.locator('.g-print').evaluateAll(els => els.map(e => e.getBoundingClientRect().toJSON() as DOMRect));
      for (let a = 0; a < boxes.length; a++) for (let b = a + 1; b < boxes.length; b++) {
        const x = boxes[a]!, y = boxes[b]!;
        assert.ok(x.right <= y.left || y.right <= x.left || x.bottom <= y.top || y.bottom <= x.top, `prints ${a} and ${b} overlap`);
      }
      const caption = await pg.locator('.auth-wall-caption').evaluate(e => e.getBoundingClientRect().top);
      assert.ok(boxes.every(b => b.bottom <= caption), 'tagline overlaps the prints');
      await contrastOk(pg,`login ${scheme}`);
    } finally { await ctx.close(); }
  }
});
