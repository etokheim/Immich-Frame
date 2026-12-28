/**
 * SSO sign-in methods end to end against the production server and an in-process fake OIDC provider:
 * an SSO login creates a duplicate account; the local admin links SSO from «Kontoen min» and takes the
 * duplicate over; the admin restricts password sign-in to administrators in «Instansen»; the login page
 * then puts SSO first with the password form folded away. Screenshots land in tools/harness/out/admin/.
 */
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { launch } from './fixture.js';

const outDir = fileURLToPath(new URL('../../harness/out/admin/', import.meta.url));
const password = `e2e ${randomBytes(9).toString('base64url')}`;
const desktop = {width:1280, height:800}, phone = {width:390, height:844};
let origin = '', issuer = '';
let browser: Browser;
const cleanups: (() => Promise<void>)[] = [];

// ---------------------------------------------------------------- fake OIDC provider (auto-consents)
const keys = generateKeyPairSync('rsa',{modulusLength:2048});
const b64 = (x: unknown) => Buffer.from(JSON.stringify(x)).toString('base64url');
const jwt = (claims: unknown) => {
  const value = `${b64({alg:'RS256',kid:'k',typ:'JWT'})}.${b64(claims)}`;
  return `${value}.${sign('RSA-SHA256',Buffer.from(value),keys.privateKey).toString('base64url')}`;
};
const identity = {sub:'erling-uuid', preferred_username:'erling', name:'Erling', email:'erling@example.test', groups:['immich-frame-users']};
const codes = new Map<string,{nonce:string; challenge:string; redirect:string}>();
function idp(): Promise<Server> {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, issuer);
    const json = (status: number, body: unknown) => { res.writeHead(status,{'Content-Type':'application/json'}); res.end(JSON.stringify(body)); };
    if (url.pathname === '/.well-known/openid-configuration') return json(200,{issuer,authorization_endpoint:`${issuer}/authorize`,
      token_endpoint:`${issuer}/token`,jwks_uri:`${issuer}/jwks`,id_token_signing_alg_values_supported:['RS256'],response_types_supported:['code'],
      subject_types_supported:['public'],token_endpoint_auth_methods_supported:['client_secret_basic'],code_challenge_methods_supported:['S256']});
    if (url.pathname === '/jwks') return json(200,{keys:[{...keys.publicKey.export({format:'jwk'}),kid:'k',use:'sig',alg:'RS256'}]});
    if (url.pathname === '/authorize') {
      const code = randomUUID(), q = url.searchParams, back = new URL(q.get('redirect_uri')!);
      codes.set(code,{nonce:q.get('nonce')!, challenge:q.get('code_challenge')!, redirect:back.href});
      back.searchParams.set('code',code); back.searchParams.set('state',q.get('state')!);
      res.writeHead(302,{Location:back.href}); return res.end();
    }
    if (url.pathname === '/token') {
      let raw = ''; for await (const chunk of req) raw += chunk;
      const form = new URLSearchParams(raw), issued = codes.get(form.get('code') ?? '');
      codes.delete(form.get('code') ?? '');
      if (!issued || createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== issued.challenge) return json(400,{error:'invalid_grant'});
      const now = Math.floor(Date.now()/1000);
      return json(200,{token_type:'Bearer',access_token:'t',expires_in:60,id_token:jwt({iss:issuer,aud:'frame',iat:now,exp:now+60,nonce:issued.nonce,email_verified:true,...identity})});
    }
    json(404,{error:'not_found'});
  });
  return new Promise(resolve => server.listen(0,'127.0.0.1',() => resolve(server)));
}

before(async () => {
  const dir = await mkdtemp(join(tmpdir(),'frame-sso-e2e-'));
  cleanups.push(() => rm(dir,{recursive:true,force:true}));
  const provider = await idp();
  issuer = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  cleanups.push(() => new Promise(r => provider.close(() => r())));
  const server = await launch(['apps/server/dist/server.mjs'],{NODE_ENV:'test', HOST:'127.0.0.1', PORT:'0', DATA_DIR:dir,
    APP_SECRET:randomBytes(32).toString('base64url'), AUTH_MODE:'both', OIDC_ISSUER:issuer, OIDC_CLIENT_ID:'frame', OIDC_CLIENT_SECRET:'secret',
    OIDC_SCOPES:'openid profile email', OIDC_BUTTON_TEXT:'Logg inn med Authentik', OIDC_ALLOWED_GROUPS:'immich-frame-users',
    ACTIVITY_POLL_MS:'60000'},/^Frame server listening on port (\d+)$/);
  cleanups.push(server.stop);
  origin = server.origin;
  await mkdir(join(outDir,'1280x800'),{recursive:true});
  await mkdir(join(outDir,'390x844'),{recursive:true});
  browser = await chromium.launch();
}, {timeout:60_000});
after(async () => {
  try { await browser?.close(); } finally { for (const c of cleanups.reverse()) await c(); }
});

async function shot(page: Page, name: string) {
  const vp = page.viewportSize()!;
  await page.evaluate(async () => { scrollTo(0,0); await document.fonts.ready; });
  await page.screenshot({path:join(outDir,`${vp.width}x${vp.height}`,`${name}.png`), fullPage:true, animations:'disabled'});
}
async function noOverflow(page: Page) {
  const w = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(w <= 0, `page scrolls sideways by ${w}px`);
}
async function context(viewport = desktop) {
  const ctx = await browser.newContext({viewport, deviceScaleFactor:1, locale:'nn-NO', timezoneId:'Europe/Oslo'});
  const page = await ctx.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  return {ctx, page, errors};
}

test('SSO: link from «Kontoen min» takes over the duplicate; password sign-in for admins only; SSO-first login', {timeout:120_000}, async () => {
  const admin = await context(), sso = await context();
  try {
    // local admin «ola»
    await admin.page.goto(`${origin}/onboarding`);
    await admin.page.getByLabel('Brukarnamn').fill('ola');
    await admin.page.getByLabel('Passord',{exact:true}).fill(password);
    await admin.page.getByLabel('Gjenta passordet').fill(password);
    await admin.page.getByRole('button',{name:'Lag administrator'}).click();
    await admin.page.getByRole('heading',{name:'Rammene dine'}).waitFor();

    // the same person signs in with SSO elsewhere first: a separate, unused account appears
    await sso.page.goto(`${origin}/login`);
    await sso.page.getByRole('link',{name:'Logg inn med Authentik'}).click();
    await sso.page.getByRole('heading',{name:'Rammene dine'}).waitFor();
    assert.equal((await (await sso.page.request.get(`${origin}/api/auth/me`)).json()).username,'erling');

    // link from «Kontoen min»: confirm the take-over
    await admin.page.goto(`${origin}/account`);
    await shot(admin.page,'15-account-methods');
    // Authentik may name the duplicate with a UUID: the dialog must wrap it, not grow past its own edge
    const longName = 'Erling-7f2ef17d-0e61-4eed-b67e-3429b961c55c';
    await admin.page.route('**/api/auth/oidc/link/takeover', async route => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      await route.fulfill({response, json:{...await response.json(), username:longName}});
    });
    await admin.page.getByRole('button',{name:'Kopla til Authentik'}).click();
    const dialog = admin.page.getByRole('dialog');
    await dialog.getByText('Ta over den andre kontoen?').waitFor();
    await dialog.getByText(`«${longName}» blir sletta, og Authentik loggar deg inn som «ola» frå no av.`).waitFor();
    for (const viewport of [{width:390,height:844}, desktop]) {
      await admin.page.setViewportSize(viewport);
      const over = await dialog.evaluate(d => {
        const right = d.getBoundingClientRect().right;
        return [d.scrollWidth - d.clientWidth, ...[...d.querySelectorAll('button')].map(b => Math.max(b.getBoundingClientRect().right - right, b.scrollWidth - b.clientWidth))];
      });
      assert.ok(over.every(px => px <= 0), `dialog content overflows by ${over}px at ${viewport.width}`);
      await shot(admin.page,'16-account-takeover');
    }
    await dialog.getByRole('button',{name:'Slett og ta over'}).click();
    await admin.page.getByText('Authentik er kopla til kontoen din.').waitFor();
    await admin.page.locator('[data-method="sso"]').getByRole('button',{name:'Kopla frå'}).waitFor();
    assert.equal(new URL(admin.page.url()).search,'');
    await shot(admin.page,'17-account-linked');

    // SSO now reaches «ola»; the duplicate is gone
    await sso.page.goto(`${origin}/api/auth/oidc/start`);
    await sso.page.getByRole('heading',{name:'Rammene dine'}).waitFor();
    const me = await (await sso.page.request.get(`${origin}/api/auth/me`)).json();
    assert.deepEqual([me.username,me.password,me.sso,me.role],['ola',true,true,'admin']);
    await admin.page.goto(`${origin}/users`);
    await admin.page.locator('.user-row').first().waitFor();
    assert.equal(await admin.page.locator('.user-row').count(),1);
    await admin.page.locator('.user-row').getByText('SSO',{exact:true}).waitFor();

    // «Instansen»: password sign-in for administrators only
    await admin.page.goto(`${origin}/instance`);
    const panel = admin.page.locator('[data-section="sign-in"]');
    await panel.getByRole('radio',{name:'Berre administratorar'}).click();
    await shot(admin.page,'18-instance-sign-in');
    await panel.getByRole('button',{name:'Lagre'}).click();
    await admin.page.getByRole('dialog').getByText('Stramme inn innlogginga?').waitFor();
    await admin.page.getByRole('dialog').getByRole('button',{name:'Berre administratorar'}).click();
    await panel.getByText('Lagra.').waitFor();
    await panel.getByRole('button',{name:'Tilbake til standard (AUTH_MODE)'}).waitFor();

    // login page: SSO first, the password form folded as the administrators' fallback
    await admin.page.getByRole('button',{name:'Logg ut'}).click();
    await admin.page.waitForURL(`${origin}/login`);
    const summary = admin.page.getByText('Logg inn som administrator med passord');
    await summary.waitFor();
    assert.equal(await admin.page.getByLabel('Brukarnamn').isVisible(),false);
    await shot(admin.page,'19-login-sso-first');
    await summary.click();
    await admin.page.getByLabel('Brukarnamn').fill('ola');
    await admin.page.getByLabel('Passord',{exact:true}).fill(password);
    await admin.page.getByRole('button',{name:'Logg inn',exact:true}).click();
    await admin.page.getByRole('heading',{name:'Rammene dine'}).waitFor();

    // phone widths
    const phonePage = await context(phone);
    try {
      await phonePage.page.goto(`${origin}/login`);
      await phonePage.page.getByText('Logg inn som administrator med passord').waitFor();
      await shot(phonePage.page,'19-login-sso-first');
      await noOverflow(phonePage.page);
      await phonePage.page.getByRole('link',{name:'Logg inn med Authentik'}).click();
      await phonePage.page.getByRole('heading',{name:'Rammene dine'}).waitFor();
      for (const [path, name, ready] of [['/account','17-account-linked','Innloggingsmåtar'],['/instance','18-instance-sign-in','Innlogging']] as const) {
        await phonePage.page.goto(`${origin}${path}`);
        await phonePage.page.getByRole('heading',{name:ready,exact:true}).waitFor();
        await shot(phonePage.page,name);
        await noOverflow(phonePage.page);
      }
      assert.deepEqual(phonePage.errors,[]);
    } finally { await phonePage.ctx.close(); }
  } finally {
    await admin.ctx.close(); await sso.ctx.close();
    assert.deepEqual([...admin.errors,...sso.errors],[]);
  }
});
