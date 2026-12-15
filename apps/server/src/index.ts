import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createReadStream, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { getMimeType } from 'hono/utils/mime';
import { streamSSE } from 'hono/streaming';
import type { ZodType } from 'zod';
import { DEFAULT_FRAME_SETTINGS } from '@frame/shared';
import type { KioskConfig, PhotoActivity } from '@frame/shared';
import { t } from '@frame/shared/i18n';
import { readConfig } from './config.js';
import type { Config } from './config.js';
import { digest, encrypt, equal, passwordHash, token, verifyPassword } from './crypto.js';
import { settingsOf } from './db.js';
import type { Frame, User } from './db.js';
import { ImmichClient, ImmichError } from './immich.js';
import * as schema from './schema.js';
import { ApiError, FrameService, toActivity } from './service.js';

const SESSION = 'frame_session', SESSION_MS = 30 * 86_400_000;
const publicUser = ({id, username, role}: User) => ({id,username,role});
const frameUser = (f: Frame) => ({ id: f.immich_user_id ?? '', name: f.immich_user_name ?? '' });
async function body<T>(c: Context, s: ZodType<T>): Promise<T> {
  const result = s.safeParse(await c.req.json().catch(() => undefined));
  if (!result.success) throw new ApiError(400, 'invalid_request');
  return result.data;
}
function fileResponse(c: Context, path: string, mime: string) {
  const st = statSync(path, {throwIfNoEntry: false});
  if (!st?.isFile()) return c.notFound();
  return c.body(Readable.toWeb(createReadStream(path)) as unknown as ReadableStream<Uint8Array>, 200, {'Content-Type': mime, 'Content-Length': String(st.size)});
}

export function createServer(options: {config?: Config; now?: () => number; workers?: boolean; allowedAlbums?: readonly string[]; buildId?: string} = {}) {
  const config = options.config ?? readConfig(), now = options.now ?? Date.now;
  const service = new FrameService(config, now, options.allowedAlbums ?? config.allowedAlbums, options.buildId), db = service.store;
  const app = new Hono<{Variables: {user: User; frame: Frame}}>();
  app.onError((e, c) => {
    if (e instanceof ApiError) return c.json({error:e.code}, e.status);
    if (e instanceof ImmichError) return c.json({error:'immich_error', detail:e.message}, e.status === 403 ? 403 : e.status === 404 ? 404 : 502);
    // Don't serialize request, upstream bodies, URLs, or credential-bearing error objects.
    console.error('Frame server: internal error');
    return c.json({error:'internal_error'}, 500);
  });
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store'); c.header('Referrer-Policy', 'no-referrer'); c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Security-Policy', `frame-ancestors ${config.ancestors}; object-src 'none'; base-uri 'self'`);
    const origin = c.req.header('Origin');
    if (origin && !['GET','HEAD','OPTIONS'].includes(c.req.method) && origin !== config.appUrl) return c.json({error:'invalid_origin'}, 403);
    await next();
  });
  app.use('/api/*', bodyLimit({maxSize: 64 * 1024, onError: c => c.json({error:'request_too_large'}, 413)}));
  const frameStatus = (id: string) => {
    const row = db.get<{report:string; received_at:number}>('SELECT report,received_at FROM frame_status WHERE frame_id=?', id);
    return row ? {...JSON.parse(row.report), receivedAt:new Date(row.received_at).toISOString()} as unknown : null;
  };
  const appFrame = (f: Frame) => ({id:f.id, ownerId:f.owner_id, name:f.name, settings:settingsOf(f), immichUrl:f.immich_url ?? config.immichUrl ?? null,
    configured:!!f.api_key_enc, frameUser: f.immich_user_id ? frameUser(f) : null, displayToken:f.display_token, controlToken:f.control_token,
    displayUrl:`${config.appUrl}/f/${f.display_token}`, syncedAt:f.synced_at === null ? null : new Date(f.synced_at).toISOString(), syncError:f.sync_error,
    status:frameStatus(f.id) });
  const openSession = (c: Context, u: User) => {
    const value = token();
    db.run('DELETE FROM sessions WHERE expires_at <= ?', now());
    db.run('INSERT INTO sessions VALUES(?,?,?)', digest(value), u.id, now() + SESSION_MS);
    setCookie(c, SESSION, value, {path:'/', maxAge:SESSION_MS/1000, httpOnly:true, sameSite:'Lax', secure:config.appUrl.startsWith('https:')});
  };
  const attempts = new Map<string, {until:number; count:number}>();
  const limit = (username: string) => {
    const when = now();
    const id = username.toLowerCase();
    for (const [k,v] of attempts) if (v.until <= when) attempts.delete(k);
    if (!attempts.has(id) && attempts.size >= 4096) throw new ApiError(429, 'rate_limited');
    for (const [key, max] of [[id, 8], ['\0global', 60]] as const) {
      const hit = attempts.get(key) ?? {until:when + 60_000, count:0};
      if (hit.count >= max) throw new ApiError(429, 'rate_limited');
      hit.count++; attempts.set(key, hit);
    }
  };
  const authenticate = async (c: Context<{Variables:{user:User; frame:Frame}}>, next: () => Promise<void>) => {
    const value = getCookie(c, SESSION);
    const user = value && db.get<User>('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.expires_at>?', digest(value), now());
    if (!user) throw new ApiError(401, 'login_required');
    c.set('user', user); await next();
  };
  const requireAdmin = async (c: Context<{Variables:{user:User; frame:Frame}}>, next: () => Promise<void>) => {
    if (c.get('user').role !== 'admin') throw new ApiError(403, 'admin_required');
    await next();
  };
  app.get('/api/health', c => c.json({ok:true, buildId:service.buildId}));
  app.get('/api/auth/onboarding', c => c.json({required:!db.get('SELECT 1 FROM users LIMIT 1')}));
  app.post('/api/auth/onboarding', async c => {
    if (db.get('SELECT 1 FROM users LIMIT 1')) throw new ApiError(409, 'onboarding_complete');
    const input = await body(c, schema.credentials); limit(input.username);
    const u: User = {id:randomUUID(), username:input.username, password:await passwordHash(input.password), role:'admin'};
    db.transaction(() => {
      if (db.get('SELECT 1 FROM users LIMIT 1')) throw new ApiError(409, 'onboarding_complete');
      db.run('INSERT INTO users VALUES(?,?,?,?)', u.id, u.username, u.password, u.role); openSession(c, u);
    });
    return c.json(publicUser(u), 201);
  });
  app.post('/api/auth/login', async c => {
    const input = await body(c, schema.credentials); limit(input.username);
    const u = db.get<User>('SELECT * FROM users WHERE username=?', input.username);
    if (!await verifyPassword(input.password,u?.password) || !u) throw new ApiError(401, 'invalid_credentials');
    attempts.delete(input.username.toLowerCase()); openSession(c, u); return c.json(publicUser(u));
  });
  app.post('/api/auth/logout', c => {
    const value = getCookie(c, SESSION);
    if (value) db.run('DELETE FROM sessions WHERE id=?', digest(value));
    deleteCookie(c, SESSION, {path:'/', httpOnly:true, sameSite:'Lax', secure:config.appUrl.startsWith('https:')});
    return c.body(null, 204);
  });
  app.get('/api/auth/me', authenticate, c => c.json(publicUser(c.get('user'))));
  app.use('/api/users', authenticate, requireAdmin);
  app.use('/api/users/*', authenticate, requireAdmin);
  app.get('/api/users', c => c.json(db.all<User>('SELECT * FROM users ORDER BY username').map(publicUser)));
  app.post('/api/users', async c => {
    const input = await body(c, schema.createUser);
    const u = {...input, id:randomUUID(), password:await passwordHash(input.password)};
    if (!db.run('INSERT OR IGNORE INTO users VALUES(?,?,?,?)', u.id, u.username, u.password, u.role).changes) throw new ApiError(409, 'username_exists');
    return c.json(publicUser(u), 201);
  });
  app.delete('/api/users/:id', c => {
    const id = c.req.param('id');
    if (c.get('user').id === id) throw new ApiError(409, 'cannot_delete_self');
    const frames = db.all<{id:string}>('SELECT id FROM frames WHERE owner_id=?', id);
    if (!db.run('DELETE FROM users WHERE id=?', id).changes) throw new ApiError(404, 'unknown_user');
    frames.forEach(f => service.forget(f.id)); return c.body(null, 204);
  });
  app.use('/api/frames', authenticate);
  app.use('/api/frames/*', authenticate);
  app.get('/api/frames', c => {
    const u = c.get('user');
    const frames = u.role === 'admin' ? db.all<Frame>('SELECT * FROM frames ORDER BY name,id') : db.all<Frame>('SELECT * FROM frames WHERE owner_id=? ORDER BY name,id',u.id);
    return c.json(frames.map(appFrame));
  });
  app.post('/api/frames', async c => {
    const {name} = await body(c, schema.createFrame), id = randomUUID();
    db.run('INSERT INTO frames(id,owner_id,name,display_token,control_token,settings) VALUES(?,?,?,?,?,?)', id,c.get('user').id,name,token(),token(),JSON.stringify(DEFAULT_FRAME_SETTINGS));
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
    db.run('UPDATE frames SET name=COALESCE(?,name), settings=COALESCE(?,settings), generation=generation+1 WHERE id=?', input.name ?? null, input.settings ? JSON.stringify(input.settings) : null, f.id);
    if (input.settings) service.publish(f.id,{type:'settings', settings:input.settings});
    return c.json(appFrame(db.frame(f.id)!));
  });
  app.delete('/api/frames/:frameId', c => {
    const f = c.get('frame'); db.run('DELETE FROM frames WHERE id=?',f.id); service.forget(f.id); return c.body(null,204);
  });
  app.put('/api/frames/:frameId/immich', async c => {
    const input = await body(c,schema.immichSettings), f = c.get('frame'), url = input.url ?? f.immich_url ?? config.immichUrl;
    if (!url) throw new ApiError(400,'immich_url_required');
    // Only an instance administrator may configure a new network destination.
    if (c.get('user').role !== 'admin' && url !== (f.immich_url ?? config.immichUrl)) throw new ApiError(403,'admin_required_for_immich_url');
    const me = await new ImmichClient(url,input.apiKey).me();
    if (typeof me.id !== 'string' || !me.id || typeof me.name !== 'string') throw new ImmichError(502,'Immich returned an invalid user');
    const changed = f.immich_url !== url || f.immich_user_id !== me.id;
    db.transaction(() => {
      if (db.frame(f.id)?.generation !== f.generation) throw new ApiError(409,'frame_changed');
      if (changed) {
        db.run('DELETE FROM frame_albums WHERE frame_id=?', f.id);
        db.run('DELETE FROM people WHERE frame_id=?', f.id);
        db.run('DELETE FROM assets WHERE frame_id=?', f.id);
        db.run('UPDATE frames SET synced_at=NULL WHERE id=?', f.id);
      }
      db.run('UPDATE frames SET immich_url=?,api_key_enc=?,immich_user_id=?,immich_user_name=?,sync_error=NULL,generation=generation+1 WHERE id=?',url,encrypt(config.secret,input.apiKey,f.id),me.id,me.name,f.id);
    });
    if (changed) service.forget(f.id);
    return c.json(appFrame(db.frame(f.id)!));
  });
  app.get('/api/frames/:frameId/albums', async c => {
    const f = c.get('frame');
    const albums = await service.listAlbums(service.client(f));
    const old = new Map(db.albums(f.id, true).map(a => [a.id,a]));
    return c.json(albums.map(a => ({id:a.id,name:a.albumName,assetCount:a.assetCount,activityEnabled:a.isActivityEnabled,excluded:!!old.get(a.id)?.excluded,themeId:old.get(a.id)?.theme ?? null})));
  });
  app.patch('/api/frames/:frameId/albums/:albumId', async c => {
    const f = c.get('frame'), id = c.req.param('albumId'), input = await body(c,schema.albumPatch);
    const album = (await service.listAlbums(service.client(f))).find(a => a.id === id);
    if (!album) throw new ApiError(404,'unknown_album');
    const old = db.albums(f.id, true).find(a => a.id === id);
    const excluded = input.excluded ?? !!old?.excluded, themeId = input.themeId === undefined ? old?.theme ?? null : input.themeId;
    db.transaction(() => {
      if (db.frame(f.id)?.generation !== f.generation) throw new ApiError(409,'frame_changed');
      db.run(`INSERT INTO frame_albums(frame_id,id,name,activity_enabled,excluded,theme) VALUES(?,?,?,?,?,?)
        ON CONFLICT(frame_id,id) DO UPDATE SET name=excluded.name,activity_enabled=excluded.activity_enabled,excluded=excluded.excluded,theme=excluded.theme,visible=1`, f.id,id,album.albumName,Number(album.isActivityEnabled),Number(excluded),themeId);
      db.run('UPDATE frames SET generation=generation+1 WHERE id=?',f.id);
    });
    if (old?.theme !== themeId) service.publish(f.id,{type:'control',command:{cmd:'reload'}});
    return c.json({id,excluded,themeId});
  });
  app.post('/api/frames/:frameId/sync', async c => c.json(await service.sync(c.get('frame').id)));
  app.post('/api/frames/:frameId/rotate-display-token', c => {
    const {id} = c.get('frame'); db.run('UPDATE frames SET display_token=?,generation=generation+1 WHERE id=?',token(),id); service.disconnect(id);
    return c.json(appFrame(db.frame(id)!));
  });
  app.post('/api/frames/:frameId/rotate-control-token', c => {
    const {id} = c.get('frame'); db.run('UPDATE frames SET control_token=? WHERE id=?',token(),id);
    return c.json(appFrame(db.frame(id)!));
  });
  app.post('/api/control/:frameId', async c => {
    const f = db.frame(c.req.param('frameId')), value = c.req.header('Authorization')?.match(/^Bearer ([^ ]+)$/i)?.[1];
    if (!f || !value || !equal(value,f.control_token)) throw new ApiError(401,'invalid_control_token');
    const command = await body(c,schema.command);
    if (db.frame(f.id)?.control_token !== f.control_token) throw new ApiError(401,'invalid_control_token');
    service.publish(f.id,{type:'control',command});
    return c.body(null,204);
  });
  app.use('/api/f/:token/*', async (c,next) => {
    const f = db.get<Frame>('SELECT * FROM frames WHERE display_token=?',c.req.param('token') ?? '');
    if (!f) throw new ApiError(404,'unknown_frame');
    c.set('frame',f); await next();
  });
  app.get('/api/f/:token/config', c => {
    const f = c.get('frame');
    const result: KioskConfig = {frameId:f.id,name:f.name,locale:'nn',settings:settingsOf(f),frameUser:frameUser(f),buildId:service.buildId,
      albumThemes:Object.fromEntries(db.albums(f.id).filter(a => !a.excluded && a.theme !== null).map(a => [a.id,a.theme!])),now:new Date(now()).toISOString()};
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
    const f = c.get('frame'), id = c.req.param('assetId'), row = db.photo(f.id,id);
    if (!row) throw new ApiError(404,'unknown_asset');
    const {thumbhash,updatedAt} = JSON.parse(row.data) as {thumbhash: string | null; updatedAt: string};
    const etag = `"${thumbhash && /^[a-zA-Z0-9+/=_-]+$/.test(thumbhash) ? thumbhash : digest(row.data)}"`;
    const tags = c.req.header('If-None-Match')?.split(',').map(x => x.trim().replace(/^W\//,''));
    if (tags?.some(x => x === '*' || x === etag)) return c.body(null,304,{'ETag':etag,'Cache-Control':'private, max-age=86400'});
    const preview = await service.cache.open(`${f.id}:${f.immich_url}:${f.immich_user_id}:${id}:${updatedAt}:${etag}`,() => service.client(f).preview(id));
    const current = db.frame(f.id);
    if (current?.display_token !== f.display_token || current.immich_url !== f.immich_url || current.immich_user_id !== f.immich_user_id || !db.photo(f.id,id)) {
      if (preview.body instanceof ReadableStream) void preview.body.cancel().catch(() => undefined);
      throw new ApiError(404,'unknown_asset');
    }
    return c.body(preview.body,200,{'Content-Type':preview.mime,'Cache-Control':'private, max-age=86400','ETag':etag});
  });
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
    return c.json(toActivity(f,x.album_id,activity),201);
  });
  app.delete('/api/f/:token/activity/:activityId', async c => {
    const f = c.get('frame'), id = c.req.param('activityId'), client = service.client(f);
    for (const a of db.albums(f.id)) {
      if (a.excluded || !a.activity_enabled) continue;
      const target = (await client.activities(a.id)).find(item => item.id === id);
      if (!target) continue;
      const current = db.frame(f.id);
      if (current?.display_token !== f.display_token || current.generation !== f.generation) throw new ApiError(404,'unknown_activity');
      if (!target.assetId || !db.photo(f.id,target.assetId)) throw new ApiError(404,'unknown_activity');
      if (target.user.id !== f.immich_user_id) throw new ApiError(403,'activity_not_owned');
      await client.deleteActivity(id); return c.body(null,204);
    }
    throw new ApiError(404,'unknown_activity');
  });
  app.post('/api/f/:token/shown', async c => {
    const f = c.get('frame'), report = await body(c,schema.shownReport);
    if (db.frame(f.id)?.display_token !== f.display_token) throw new ApiError(404,'unknown_frame');
    const at = Math.min(now(),Date.parse(report.at));
    db.transaction(() => {
      for (const id of new Set(report.assetIds)) if (db.photo(f.id,id)) db.run('INSERT INTO shown(frame_id,asset_id,at) VALUES(?,?,?)',f.id,id,at);
    });
    return c.body(null,204);
  });
  app.post('/api/f/:token/status', async c => {
    const f = c.get('frame'), report = await body(c,schema.statusReport);
    if (db.frame(f.id)?.display_token !== f.display_token) throw new ApiError(404,'unknown_frame');
    db.run('INSERT INTO frame_status VALUES(?,?,?) ON CONFLICT(frame_id) DO UPDATE SET report=excluded.report,received_at=excluded.received_at',f.id,JSON.stringify(report),now());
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
  app.get('/kiosk/assets/:file', c => {
    const file = c.req.param('file');
    if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(file) || basename(file) !== file) return c.notFound();
    return fileResponse(c,join(config.kioskDist,'assets',file),getMimeType(file) ?? 'application/octet-stream');
  });
  if (options.workers !== false) service.start();
  return {app,service};
}
