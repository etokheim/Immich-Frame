import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createReadStream, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { Hono } from 'hono';
import { z } from 'zod';
import type { ControlCommand, ControlState, ProgrammePreview } from '@frame/shared';
import { NEW_MS } from './collections.js';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { getMimeType } from 'hono/utils/mime';
import { streamSSE } from 'hono/streaming';
import { BUILT_IN_THEMES, DEFAULT_FRAME_SETTINGS } from '@frame/shared';
import type { AdminAlbum, AdminFrame, AdminUser, Birthday, InstanceInfo, PasswordLogin, KioskConfig, LiveFrameStatus, OnboardingStatus, PhotoActivity, SetImmichResponse, SyncCounts } from '@frame/shared';
import { body, clientIp, secureCookie, type AppEnv } from './http.js';
import { mountOidc, OIDC_START } from './oidc.js';
import { canSignIn, defaultPolicy, passwordAllowed, passwordPolicy, storePolicy } from './auth-policy.js';
import { t } from '@frame/shared/i18n';
import { readConfig } from './config.js';
import type { Config } from './config.js';
import { digest, equal, passwordHash, token, verifyPassword } from './crypto.js';
import { canUseCredential, deleteCredential, mountCredentialRoutes, saveCredential } from './credentials.js';
import { mountHiddenAdmin, mountHiddenDisplay } from './hidden.js';
import { mountMotion } from './motion.js';
import { adminDevice, kioskDevice, listDevices, mountDeviceAdmin, mountDeviceDisplay, recordDeviceStatus, touchDevice } from './devices.js';
import { controlRateLimit, controlYaml, scheduledEvening } from './home-assistant.js';
import { albumIncluded, settingsOf, overridesOf } from './db.js';
import type { Album, Frame, User } from './db.js';
import { ImmichClient, ImmichError } from './immich.js';
import * as overview from './overview.js';
import * as schema from './schema.js';
import {nameOf,  ApiError, FrameService, toActivity } from './service.js';

const SESSION = 'frame_session', SESSION_MS = 30 * 86_400_000;
const publicUser = ({id, username, role, password, oidc_subject, email, display_name}: User): AdminUser => ({id,username,role,
  authProvider:oidc_subject !== null && password === '' ? 'oidc' : 'local', password:password !== '', sso:oidc_subject !== null,
  ...(email ? {email} : {}), ...(display_name ? {displayName:display_name} : {})});
const frameUser = (f: Frame) => ({ id: f.immich_user_id ?? '', name: f.immich_user_name ?? '' });
const notLastAdmin = (db: FrameService['store'], user: User) => {
  if (user.role === 'admin' && !db.get('SELECT 1 FROM users WHERE role=? AND id<>?', 'admin',user.id)) throw new ApiError(409,'last_admin');
};
function fileResponse(c: Context, path: string, mime: string) {
  const st = statSync(path, {throwIfNoEntry: false});
  if (!st?.isFile()) return c.notFound();
  return c.body(Readable.toWeb(createReadStream(path)) as unknown as ReadableStream<Uint8Array>, 200, {'Content-Type': mime, 'Content-Length': String(st.size)});
}

export function createServer(options: {config?: Config; now?: () => number; workers?: boolean; allowedAlbums?: readonly string[]; buildId?: string} = {}) {
  const config = options.config ?? readConfig(), now = options.now ?? Date.now;
  const service = new FrameService(config, now, options.allowedAlbums ?? config.allowedAlbums, options.buildId), db = service.store;
  const app = new Hono<AppEnv>();
  app.onError((e, c) => {
    if (e instanceof ApiError) return c.json({error:e.code}, e.status);
    if (e instanceof ImmichError) return c.json({error:'immich_error', detail:e.message}, e.status === 401 ? 400 : e.status === 403 ? 403 : e.status === 404 ? 404 : 502);
    // Don't serialize request, upstream bodies, URLs, or credential-bearing error objects.
    console.error('Frame server: internal error');
    return c.json({error:'internal_error'}, 500);
  });
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store'); c.header('Referrer-Policy', 'no-referrer'); c.header('X-Content-Type-Options', 'nosniff');
    // Only the kiosk plays live photo clips; every other page keeps media blocked by default-src.
    const media = c.req.path.startsWith('/f/') || c.req.path === '/kiosk/offline.html' ? " media-src 'self';" : '';
    c.header('Content-Security-Policy', `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:;${media} font-src 'self'; connect-src 'self'; frame-src 'self'; form-action 'self'; frame-ancestors ${config.ancestors}; object-src 'none'; base-uri 'self'`);
    const origin = c.req.header('Origin');
    if (!['GET','HEAD','OPTIONS'].includes(c.req.method) &&
        ((origin !== undefined && origin !== config.appUrl) || c.req.header('Sec-Fetch-Site') === 'cross-site')) return c.json({error:'invalid_origin'}, 403);
    await next();
  });
  app.use('/api/*', bodyLimit({maxSize: 64 * 1024, onError: c => c.json({error:'request_too_large'}, 413)}));
  const frameStatus = (id: string): LiveFrameStatus | null => {
    const row = db.get<{report:string; received_at:number}>('SELECT report,received_at FROM frame_status WHERE frame_id=?', id);
    return row ? {...JSON.parse(row.report), receivedAt:new Date(row.received_at).toISOString()} : null;
  };
  const albumCounts = (f: Frame) => {
    const rows = db.albums(f.id);
    return {total:rows.length, included:rows.filter(a => albumIncluded(f.album_mode,a)).length, excluded:rows.filter(a => a.excluded).length, selected:rows.filter(a => a.selected).length};
  };
  const appFrame = (f: Frame): AdminFrame => ({id:f.id, ownerId:f.owner_id, name:f.name, settings:settingsOf(f), immichUrl:f.immich_url ?? config.immichUrl ?? null,
    configured:!!(f.credential_id || f.api_key_enc), frameUser: f.immich_user_id ? frameUser(f) : null, credentialId:f.credential_id, albumMode:f.album_mode,
    albums:albumCounts(f), hiddenCount:db.get<{n:number}>('SELECT count(*) AS n FROM hidden_assets WHERE frame_id=?',f.id)!.n,
    displayToken:f.display_token, controlToken:f.control_token,
    controlYaml:controlYaml(config.appUrl,f.id), displayUrl:`${config.appUrl}/f/${f.display_token}`,
    syncedAt:f.synced_at === null ? null : new Date(f.synced_at).toISOString(), syncError:f.sync_error,
    lastSync:f.sync_finished_at === null ? null : {at:new Date(f.sync_finished_at).toISOString(),
      ...(f.sync_error !== null ? {error:f.sync_error,result:null} : {error:null,result:JSON.parse(f.sync_result!) as SyncCounts})},
    status:frameStatus(f.id), devices:listDevices(db,f.id).map(adminDevice) });
  const sessionCookie = (c: Context) => ({path:'/', httpOnly:true, sameSite:'Lax' as const, secure:secureCookie(c,config)});
  const dropSession = (c: Context) => {
    const value = getCookie(c, SESSION);
    if (value) db.run('DELETE FROM sessions WHERE id=?', digest(value));
  };
  const openSession = (c: Context, u: User) => {
    dropSession(c);
    const value = token();
    db.run('DELETE FROM sessions WHERE expires_at <= ?', now());
    const ttl = u.oidc_subject === null ? SESSION_MS : 86_400_000;
    db.run('INSERT INTO sessions VALUES(?,?,?)', digest(value), u.id, now() + ttl);
    setCookie(c, SESSION, value, {...sessionCookie(c),maxAge:ttl/1000});
  };
  const attempts = new Map<string, {until:number; count:number}>();
  const limit = (c: Context, username: string) => {
    const when = now(), ip = clientIp(c,config), id = `${ip}\0${username.toLowerCase()}`;
    for (const [k,v] of attempts) if (v.until <= when) attempts.delete(k);
    if (!attempts.has(id) && attempts.size >= 4096) throw new ApiError(429, 'rate_limited');
    const windows = ([[id,8], [ip,30], ['',120]] as const).map(([key,max]) => ({key,max,hit:attempts.get(key) ?? {until:when + 60_000, count:0}}));
    if (windows.some(({hit,max}) => hit.count >= max)) throw new ApiError(429,'rate_limited');
    for (const {key,hit} of windows) { hit.count++; attempts.set(key,hit); }
    return id;
  };
  const authenticate = async (c: Context<{Variables:{user:User; frame:Frame}}>, next: () => Promise<void>) => {
    const value = getCookie(c, SESSION);
    const user = value && db.get<User>('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.expires_at>?', digest(value), now());
    if (!user || !canSignIn(user, policy(), !!config.oidc)) throw new ApiError(401, 'login_required');
    c.set('user', user); await next();
  };
  const requireAdmin = async (c: Context<{Variables:{user:User; frame:Frame}}>, next: () => Promise<void>) => {
    if (c.get('user').role !== 'admin') throw new ApiError(403, 'admin_required');
    await next();
  };
  app.get('/api/health', c => c.json({ok:true, buildId:service.buildId}));
  const policy = () => passwordPolicy(config, db).value;
  const sessionUser = (c: Context) => {
    const value = getCookie(c, SESSION);
    const user = value ? db.get<User>('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.expires_at>?', digest(value), now()) : undefined;
    return user && canSignIn(user, policy(), !!config.oidc) ? user : undefined;
  };
  app.get('/api/auth/onboarding', c => c.json({required:!db.get('SELECT 1 FROM users LIMIT 1'), authMode:config.authMode,
    localLoginEnabled:policy() !== 'off', passwordLogin:policy(), localOnboardingEnabled:config.authMode !== 'oidc',
    oidc:config.oidc ? {buttonText:config.oidc.buttonText,startUrl:OIDC_START} : null} satisfies OnboardingStatus));
  app.post('/api/auth/onboarding', async c => {
    if (config.authMode === 'oidc') throw new ApiError(403,'local_login_disabled');
    if (db.get('SELECT 1 FROM users LIMIT 1')) throw new ApiError(409, 'onboarding_complete');
    const input = await body(c, schema.credentials); limit(c,input.username);
    const u: User = {id:randomUUID(), username:input.username, password:await passwordHash(input.password), role:'admin',oidc_issuer:null,oidc_subject:null,email:null,display_name:null};
    db.transaction(() => {
      if (db.get('SELECT 1 FROM users LIMIT 1')) throw new ApiError(409, 'onboarding_complete');
      db.run('INSERT INTO users(id,username,password,role) VALUES(?,?,?,?)', u.id, u.username, u.password, u.role); openSession(c, u);
    });
    return c.json(publicUser(u), 201);
  });
  app.post('/api/auth/login', async c => {
    if (policy() === 'off') throw new ApiError(403,'local_login_disabled');
    const input = await body(c, schema.credentials), attempt = limit(c,input.username);
    const u = db.get<User>("SELECT * FROM users WHERE username=? AND password<>''", input.username);
    if (!await verifyPassword(input.password,u?.password) || !u) throw new ApiError(401, 'invalid_credentials');
    const current = db.get<User>('SELECT * FROM users WHERE id=? AND password=?',u.id,u.password);
    if (!current || !passwordAllowed(current, policy())) throw new ApiError(401,'invalid_credentials');
    attempts.delete(attempt); openSession(c,current); return c.json(publicUser(current));
  });
  app.post('/api/auth/logout', c => {
    dropSession(c);
    deleteCookie(c, SESSION, sessionCookie(c));
    return c.body(null, 204);
  });
  app.get('/api/auth/me', authenticate, c => c.json(publicUser(c.get('user'))));
  app.put('/api/auth/password', authenticate, async c => {
    const u = c.get('user');
    if (u.password === '') throw new ApiError(403,'oidc_account');
    const input = await body(c,schema.changePassword), attempt = limit(c,u.username);
    if (!await verifyPassword(input.currentPassword,u.password)) throw new ApiError(401,'invalid_credentials');
    const hash = await passwordHash(input.newPassword);
    db.transaction(() => {
      if (!db.run('UPDATE users SET password=? WHERE id=? AND password=?',hash,u.id,u.password).changes) throw new ApiError(409,'user_changed');
      db.run('DELETE FROM sessions WHERE user_id=?',u.id);
      openSession(c,u);
    });
    attempts.delete(attempt);
    return c.body(null,204);
  });
  // Remove the password from an account that also signs in with SSO (current password required).
  app.delete('/api/auth/password', authenticate, async c => {
    const u = c.get('user');
    if (u.password === '') throw new ApiError(409,'no_password');
    if (u.oidc_subject === null || !config.oidc) throw new ApiError(409,'last_login_method');
    const input = await body(c,schema.removePassword), attempt = limit(c,u.username);
    if (!await verifyPassword(input.currentPassword,u.password)) throw new ApiError(401,'invalid_credentials');
    db.transaction(() => {
      if (!db.run("UPDATE users SET password='' WHERE id=? AND password=? AND oidc_subject IS NOT NULL",u.id,u.password).changes) throw new ApiError(409,'user_changed');
    });
    attempts.delete(attempt);
    return c.body(null,204);
  });
  const oidcProbe = mountOidc(app,config,db,now,openSession,limit,sessionUser,policy);
  app.use('/api/users', authenticate, requireAdmin);
  app.use('/api/users/*', authenticate, requireAdmin);
  app.get('/api/users', c => c.json(db.all<User>('SELECT * FROM users ORDER BY username').map(publicUser)));
  app.post('/api/users', async c => {
    const input = await body(c, schema.createUser);
    if (!passwordAllowed({password:'x', role:input.role}, policy())) throw new ApiError(403,'local_login_disabled');
    const u: User = {...input, id:randomUUID(), password:await passwordHash(input.password),oidc_issuer:null,oidc_subject:null,email:null,display_name:null};
    db.transaction(() => {
      if (!db.get('SELECT 1 FROM users WHERE id=? AND role=?',c.get('user').id,'admin')) throw new ApiError(403,'admin_required');
      if (!db.run('INSERT OR IGNORE INTO users(id,username,password,role) VALUES(?,?,?,?)', u.id, u.username, u.password, u.role).changes) throw new ApiError(409, 'username_exists');
    });
    return c.json(publicUser(u), 201);
  });
  app.patch('/api/users/:id', async c => {
    const {role, email} = await body(c,schema.updateUser), id = c.req.param('id');
    const updated = db.transaction(() => {
      if (!db.get('SELECT 1 FROM users WHERE id=? AND role=?',c.get('user').id,'admin')) throw new ApiError(403,'admin_required');
      const user = db.get<User>('SELECT * FROM users WHERE id=?',id);
      if (!user) throw new ApiError(404,'unknown_user');
      if (role === 'user') notLastAdmin(db,user);
      if (email !== undefined && user.oidc_subject !== null) throw new ApiError(403,'oidc_account');
      if (email && db.get('SELECT 1 FROM users WHERE email=? AND id<>? AND oidc_subject IS NULL',email,id))
        throw new ApiError(409,'email_exists');
      const updated = {...user, role:role ?? user.role, email:email === undefined ? user.email : email};
      db.run('UPDATE users SET role=?,email=? WHERE id=?',updated.role,updated.email,id);
      return updated;
    });
    return c.json(publicUser(updated));
  });
  app.delete('/api/users/:id', c => {
    const id = c.req.param('id');
    const frames = db.transaction(() => {
      const user = db.get<User>('SELECT * FROM users WHERE id=?',id);
      if (!user) throw new ApiError(404,'unknown_user');
      notLastAdmin(db,user);
      if (c.get('user').id === id) throw new ApiError(409, 'cannot_delete_self');
      const frames = db.all<{id:string}>('SELECT id FROM frames WHERE owner_id=?', id);
      db.run('DELETE FROM users WHERE id=?',id);
      return frames;
    });
    frames.forEach(f => service.forget(f.id)); return c.body(null, 204);
  });
  const instanceInfo = (): InstanceInfo => {
    const p = passwordPolicy(config, db);
    const count = (role: string) => db.get<{n:number}>("SELECT count(*) AS n FROM users WHERE role=? AND oidc_subject IS NULL",role)!.n;
    return {appUrl:config.appUrl, authMode:config.authMode, localLoginEnabled:p.value !== 'off',
      breakGlass:p.value === 'admins', oidc:config.oidc ? {issuer:config.oidc.issuer.href, buttonText:config.oidc.buttonText, adminGroups:config.oidc.adminGroups.length > 0} : null,
      passwordLogin:p, passwordOnly:{admins:count('admin'), users:count('user')},
      frameAncestors:config.ancestors, immichUrl:config.immichUrl ?? null, albumFilter:!!options.allowedAlbums?.length || !!config.allowedAlbums?.length, buildId:service.buildId};
  };
  app.get('/api/instance',authenticate,requireAdmin,c => c.json(instanceInfo()));
  /**
   * Password sign-in policy. Restricting it needs a working SSO login for the acting admin, so the
   * admin cannot lock themselves out; `null` returns to the AUTH_MODE default. Sessions of accounts
   * that lose their last sign-in method end at once. Recovery: AUTH_PASSWORD_LOGIN=all, or
   * `node apps/server/dist/server.mjs auth password-login all` in the container.
   */
  app.put('/api/instance/auth',authenticate,requireAdmin,async c => {
    const {passwordLogin} = await body(c,schema.updateAuth), me = c.get('user');
    if (!config.oidc || !oidcProbe) throw new ApiError(409,'sso_not_configured');
    if (passwordPolicy(config,db).locked) throw new ApiError(409,'auth_locked');
    const next: PasswordLogin = passwordLogin ?? defaultPolicy(config);
    if (next !== 'all') {
      if (me.oidc_subject === null) throw new ApiError(409,'link_sso_first');
      if (!await oidcProbe()) throw new ApiError(503,'oidc_unavailable');
    }
    db.transaction(() => {
      storePolicy(db,passwordLogin);
      for (const u of db.all<User>('SELECT * FROM users')) if (!canSignIn(u,next,true)) db.run('DELETE FROM sessions WHERE user_id=?',u.id);
    });
    console.info('Frame server: password sign-in policy changed', {by:me.id, value:next});
    return c.json(instanceInfo());
  });
  app.get('/api/themes',authenticate,c => c.json(BUILT_IN_THEMES));
  app.use('/api/frames', authenticate);
  app.use('/api/frames/*', authenticate);
  app.get('/api/frames', c => {
    const u = c.get('user');
    const frames = u.role === 'admin' ? db.all<Frame>('SELECT * FROM frames ORDER BY name,id') : db.all<Frame>('SELECT * FROM frames WHERE owner_id=? ORDER BY name,id',u.id);
    return c.json(frames.map(appFrame));
  });
  app.use('/api/immich-keys', authenticate);
  app.use('/api/immich-keys/*', authenticate);
  mountCredentialRoutes(app,db);
  /**
   * Validate a saved key for a frame (or a new frame): the caller may use it, non-admins keep the
   * frame's Immich destination, and the key still works with every permission.
   */
  const checkSavedKey = async (c: Context<AppEnv>, credentialId: string, currentUrl: string | undefined) => {
    const user = c.get('user'), saved = canUseCredential(db,user,credentialId);
    if (!saved) throw new ApiError(404,'unknown_key');
    if (user.role !== 'admin' && saved.immich_url !== currentUrl) throw new ApiError(403,'admin_required_for_immich_url');
    const {missingPermissions,me} = await service.clientFor(saved.id).validateKey();
    return {saved, missingPermissions, me};
  };
  app.post('/api/frames', async c => {
    const {name,credentialId} = await body(c, schema.createFrame), id = randomUUID();
    const saved = credentialId ? await checkSavedKey(c,credentialId,config.immichUrl) : null;
    if (saved && !saved.me) return c.json({error:'immich_missing_permissions',missingPermissions:saved.missingPermissions},403);
    db.transaction(() => {
      db.run('INSERT INTO frames(id,owner_id,name,display_token,control_token,settings) VALUES(?,?,?,?,?,?)', id,c.get('user').id,name,token(),token(),JSON.stringify(DEFAULT_FRAME_SETTINGS));
      if (saved?.me) {
        if (!db.get('SELECT 1 FROM immich_credentials WHERE id=?',saved.saved.id)) throw new ApiError(404,'unknown_key');
        db.run('UPDATE frames SET immich_url=?,credential_id=?,immich_user_id=?,immich_user_name=? WHERE id=?',saved.saved.immich_url,saved.saved.id,saved.me.id,saved.me.name,id);
      }
    });
    if (saved) service.syncSoon(id,0);
    return c.json(appFrame(db.frame(id)!), 201);
  });
  app.use('/api/frames/:frameId/*', async (c,next) => {
    const f = db.frame(c.req.param('frameId') ?? ''), u = c.get('user');
    if (!f || (u.role !== 'admin' && u.id !== f.owner_id)) throw new ApiError(404, 'unknown_frame');
    c.set('frame',f); await next();
  });
  app.get('/api/frames/:frameId', c => c.json(appFrame(c.get('frame'))));
  app.patch('/api/frames/:frameId', async c => {
    const input = await body(c, schema.framePatch), f = c.get('frame');
    const modeChanged = input.albumMode !== undefined && input.albumMode !== f.album_mode;
    db.transaction(() => {
      db.run('UPDATE frames SET name=COALESCE(?,name), settings=COALESCE(?,settings), album_mode=COALESCE(?,album_mode), generation=generation+1 WHERE id=?',
        input.name ?? null, input.settings ? JSON.stringify(input.settings) : null, input.albumMode ?? null, f.id);
      // Switching to explicit selection with nothing chosen keeps what the frame shows today.
      if (modeChanged && input.albumMode === 'selected' && !db.get('SELECT 1 FROM frame_albums WHERE frame_id=? AND visible=1 AND selected=1',f.id)) {
        db.run('UPDATE frame_albums SET selected=1 WHERE frame_id=? AND visible=1 AND excluded=0',f.id);
      }
    });
    if (input.settings) service.publish(f.id,{type:'settings', settings:settingsOf(db.frame(f.id)!)});
    if (modeChanged) service.syncSoon(f.id);
    return c.json(appFrame(db.frame(f.id)!));
  });
  app.delete('/api/frames/:frameId', c => {
    // ?removeKey=1 also deletes the frame's saved Immich key when no other frame uses it.
    const f = c.get('frame'), removeKey = c.req.query('removeKey') === '1';
    db.transaction(() => {
      db.run('DELETE FROM frames WHERE id=?',f.id);
      if (removeKey && f.credential_id && !db.get('SELECT 1 FROM frames WHERE credential_id=?',f.credential_id)) deleteCredential(db,f.credential_id);
    });
    service.forget(f.id); return c.body(null,204);
  });
  app.put('/api/frames/:frameId/immich', async c => {
    const input = await body(c,z.union([schema.savedKey,schema.immichSettings])), f = c.get('frame'), current = f.immich_url ?? config.immichUrl;
    let url: string | undefined, apiKey: string | null = null, savedId: string | null = null;
    let result: Awaited<ReturnType<ImmichClient['validateKey']>>;
    if ('credentialId' in input) {
      const saved = await checkSavedKey(c,input.credentialId,current);
      url = saved.saved.immich_url; savedId = saved.saved.id; result = saved;
    } else {
      url = input.url ?? current; apiKey = input.apiKey;
      if (!url) throw new ApiError(400,'immich_url_required');
      // Only an instance administrator may configure a new network destination.
      if (c.get('user').role !== 'admin' && url !== current) throw new ApiError(403,'admin_required_for_immich_url');
      result = await new ImmichClient(url,apiKey,8).validateKey();
    }
    const {me,missingPermissions} = result;
    if (!me) return c.json({error:'immich_missing_permissions',missingPermissions},403);
    const changed = f.immich_url !== url || f.immich_user_id !== me.id;
    db.transaction(() => {
      if (db.frame(f.id)?.generation !== f.generation) throw new ApiError(409,'frame_changed');
      const actor = db.get<User>('SELECT * FROM users WHERE id=?',c.get('user').id);
      if (!actor || (actor.role !== 'admin' && actor.id !== f.owner_id)) throw new ApiError(404,'unknown_frame');
      if (actor.role !== 'admin' && url !== current) throw new ApiError(403,'admin_required_for_immich_url');
      if (savedId && !db.get('SELECT 1 FROM immich_credentials WHERE id=?',savedId)) throw new ApiError(404,'unknown_key');
      const credentialId = savedId ?? saveCredential(db,config.secret,{url:url!,key:apiKey!,me,ownerId:actor.id,now:now()});
      if (changed) {
        db.run('DELETE FROM frame_albums WHERE frame_id=?', f.id);
        db.run('DELETE FROM people WHERE frame_id=?', f.id);
        db.run('DELETE FROM assets WHERE frame_id=?', f.id);
        db.run('DELETE FROM hidden_assets WHERE frame_id=?', f.id);
        db.run('UPDATE frames SET synced_at=NULL, sync_finished_at=NULL, sync_result=NULL, sync_error=NULL WHERE id=?', f.id);
      }
      db.run('UPDATE frames SET immich_url=?,credential_id=?,api_key_enc=NULL,immich_user_id=?,immich_user_name=?,generation=generation+1 WHERE id=?',url!,credentialId,me.id,me.name,f.id);
      // A replaced key stays saved (listed as unused) until someone removes it.
    });
    if (changed) service.forget(f.id);
    return c.json({...appFrame(db.frame(f.id)!), validation:{missingPermissions}} satisfies SetImmichResponse);
  });

  const appAlbum = (f: Frame, a: Awaited<ReturnType<ImmichClient['album']>>, row: Pick<Album,'excluded'|'selected'|'theme'|'discovered_at'> | undefined): AdminAlbum => {
    const owner = a.albumUsers.find(u => u.role === 'owner')?.user;
    // Not yet synced: 'all' mode will pick it up at the next sync, 'selected' mode waits for a choice.
    const state = row ?? {excluded:0, selected:0, theme:null, discovered_at:f.synced_at === null ? 0 : now()};
    return {id:a.id,name:a.albumName,assetCount:a.assetCount,activityEnabled:a.isActivityEnabled,
      sharedBy:owner && owner.id !== f.immich_user_id ? {id:owner.id,name:nameOf(owner.name)} : null,
      excluded:!!state.excluded, selected:!!state.selected, included:albumIncluded(f.album_mode,{...state,visible:1}),
      isNew:!!state.discovered_at && state.discovered_at > now() - 7 * 86_400_000, themeId:state.theme};
  };
  app.get('/api/frames/:frameId/albums', async c => {
    const f = c.get('frame');
    const albums = await service.listAlbums(service.client(f));
    if (db.frame(f.id)?.generation !== f.generation) throw new ApiError(409,'frame_changed');
    const old = new Map(db.albums(f.id, true).map(a => [a.id,a]));
    return c.json(albums.map(a => appAlbum(f,a,old.get(a.id))));
  });
  app.patch('/api/frames/:frameId/albums/:albumId', async c => {
    const f = c.get('frame'), id = c.req.param('albumId'), input = await body(c,schema.albumPatch);
    const album = (await service.listAlbums(service.client(f))).find(a => a.id === id);
    if (!album) throw new ApiError(404,'unknown_album');
    const old = db.albums(f.id, true).find(a => a.id === id);
    const excluded = input.excluded ?? !!old?.excluded, selected = input.selected ?? !!old?.selected;
    const themeId = input.themeId === undefined ? old?.theme ?? null : input.themeId;
    const row = db.transaction(() => {
      if (db.frame(f.id)?.generation !== f.generation) throw new ApiError(409,'frame_changed');
      db.run(`INSERT INTO frame_albums(frame_id,id,name,activity_enabled,excluded,selected,theme,discovered_at) VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(frame_id,id) DO UPDATE SET name=excluded.name,activity_enabled=excluded.activity_enabled,excluded=excluded.excluded,
        selected=excluded.selected,theme=excluded.theme,visible=1`, f.id,id,album.albumName,Number(album.isActivityEnabled),Number(excluded),Number(selected),themeId,
        f.synced_at === null ? 0 : now());
      db.run('UPDATE frames SET generation=generation+1 WHERE id=?',f.id);
      return db.albums(f.id).find(a => a.id === id)!;
    });
    if (old?.theme !== themeId) service.publish(f.id,{type:'control',command:{cmd:'reload'}});
    const wasIncluded = !!old && albumIncluded(f.album_mode,old), nowIncluded = albumIncluded(f.album_mode,row);
    if (wasIncluded !== nowIncluded) service.syncSoon(f.id);
    return c.json(appAlbum(f,album,row));
  });

  mountHiddenAdmin(app,service);
  mountDeviceAdmin(app,service,now);
  app.get('/api/frames/:frameId/birthdays', c => c.json(db.all<Birthday>(
    'SELECT id,name,date FROM birthdays WHERE frame_id=? ORDER BY substr(date,6),name,id',c.get('frame').id)));
  app.post('/api/frames/:frameId/birthdays', async c => {
    const item: Birthday = {id:randomUUID(),...await body(c,schema.birthday)};
    db.run('INSERT INTO birthdays(frame_id,id,name,date) VALUES(?,?,?,?)',c.get('frame').id,item.id,item.name,item.date);
    return c.json(item,201);
  });
  app.patch('/api/frames/:frameId/birthdays/:id', async c => {
    const input = await body(c,schema.birthdayPatch);
    const item = db.get<Birthday>('UPDATE birthdays SET name=COALESCE(?,name),date=COALESCE(?,date) WHERE frame_id=? AND id=? RETURNING id,name,date',
      input.name ?? null,input.date ?? null,c.get('frame').id,c.req.param('id'));
    if (!item) throw new ApiError(404,'unknown_birthday');
    return c.json(item);
  });
  app.delete('/api/frames/:frameId/birthdays/:id', c => {
    if (!db.run('DELETE FROM birthdays WHERE frame_id=? AND id=?',c.get('frame').id,c.req.param('id')).changes) throw new ApiError(404,'unknown_birthday');
    return c.body(null,204);
  });
  app.get('/api/frames/:frameId/programme-preview', c => {
    const count = c.req.query('count') ?? '10', at = c.req.query('at');
    if (!/^\d{1,3}$/.test(count) || Number(count) < 1 || Number(count) > 100) throw new ApiError(400,'invalid_count');
    let when = now();
    if (at !== undefined) {
      if (!z.iso.datetime({offset:true}).safeParse(at).success || !Number.isFinite(Date.parse(at))) throw new ApiError(400,'invalid_at');
      when = Date.parse(at);
    }
    const page = service.previewProgramme(c.get('frame'), Number(count), when);
    return c.json(page.chapters.map(({info,photos}) => ({kind:info.kind,title:info.title,photoCount:photos.length})) satisfies ProgrammePreview);
  });
  app.get('/api/frames/:frameId/status', c => c.json(frameStatus(c.get('frame').id)));
  app.get('/api/frames/:frameId/sync', c => c.json(appFrame(c.get('frame')).lastSync));
  app.post('/api/frames/:frameId/sync', async c => c.json(await service.sync(c.get('frame').id)));
  app.post('/api/frames/:frameId/rotate-display-token', c => {
    const {id} = c.get('frame');
    db.transaction(() => {
      db.run('UPDATE frames SET display_token=?,generation=generation+1 WHERE id=?',token(),id);
      db.run('DELETE FROM frame_status WHERE frame_id=?',id);
    });
    service.disconnect(id);
    return c.json(appFrame(db.frame(id)!));
  });
  app.post('/api/frames/:frameId/rotate-control-token', c => {
    const {id} = c.get('frame'); db.run('UPDATE frames SET control_token=? WHERE id=?',token(),id);
    return c.json(appFrame(db.frame(id)!));
  });
  /** Persist a command's sticky part and fan it out. Pause is per display and never reaches the server (decision 0012). */
  function applyCommand(f: Frame, command: ControlCommand) {
    const overrides = overridesOf(f);
    switch (command.cmd) {
      case 'evening': overrides.evening = command.value; break;
      case 'theme': overrides.theme = command.value; break;
      case 'dim': overrides.dim = command.value; break;
    }
    if (['evening','theme','dim'].includes(command.cmd)) {
      db.run('UPDATE frames SET control_overrides=? WHERE id=?',JSON.stringify(overrides),f.id);
    }
    service.publish(f.id,{type:'control',command});
  }
  const controlIpLimit = controlRateLimit(now, 120);
  const commandLimit = controlRateLimit(now, 30);
  function checkControlLimit(c: Context, retryAfter: number) {
    if (!retryAfter) return;
    c.header('Retry-After', String(retryAfter));
    throw new ApiError(429,'rate_limited');
  }
  function controlFrame(c: Context, id: string) {
    checkControlLimit(c,controlIpLimit(clientIp(c,config)));
    const f = db.frame(id), value = c.req.header('Authorization')?.match(/^Bearer ([^\s]+)$/i)?.[1];
    if (!f || !value || !equal(value,f.control_token)) throw new ApiError(401,'invalid_control_token');
    return f;
  }
  app.post('/api/control/:frameId', async c => {
    const f = controlFrame(c,c.req.param('frameId'));
    checkControlLimit(c,commandLimit(f.id));
    const command = await body(c,schema.command);
    // The body read awaits I/O. Recheck rotation/deletion and use the latest overrides.
    const current = db.frame(f.id);
    if (!current || current.control_token !== f.control_token) throw new ApiError(401,'invalid_control_token');
    applyCommand(current,command);
    return c.body(null,204);
  });
  app.get('/api/control/:frameId/state', c => {
    const f = controlFrame(c,c.req.param('frameId'));
    const when = now(), status = frameStatus(f.id), overrides = overridesOf(f), settings = settingsOf(f);
    const evening = status?.evening ?? overrides.evening ?? scheduledEvening(settings,when);
    const state: ControlState = {
      online: !!status && when - Date.parse(status.receivedAt) < 180_000,
      last_seen: status?.receivedAt ?? null,
      theme: status?.themeId ?? null,
      evening,
      dim: overrides.dim ?? (evening ? settings.evening.dim : 1),
      chapter_kind: status?.chapter?.kind ?? null,
      chapter_title: status?.chapter?.title ?? null,
      visible_photos: status?.visibleAssetIds.length ?? 0,
      fps: status?.fps ?? null,
      viewport: status?.viewport ?? null,
      last_sync: f.sync_finished_at === null ? null : new Date(f.sync_finished_at).toISOString(),
      last_sync_error: f.sync_error,
      ...db.photoCounts(f.id,when - NEW_MS,when),
    };
    return c.json(state);
  });
  app.use('/api/f/:token/*', async (c,next) => {
    const f = db.get<Frame>('SELECT * FROM frames WHERE display_token=?',c.req.param('token') ?? '');
    if (!f) throw new ApiError(404,'unknown_frame');
    if (c.req.method === 'GET') {
      const catalogue = c.req.path.endsWith('/config') || c.req.path.endsWith('/programme');
      const hidden = catalogue ? db.all<{asset_id:string}>('SELECT asset_id FROM hidden_assets WHERE frame_id=? ORDER BY asset_id',f.id) : [];
      c.header('X-Frame-Cache-Epoch', `${service.buildId}:${f.generation}:${digest(JSON.stringify(hidden)).slice(0,16)}`);
    }
    c.set('frame',f); await next();
  });
  mountHiddenDisplay(app,service,config);
  app.get('/api/f/:token/config', c => {
    const f = c.get('frame'), deviceId = c.req.query('device');
    // `?device=` registers this browser as one of the frame's devices (decision 0019); the admin preview never does
    if (deviceId !== undefined && !schema.deviceId.safeParse(deviceId).success) throw new ApiError(400,'invalid_device');
    const device = deviceId && c.req.header('X-Frame-Preview') !== '1' ? kioskDevice(touchDevice(db,f.id,deviceId,now())) : undefined;
    const result: KioskConfig = {frameId:f.id,name:f.name,locale:'nn',settings:settingsOf(f),overrides:overridesOf(f),frameUser:frameUser(f),buildId:service.buildId,
      albumThemes:Object.fromEntries(db.includedAlbums(f.id).filter(a => a.theme !== null).map(a => [a.id,a.theme!])),
      haOrigins:config.ancestors.split(' ').filter(a => /^https?:\/\//.test(a)),now:new Date(now()).toISOString(),
      ...(device ? {device} : {})};
    return c.json(result);
  });
  app.get('/api/f/:token/programme', c => {
    const count = c.req.query('count') ?? '5';
    if (!/^\d{1,4}$/.test(count) || Number(count) < 1) throw new ApiError(400,'invalid_count');
    const after = c.req.query('after');
    if (after && after.length > 120) throw new ApiError(400,'invalid_cursor');
    return c.json(service.programme(c.get('frame'),Math.min(10,Number(count)),after));
  });
  app.get('/api/f/:token/photo/:assetId', async c => {
    const f = c.get('frame'), id = c.req.param('assetId'), row = db.photo(f.id,id), size = c.req.query('size');
    if (size !== undefined && size !== 'thumb') throw new ApiError(400,'invalid_size');
    if (!row) throw new ApiError(404,'unknown_asset');
    const {thumbhash,updatedAt} = JSON.parse(row.data) as {thumbhash: string | null; updatedAt: string};
    const etag = `"${size ? 't' : ''}${thumbhash && /^[a-zA-Z0-9+/=_-]+$/.test(thumbhash) ? thumbhash : digest(row.data)}"`;
    const tags = c.req.header('If-None-Match')?.split(',').map(x => x.trim().replace(/^W\//,''));
    if (tags?.some(x => x === '*' || x === etag)) return c.body(null,304,{'ETag':etag,'Cache-Control':'private, max-age=86400'});
    const preview = await service.cache.open(`${f.id}:${f.immich_url}:${f.immich_user_id}:${id}:${updatedAt}:${etag}`,() => service.client(f).preview(id,size ? 'thumbnail' : 'preview'));
    const current = db.frame(f.id);
    if (current?.display_token !== f.display_token || current.immich_url !== f.immich_url || current.immich_user_id !== f.immich_user_id || !db.photo(f.id,id)) {
      if (preview.body instanceof ReadableStream) void preview.body.cancel().catch(() => undefined);
      throw new ApiError(404,'unknown_asset');
    }
    return c.body(preview.body,200,{'Content-Type':preview.mime,'Cache-Control':'private, max-age=86400','ETag':etag});
  });
  mountMotion(app,service);
  app.get('/api/f/:token/activity', async c => {
    const f = c.get('frame'), id = c.req.query('assetId');
    if (!id) throw new ApiError(400,'asset_id_required');
    const x = db.photo(f.id,id); if (!x) throw new ApiError(404,'unknown_asset');
    const items = x.activity_enabled ? (await service.client(f).activities(x.album_id,id)).map(a => toActivity(f,x.album_id,a)) : [];
    if (!db.photo(f.id,id) || db.frame(f.id)?.display_token !== f.display_token) throw new ApiError(404,'unknown_asset');
    const result: PhotoActivity = {assetId:id,albumId:x.album_id,activityEnabled:!!x.activity_enabled,items};
    return c.json(result);
  });
  app.post('/api/f/:token/activity', async c => {
    const f = c.get('frame'), input = await body(c,schema.activityCreate), x = db.photo(f.id,input.assetId);
    if (db.frame(f.id)?.display_token !== f.display_token || !x) throw new ApiError(404,'unknown_asset');
    if (!x.activity_enabled) throw new ApiError(403,'activity_disabled');
    const activity = await service.client(f).createActivity({type:input.type,assetId:input.assetId,albumId:x.album_id,...(input.type === 'comment' ? {comment:input.comment} : {})});
    if (db.frame(f.id)?.generation === f.generation) service.recordLike(f.id,x.album_id,activity);
    return c.json(toActivity(f,x.album_id,activity),201);
  });
  app.delete('/api/f/:token/activity/:activityId', async c => {
    const f = c.get('frame'), id = c.req.param('activityId'), client = service.client(f);
    for (const a of db.includedAlbums(f.id)) {
      if (!a.activity_enabled) continue;
      const target = (await client.activities(a.id)).find(item => item.id === id);
      if (!target) continue;
      const current = db.frame(f.id);
      if (current?.display_token !== f.display_token || current.generation !== f.generation) throw new ApiError(404,'unknown_activity');
      if (!target.assetId || !db.photo(f.id,target.assetId)) throw new ApiError(404,'unknown_activity');
      if (target.user.id !== f.immich_user_id) throw new ApiError(403,'activity_not_owned');
      await client.deleteActivity(id);
      db.run('DELETE FROM likes WHERE frame_id=? AND id=?',f.id,id);
      return c.body(null,204);
    }
    throw new ApiError(404,'unknown_activity');
  });
  // Overview and notifications: read-only views of the frame's own eligible assets, rate limited per frame.
  const overviewLimit = controlRateLimit(now, 240);
  const limited = async (c: Context<AppEnv>, next: () => Promise<void>) => { checkControlLimit(c,overviewLimit(c.get('frame').id)); await next(); };
  const intQuery = (c: Context, name: string, def: number, min: number, max: number) => {
    const raw = c.req.query(name);
    if (raw === undefined) return def;
    if (!/^\d{1,4}$/.test(raw) || Number(raw) < min || Number(raw) > max) throw new ApiError(400,`invalid_${name}`);
    return Number(raw);
  };
  app.get('/api/f/:token/overview/recent', limited, c => c.json(service.recent(c.get('frame'),intQuery(c,'limit',24,1,60))));
  app.get('/api/f/:token/timeline', limited, c => {
    const cursor = c.req.query('cursor'), year = c.req.query('year');
    if (cursor !== undefined && (cursor.length > 400 || !/^[A-Za-z0-9_-]+$/.test(cursor))) throw new ApiError(400,'invalid_cursor');
    if (year !== undefined && !/^\d{4}$/.test(year)) throw new ApiError(400,'invalid_year');
    return c.json(service.timeline(c.get('frame'),intQuery(c,'limit',60,1,120),cursor,year === undefined ? undefined : Number(year)));
  });
  const cursorQuery = (c: Context) => {
    const cursor = c.req.query('cursor');
    if (cursor !== undefined && (cursor.length > 400 || !/^[A-Za-z0-9_-]+$/.test(cursor))) throw new ApiError(400,'invalid_cursor');
    return cursor;
  };
  // Overview v2 (decision 0020): albums, likes and history, all from the local library cache.
  app.get('/api/f/:token/overview/albums', limited, c => c.json(overview.albums(service,c.get('frame'))));
  app.get('/api/f/:token/overview/albums/:albumId', limited, c =>
    c.json(overview.albumPage(service,c.get('frame'),c.req.param('albumId') ?? '',intQuery(c,'limit',60,1,120),cursorQuery(c))));
  app.get('/api/f/:token/overview/liked', limited, c => {
    const who = c.req.query('who') ?? 'all', sort = c.req.query('sort') ?? 'newest';
    if (!/^[A-Za-z0-9_-]{1,120}$/.test(who)) throw new ApiError(400,'invalid_who');
    if (sort !== 'newest' && sort !== 'most') throw new ApiError(400,'invalid_sort');
    return c.json(overview.liked(service,c.get('frame'),who,sort,intQuery(c,'limit',36,1,60),cursorQuery(c)));
  });
  app.get('/api/f/:token/overview/history', limited, c => c.json(overview.history(service,c.get('frame'),intQuery(c,'limit',20,1,50),cursorQuery(c))));
  mountDeviceDisplay(app,service,now,limited as never);
  app.get('/api/f/:token/notifications', limited, c => c.json(service.notifications(c.get('frame'),intQuery(c,'limit',20,0,50))));
  app.post('/api/f/:token/notifications/seen', limited, async c => {
    const f = c.get('frame'), input = await body(c,schema.markSeen);
    // the admin preview must not clear the household's notifications
    if (c.req.header('X-Frame-Preview') === '1') return c.body(null,204);
    service.markSeen(f,input.upTo);
    return c.body(null,204);
  });
  app.post('/api/f/:token/shown', async c => {
    if (c.req.header('X-Frame-Preview') === '1') return c.body(null,204);
    const f = c.get('frame'), report = await body(c,schema.shownReport);
    if (db.frame(f.id)?.display_token !== f.display_token) throw new ApiError(404,'unknown_frame');
    const at = Math.min(now(),Date.parse(report.at));
    db.transaction(() => {
      for (const id of new Set(report.assetIds)) if (db.photo(f.id,id)) db.run('INSERT INTO shown(frame_id,asset_id,at) VALUES(?,?,?)',f.id,id,at);
    });
    return c.body(null,204);
  });
  app.post('/api/f/:token/status', async c => {
    if (c.req.header('X-Frame-Preview') === '1') return c.body(null,204);
    const f = c.get('frame'), report = await body(c,schema.statusReport);
    if (db.frame(f.id)?.display_token !== f.display_token) throw new ApiError(404,'unknown_frame');
    const chapter = report.chapterId ? report.chapter ?? service.programmeChapter(f.id,report.chapterId) : undefined;
    // An in-flight report (or a display that missed SSE) can still name a newly hidden photo.
    // Never let that stale report reintroduce it as the admin frame card's thumbnail.
    const hiddenIds = new Set(report.visibleAssetIds.length ? db.all<{asset_id:string}>(
      'SELECT asset_id FROM hidden_assets WHERE frame_id=? AND asset_id IN (SELECT value FROM json_each(?))',
      f.id, JSON.stringify(report.visibleAssetIds)).map(row => row.asset_id) : []);
    const saved = {...report,chapter,visibleAssetIds:report.visibleAssetIds.filter(id => !hiddenIds.has(id))};
    db.run('INSERT INTO frame_status VALUES(?,?,?) ON CONFLICT(frame_id) DO UPDATE SET report=excluded.report,received_at=excluded.received_at',f.id,JSON.stringify(saved),now());
    if (report.deviceId) recordDeviceStatus(db,f.id,report.deviceId,saved,now());
    return c.body(null,204);
  });
  app.get('/api/f/:token/events', c => {
    const f = c.get('frame');
    c.header('Cache-Control','private, no-cache, no-transform'); c.header('X-Accel-Buffering','no');
    return streamSSE(c, async stream => {
      let pending = 0, writes = Promise.resolve();
      let close!: () => void;
      const ended = new Promise<void>(resolve => {close = resolve;});
      const enqueue = (write: () => Promise<unknown>) => {
        if (++pending > 32) { close(); return; }
        writes = writes.then(async () => { await write(); }).catch(close).finally(() => {pending--;});
      };
      const unsubscribe = service.subscribe(f.id, e => enqueue(() => stream.writeSSE({event:e.type,data:JSON.stringify(e)})),close);
      stream.onAbort(close);
      const timer = setInterval(() => enqueue(() => stream.write(': heartbeat\n\n')),config.heartbeatMs);
      enqueue(() => stream.write(': connected\n\n'));
      try { await ended; } finally { clearInterval(timer); unsubscribe(); }
    });
  });
  app.get('/f/:token', async c => {
    const index = await readFile(join(config.kioskDist,'index.html'),'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; });
    return c.html(index ?? `<!doctype html><html lang="nn"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${t('app.name')}</title><h1>${t('app.name')}</h1><p>${t('state.loading')}</p></html>`);
  });
  app.get('/kiosk/sw.js', c => {
    c.header('Service-Worker-Allowed', '/f/');
    return fileResponse(c,join(config.kioskDist,'sw.js'),'text/javascript; charset=utf-8');
  });
  app.get('/kiosk/offline.html', c => fileResponse(c,join(config.kioskDist,'index.html'),'text/html; charset=utf-8'));
  app.get('/kiosk/assets/:file', c => {
    const file = c.req.param('file');
    if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(file) || basename(file) !== file) return c.notFound();
    return fileResponse(c,join(config.kioskDist,'assets',file),getMimeType(file) ?? 'application/octet-stream');
  });
  const adminAsset = (c: Context, dir: string) => {
    const file = c.req.param('file') ?? '';
    if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(file) || basename(file) !== file || file === 'index.html') return c.notFound();
    return fileResponse(c,join(config.adminDist,dir,file),getMimeType(file) ?? 'application/octet-stream');
  };
  app.get('/admin-assets/assets/:file', c => adminAsset(c,'assets'));
  app.get('/admin-assets/:file', c => adminAsset(c,''));
  app.get('*', async c => {
    if (/^\/(api|f|kiosk|admin-assets)(\/|$)/.test(c.req.path)) return c.notFound();
    const index = await readFile(join(config.adminDist,'index.html'),'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; });
    return c.html(index ?? `<!doctype html><html lang="nn"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${t('app.name')}</title><h1>${t('app.name')}</h1><p>${t('admin.notBuilt')}</p></html>`);
  });
  if (options.workers !== false) service.start();
  return {app,service};
}
