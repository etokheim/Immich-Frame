import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { readConfig } from '../src/config.js';
import { createServer } from '../src/index.js';
import { recovery } from '../src/recovery.js';

const keys = generateKeyPairSync('rsa',{modulusLength:2048});
const kid = 'oidc-test-key';
const secret = 'oidc-test-client-secret';
const signup = '/api/auth/onboarding', start = '/api/auth/oidc/start', callback = '/api/auth/oidc/callback';
const pass = {username:'local-admin',password:'test-only password'};
const cookieFrom = (r: Response,name: string) => r.headers.getSetCookie().find(s => s.startsWith(`${name}=`))?.split(';')[0];
const b64 = (x: unknown) => Buffer.from(JSON.stringify(x)).toString('base64url');
function idToken(claims: unknown) {
  const value = `${b64({alg:'RS256',kid,typ:'JWT'})}.${b64(claims)}`;
  return `${value}.${sign('RSA-SHA256',Buffer.from(value),keys.privateKey).toString('base64url')}`;
}
let appUrl: string, issuer: string, dir: string;
let runtime: ReturnType<typeof createServer>;
const sockets: ReturnType<typeof serve>[] = [];
const callbackCalls: string[] = [];
let subject: string, email: string, verified: boolean, groups: string[];
let preferred: string | undefined, name: string | undefined;
let userInfoGroups: boolean, discoveryDown: boolean;

async function listen(app: {fetch:Parameters<typeof serve>[0]['fetch']}) {
  const listener = serve({fetch:app.fetch,port:0,hostname:'127.0.0.1'});
  sockets.push(listener);
  if (!listener.listening) await new Promise<void>((resolve,reject) => { listener.once('listening',resolve); listener.once('error',reject); });
  return `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(),'frame-oidc-'));
  callbackCalls.length = 0;
  subject = 'subject-one'; email = 'one@example.test'; verified = true; groups = ['family']; userInfoGroups = false; discoveryDown = false;
  preferred = name = undefined;
  const idp = new Hono(), codes = new Map<string,URLSearchParams>();
  idp.get('/.well-known/openid-configuration', c => discoveryDown ? c.json({error:'temporarily_unavailable'},503) : c.json({issuer,authorization_endpoint:`${issuer}/authorize`,
    token_endpoint:`${issuer}/token`, jwks_uri:`${issuer}/jwks`,userinfo_endpoint:`${issuer}/userinfo`,
    id_token_signing_alg_values_supported:['RS256'],response_types_supported:['code'],subject_types_supported:['public'],
    token_endpoint_auth_methods_supported:['client_secret_basic'],code_challenge_methods_supported:['S256']}));
  idp.get('/jwks', c => c.json({keys:[{...keys.publicKey.export({format:'jwk'}),kid,use:'sig',alg:'RS256'}]}));
  idp.get('/authorize', c => {
    const q = new URL(c.req.url).searchParams;
    expect(q.get('client_id')).toBe('test-client');
    expect(q.get('scope')).toBe('openid email groups');
    expect(q.get('response_type')).toBe('code');
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('code_challenge')).toMatch(/^[\w-]{43}$/);
    expect(q.get('nonce')).toBeTruthy();
    const code = randomUUID(), url = new URL(q.get('redirect_uri')!);
    expect(url.href).toBe(appUrl + callback);
    codes.set(code,q);
    url.searchParams.set('code',code); url.searchParams.set('state',q.get('state')!);
    return c.redirect(url.href);
  });
  idp.post('/token', async c => {
    const form = new URLSearchParams(await c.req.text()), code = form.get('code') ?? '';
    const issued = codes.get(code);
    codes.delete(code);
    const header = c.req.header('Authorization')?.match(/^Basic (.+)$/i)?.[1] ?? '';
    const [client, clientSecret] = Buffer.from(header,'base64').toString().split(':').map(s => decodeURIComponent(s.replaceAll('+',' ')));
    if (!issued || client !== 'test-client' || clientSecret !== secret ||
        form.get('grant_type') !== 'authorization_code' || form.get('redirect_uri') !== issued.get('redirect_uri') ||
        createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== issued.get('code_challenge')) {
      return c.json({error:'invalid_grant'},400);
    }
    callbackCalls.push(code);
    const now = Math.floor(Date.now()/1000);
    return c.json({token_type:'Bearer',access_token:'test-access-token',expires_in:60,
      id_token:idToken({iss:issuer,aud:'test-client',sub:subject,iat:now,exp:now+60,nonce:issued.get('nonce'),
        email,email_verified:verified,preferred_username:preferred,name,...(userInfoGroups ? {} : {groups})})});
  });
  idp.get('/userinfo', c => c.req.header('Authorization') === 'Bearer test-access-token'
    ? c.json({sub:subject,groups}) : c.json({error:'invalid_token'},401));
  issuer = await listen(idp);
});
afterEach(async () => {
  for (const socket of sockets.splice(0)) { socket.close(); if ('closeAllConnections' in socket) socket.closeAllConnections(); }
  await runtime?.service.close();
  await rm(dir,{recursive:true,force:true});
});
async function boot(authMode = 'oidc', breakGlass = 'false', extra: NodeJS.ProcessEnv = {}) {
  const cfg = readConfig({NODE_ENV:'test',APP_SECRET:'sample app secret for oidc integration tests', DATA_DIR:dir, AUTH_MODE:authMode,
    AUTH_ALLOW_LOCAL_BREAK_GLASS:breakGlass, OIDC_ISSUER:issuer, OIDC_CLIENT_ID:'test-client', OIDC_CLIENT_SECRET:secret,
    OIDC_SCOPES:'openid email groups',OIDC_BUTTON_TEXT:'Test SSO', OIDC_ALLOWED_EMAILS:'one@example.test, two@example.test',
    OIDC_ALLOWED_GROUPS:'family',OIDC_ADMIN_GROUPS:'frame-admins', ...extra});
  runtime = createServer({config:cfg,workers:false});
  cfg.appUrl = appUrl = await listen(runtime.app);
}
const browserHeaders = {Accept:'text/html,application/xhtml+xml,*/*;q=0.8'};
async function get(path: string,cookie?: string, extra: HeadersInit = {}) {
  const headers = new Headers(extra);
  if (cookie) headers.set('Cookie',cookie);
  return fetch(appUrl + path,{headers,redirect:'manual'});
}
function expectRedirect(response: Response, code: string) {
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe(`/login?error=${code}`);
  expect(cookieFrom(response,'frame_session')).toBeUndefined();
}
async function post(path: string,data: unknown, cookie?: string, method = 'POST') {
  return fetch(appUrl+path,{method,headers:{'Content-Type':'application/json',Origin:appUrl,...(cookie ? {Cookie:cookie} : {})},body:JSON.stringify(data),redirect:'manual'});
}
async function authorize() {
  const init = await get(start);
  expect(init.status).toBe(302);
  const pending = cookieFrom(init,'frame_oidc')!;
  expect(init.headers.get('set-cookie')).toContain(`Path=${callback}`);
  const auth = await fetch(init.headers.get('location')!,{redirect:'manual'});
  expect(auth.status).toBe(302);
  return {url:new URL(auth.headers.get('location')!),pending};
}
async function sso() {
  const {url,pending} = await authorize();
  return get(url.pathname+url.search,pending);
}
async function me(session: Response) {
  expect(session.status).toBe(302);
  expect(session.headers.get('location')).toBe('/');
  const cookie = cookieFrom(session,'frame_session');
  expect(cookie).toBeDefined();
  const r = await get('/api/auth/me',cookie);
  expect(r.status).toBe(200);
  return r.json();
}

it('runs discovery, redirect and a PKCE/nonce-checked callback; bootstraps the first admin', async () => {
  await boot('oidc','false',{OIDC_ADMIN_GROUPS:''});
  expect(await (await get(signup)).json()).toEqual({required:true,authMode:'oidc',localLoginEnabled:false,passwordLogin:'off',localOnboardingEnabled:false,
    oidc:{buttonText:'Test SSO',startUrl:start}});
  expect((await post(signup,pass)).status).toBe(403);
  expect((await post('/api/auth/login',pass)).status).toBe(403);
  expect(await me(await sso())).toMatchObject({username:'one@example.test',role:'admin',authProvider:'oidc'});
  expect(callbackCalls).toHaveLength(1);
  expect(await (await get(signup)).json()).toMatchObject({required:false});
});

it('rejects unallowed groups and unverified email before provisioning; rejects replay and wrong state', async () => {
  await boot();
  groups = ['guests'];
  const {url,pending} = await authorize();
  const denied = await get(url.pathname+url.search,pending,browserHeaders);
  expectRedirect(denied,'oidc_access_denied');
  expect(denied.headers.get('set-cookie')).toContain('Max-Age=0');
  expectRedirect(await get(url.pathname+url.search,pending,browserHeaders),'invalid_oidc_flow');
  groups = ['family']; verified = false;
  const unverified = await authorize();
  expectRedirect(await get(unverified.url.pathname+unverified.url.search,unverified.pending,browserHeaders),'oidc_access_denied');
  const alternate = await authorize();
  alternate.url.searchParams.set('state','bad-state');
  expectRedirect(await get(alternate.url.pathname+alternate.url.search,alternate.pending,browserHeaders),'invalid_oidc_flow');
  expect(callbackCalls).toHaveLength(2);
  expect(await (await get(signup)).json()).toMatchObject({required:true});
});

it('redirects IdP errors to a stable code without forwarding IdP details', async () => {
  await boot();
  const {url,pending} = await authorize();
  url.searchParams.set('error','access_denied');
  url.searchParams.set('error_description','private provider detail');
  const response = await get(url.pathname+url.search,pending,browserHeaders);
  expectRedirect(response,'invalid_oidc_flow');
  expect(response.headers.get('set-cookie')).toContain('Max-Age=0');
  url.searchParams.delete('error');
  url.searchParams.delete('error_description');
  expectRedirect(await get(url.pathname+url.search,pending,browserHeaders),'invalid_oidc_flow');
  expect(callbackCalls).toHaveLength(0);
});

it('redirects discovery failures for browsers but retains the JSON error for API clients', async () => {
  await boot();
  discoveryDown = true;
  expectRedirect(await get(start,undefined,browserHeaders),'oidc_unavailable');
  const json = await get(start,undefined,{Accept:'application/json'});
  expect(json.status).toBe(503);
  expect(await json.json()).toEqual({error:'oidc_unavailable'});
  discoveryDown = false;
  expect(await me(await sso())).toMatchObject({role:'user'});
});

it('redirects rate-limited browser attempts without contacting the IdP', async () => {
  await boot();
  for (let i = 0; i < 8; i++) {
    const response = await get(start,undefined,browserHeaders);
    expect(response.headers.get('location')).toMatch(`${issuer}/authorize`);
  }
  expectRedirect(await get(start,undefined,browserHeaders),'rate_limited');
});

it('supports both modes, does not link to a local username, and maps admin groups from UserInfo', async () => {
  await boot('both');
  const local = await post(signup,{...pass,username:email});
  expect(local.status).toBe(201);
  const localUser = await local.json();
  expect((await post(`/api/users/${localUser.id}`,{email},cookieFrom(local,'frame_session'),'PATCH')).status).toBe(200);
  userInfoGroups = true;
  const normal = await me(await sso());
  expect(normal).toMatchObject({role:'user',authProvider:'oidc'});
  expect(normal.id).not.toBe(localUser.id);
  groups = ['family','frame-admins'];
  expect(await me(await sso())).toMatchObject({id:normal.id,role:'admin'});
  groups = ['family'];
  expect(await me(await sso())).toMatchObject({id:normal.id,role:'user'});
});

it('links one admin-staged verified email without changing ownership; syncs profile and skips username collisions', async () => {
  await boot('both','false',{OIDC_LINK_EXISTING:'email'});
  const admin = cookieFrom(await post(signup,pass),'frame_session');
  const credentials = {username:'local-member',password:pass.password};
  const {id} = await (await post('/api/users',{...credentials,role:'user'},admin)).json();
  expect((await post(`/api/users/${id}`,{email:'ONE@example.test'},admin,'PATCH')).status).toBe(200);
  const local = cookieFrom(await post('/api/auth/login',credentials),'frame_session');
  expect(local).toBeDefined();
  const frame = await post('/api/frames',{name:'Existing frame'},local);
  expect(frame.status).toBe(201);
  const {id:frameId} = await frame.json();
  const db = runtime.service.store;
  db.run(`INSERT INTO immich_credentials(id,owner_id,immich_url,fingerprint,key_enc,immich_user_id,immich_user_name,created_at)
    VALUES('existing-key',?,'https://immich.example.test','fingerprint','fixture','immich-id','Member',0)`,id);
  db.run("UPDATE frames SET credential_id='existing-key' WHERE id=?",frameId);
  preferred = pass.username.toUpperCase(); name = 'Family Member';
  const linked = await sso();
  expect(await me(linked)).toMatchObject({id,username:credentials.username,email,displayName:name,role:'user',authProvider:'oidc'});
  expect((await get('/api/auth/me',local)).status).toBe(401);
  expect((await post('/api/auth/login',credentials)).status).toBe(401);
  const frames = await get('/api/frames',cookieFrom(linked,'frame_session'));
  expect(await frames.json()).toMatchObject([{id:frameId,ownerId:id,credentialId:'existing-key'}]);
  expect(db.get('SELECT owner_id FROM immich_credentials WHERE id=?','existing-key')).toEqual({owner_id:id});
  preferred = 'new-handle'; name = 'New Name'; email = 'two@example.test';
  expect(await me(await sso())).toMatchObject({id,username:preferred,email,displayName:name});
  subject = 'different-subject';
  expect((await me(await sso())).id).not.toBe(id);
});

it('never claims a local account with an unverified email or an ambiguous address', async () => {
  await boot('both','false',{OIDC_LINK_EXISTING:'email',OIDC_ALLOWED_EMAILS:''});
  const admin = cookieFrom(await post(signup,pass),'frame_session');
  const {id} = await (await post('/api/users',{username:'member',password:pass.password},admin)).json();
  expect((await post(`/api/users/${id}`,{email},admin,'PATCH')).status).toBe(200);
  verified = false;
  expect((await me(await sso())).id).not.toBe(id);
  verified = true; subject = 'second-subject';
  // Defensive handling of ambiguous data from an import or a manually edited DB.
  runtime.service.store.run("UPDATE users SET email=? WHERE username='local-admin'",email);
  expect((await me(await sso())).id).not.toBe(id);
  expect(runtime.service.store.get('SELECT oidc_subject FROM users WHERE id=?',id)).toEqual({oidc_subject:null});
});

it('without admin groups, the frame Users screen owns roles and SSO logins never change them', async () => {
  await boot('both','false',{OIDC_ADMIN_GROUPS:''});
  const local = await post(signup,{...pass,username:'recovery'});
  expect(local.status).toBe(201);
  const adminCookie = cookieFrom(local,'frame_session')!;
  groups = ['family','frame-admins']; // an admin-looking group grants nothing when none is configured
  const first = await me(await sso());
  expect(first).toMatchObject({role:'user',authProvider:'oidc'});
  expect((await post(`/api/users/${first.id}`,{role:'admin'},adminCookie,'PATCH')).status).toBe(200);
  groups = ['family'];
  expect(await me(await sso())).toMatchObject({id:first.id,role:'admin'});
  expect((await post(`/api/users/${first.id}`,{role:'user'},adminCookie,'PATCH')).status).toBe(200);
  groups = ['family','frame-admins'];
  expect(await me(await sso())).toMatchObject({id:first.id,role:'user'});
});

const link = '/api/auth/oidc/link', takeover = '/api/auth/oidc/link/takeover';
/** «Kopla til» from a signed-in session: returns the final redirect of the callback. */
async function linkFrom(session: string) {
  const started = await post(link,{},session);
  expect(started.status).toBe(200);
  const pending = cookieFrom(started,'frame_oidc')!;
  const auth = await fetch((await started.json() as {url:string}).url,{redirect:'manual'});
  const url = new URL(auth.headers.get('location')!);
  return get(url.pathname+url.search,`${pending}; ${session}`);
}
const login = (username: string, password: string) => post('/api/auth/login',{username,password});

it('links SSO to a signed-in account: both sign-in methods reach the same account, username and password kept', async () => {
  await boot('both','false',{OIDC_ADMIN_GROUPS:''});
  const local = await post(signup,pass);
  const session = cookieFrom(local,'frame_session')!, account = await local.json();
  preferred = 'erling'; name = 'Erling';
  const linked = await linkFrom(session);
  expect(linked.status).toBe(302);
  expect(linked.headers.get('location')).toBe('/account?link=done');
  expect(await (await get('/api/auth/me',session)).json()).toMatchObject({id:account.id,username:pass.username,password:true,sso:true,authProvider:'local',role:'admin'});
  expect(await me(await sso())).toMatchObject({id:account.id,username:pass.username,displayName:'Erling'});
  expect((await login(pass.username,pass.password)).status).toBe(200);
  // linking again is a no-op; a second identity needs «Kopla frå» first
  expect((await post(link,{},session)).status).toBe(409);
  // unlink keeps the password; then remove-password is refused (it would be the last method)
  expect((await post(link,undefined,session,'DELETE')).status).toBe(204);
  expect((await post('/api/auth/password',{currentPassword:pass.password},session,'DELETE')).status).toBe(409);
  expect((await linkFrom(session)).headers.get('location')).toBe('/account?link=done');
  expect((await post('/api/auth/password',{currentPassword:'wrong password!'},session,'DELETE')).status).toBe(401);
  expect((await post('/api/auth/password',{currentPassword:pass.password},session,'DELETE')).status).toBe(204);
  expect((await login(pass.username,pass.password)).status).toBe(401);
  expect(await (await get('/api/auth/me',session)).json()).toMatchObject({password:false,sso:true,authProvider:'oidc'});
  expect((await post(link,undefined,session,'DELETE')).status).toBe(409); // last sign-in method
});

it('takes over an unused SSO-created account after confirmation, and refuses one in use', async () => {
  await boot('both','false',{OIDC_ADMIN_GROUPS:''});
  const session = cookieFrom(await post(signup,pass),'frame_session')!;
  const account = await (await get('/api/auth/me',session)).json();
  preferred = 'erling-sso';
  const duplicate = await me(await sso());
  expect(duplicate).toMatchObject({role:'user',sso:true});
  const linked = await linkFrom(session);
  expect(linked.headers.get('location')).toBe('/account?link=takeover');
  const pending = `${cookieFrom(linked,'frame_takeover')!}; ${session}`;
  expect(await (await get(takeover,pending)).json()).toEqual({username:'erling-sso'});
  expect((await get(takeover,`${cookieFrom(linked,'frame_takeover')!}`)).status).toBe(401);
  expect((await post(takeover,{},pending)).status).toBe(204);
  expect((await post(takeover,{},pending)).status).toBe(404); // single use
  const users = await (await get('/api/users',session)).json() as {id:string}[];
  expect(users.map(u => u.id)).toEqual([account.id]);
  expect(await me(await sso())).toMatchObject({id:account.id,username:pass.username});

  // an SSO account that is in use (here: an admin) is never taken over
  subject = 'subject-two'; email = 'two@example.test'; preferred = 'two';
  const other = await me(await sso());
  expect((await post(`/api/users/${other.id}`,{role:'admin'},session,'PATCH')).status).toBe(200);
  const second = cookieFrom(await post('/api/users',{username:'second',password:'second password',role:'user'},session),'frame_session');
  expect(second).toBeUndefined();
  const secondSession = cookieFrom(await login('second','second password'),'frame_session')!;
  expect((await linkFrom(secondSession)).headers.get('location')).toBe('/account?link=identity_in_use');
});

it('lets an admin restrict password sign-in only with a working SSO login; env pins it; the CLI recovers', async () => {
  await boot('both','false',{OIDC_ADMIN_GROUPS:''});
  const session = cookieFrom(await post(signup,pass),'frame_session')!;
  await post('/api/users',{username:'family',password:'family password',role:'user'},session);
  const family = cookieFrom(await login('family','family password'),'frame_session')!;
  const auth = (value: string | null, cookie = session) => post('/api/instance/auth',{passwordLogin:value},cookie,'PUT');
  expect((await auth('off')).status).toBe(409); // link_sso_first
  expect((await auth('off',family)).status).toBe(403);
  await linkFrom(session);
  discoveryDown = true;
  expect((await auth('admins')).status).toBe(503);
  discoveryDown = false;
  const admins = await auth('admins');
  expect(admins.status).toBe(200);
  expect(await admins.json()).toMatchObject({passwordLogin:{value:'admins',source:'setting',locked:false},passwordOnly:{admins:0,users:1}});
  expect((await get('/api/auth/me',family)).status).toBe(401); // password-only user signed out at once
  expect((await login('family','family password')).status).toBe(401);
  expect((await login(pass.username,pass.password)).status).toBe(200);
  expect(await (await get(signup)).json()).toMatchObject({passwordLogin:'admins',localLoginEnabled:true});
  expect((await auth('off')).status).toBe(200);
  expect((await login(pass.username,pass.password)).status).toBe(403);
  expect((await get('/api/auth/me',session)).status).toBe(200); // linked account keeps its session
  expect((await post('/api/users',{username:'x-user',password:'another password',role:'admin'},session)).status).toBe(403);

  // recovery from the container, picked up by the running server
  const logs: string[] = [];
  expect(recovery(['auth','password-login','all'],runtime.service.config,m => logs.push(m))).toBe(0);
  expect(logs[0]).toContain('«all»');
  expect((await login('family','family password')).status).toBe(200);
  expect(recovery(['auth','password-login','nope'],runtime.service.config,() => {})).toBe(2);
  expect((await auth(null)).status).toBe(200);
  expect(await (await get('/api/instance',session)).json()).toMatchObject({passwordLogin:{value:'all',source:'default'}});

  await runtime.service.close();
  await boot('both','false',{OIDC_ADMIN_GROUPS:'',AUTH_PASSWORD_LOGIN:'admins'});
  const pinned = cookieFrom(await login(pass.username,pass.password),'frame_session')!;
  expect((await auth('all',pinned)).status).toBe(409); // auth_locked
  expect(await (await get('/api/instance',pinned)).json()).toMatchObject({passwordLogin:{value:'admins',source:'env',locked:true}});
});

it('demotes the sole SSO admin, revokes sessions on a verified deny, and bounds SSO session lifetime', async () => {
  await boot();
  groups = ['family','frame-admins'];
  const admin = await sso();
  expect(await me(admin)).toMatchObject({role:'admin'});
  expect(admin.headers.getSetCookie().find(s => s.startsWith('frame_session='))).toContain('Max-Age=86400');
  groups = ['family'];
  const demoted = await sso();
  expect(await me(demoted)).toMatchObject({role:'user'});
  expect((await get('/api/auth/me',cookieFrom(admin,'frame_session'))).status).toBe(401);
  groups = [];
  expect((await sso()).status).toBe(403);
  expect((await get('/api/auth/me',cookieFrom(demoted,'frame_session'))).status).toBe(401);
});

it('allows creating and using a local administrator only when break-glass is enabled', async () => {
  await boot('oidc','true');
  groups = ['family','frame-admins'];
  expect((await post(signup,pass)).status).toBe(403);
  const session = await sso();
  const cookie = cookieFrom(session,'frame_session')!;
  const createLocal = (role: string) => fetch(appUrl+'/api/users',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({...pass,role})});
  expect((await createLocal('user')).status).toBe(403);
  expect((await createLocal('admin')).status).toBe(201);
  const login = await post('/api/auth/login',pass);
  expect(login.status).toBe(200);
  expect(await login.json()).toMatchObject({role:'admin',authProvider:'local'});
});
