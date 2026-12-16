import type { Context, Hono } from 'hono';
import type { HiddenPhoto } from '@frame/shared';
import { digest } from './crypto.js';
import type { Frame } from './db.js';
import { controlRateLimit } from './home-assistant.js';
import { body, clientIp, type AppEnv } from './http.js';
import * as schema from './schema.js';
import { ApiError, type FrameService } from './service.js';
import type { Config } from './config.js';

/**
 * Photos hidden from one frame (decision 0017). Stored locally per frame; Immich is untouched. Hidden
 * photos drop out of the programme, the photo proxy and the counts at once, and connected displays get
 * a `photos_hidden` event so queued chapters and the current scene lose them too.
 */
type Row = {asset_id: string; hidden_at: number; source: 'admin' | 'display'; data: string | null; album_name: string | null};

export function hidePhoto(service: FrameService, f: Frame, assetId: string, source: 'admin' | 'display') {
  const db = service.store;
  if (!db.photo(f.id, assetId)) {
    if (db.get('SELECT 1 FROM hidden_assets WHERE frame_id=? AND asset_id=?', f.id, assetId)) return false;
    throw new ApiError(404, 'unknown_asset');
  }
  db.run('INSERT OR IGNORE INTO hidden_assets(frame_id,asset_id,hidden_at,source) VALUES(?,?,?,?)', f.id, assetId, service.now(), source);
  service.publish(f.id, {type: 'photos_hidden', assetIds: [assetId]});
  service.publishNotifications(f.id);
  return true;
}

function listHidden(service: FrameService, f: Frame): HiddenPhoto[] {
  return service.store.all<Row>(`SELECT h.asset_id,h.hidden_at,h.source,a.data,
      (SELECT fa.name FROM album_assets m JOIN frame_albums fa ON fa.frame_id=m.frame_id AND fa.id=m.album_id
        WHERE m.frame_id=h.frame_id AND m.asset_id=h.asset_id ORDER BY fa.name LIMIT 1) AS album_name
    FROM hidden_assets h LEFT JOIN assets a ON a.frame_id=h.frame_id AND a.id=h.asset_id
    WHERE h.frame_id=? ORDER BY h.hidden_at DESC, h.asset_id`, f.id).map(r => {
    const data = r.data ? JSON.parse(r.data) as {localDateTime?: string} : null;
    return {assetId: r.asset_id, hiddenAt: new Date(r.hidden_at).toISOString(), source: r.source,
      takenAt: data?.localDateTime?.replace(/(?:Z|[+-]\d\d:\d\d)$/i, '') ?? null, albumName: r.album_name,
      thumbUrl: `/api/frames/${f.id}/hidden/${encodeURIComponent(r.asset_id)}/photo`};
  });
}

/** Admin routes under /api/frames/:frameId/hidden (the caller has already checked frame access). */
export function mountHiddenAdmin(app: Hono<AppEnv>, service: FrameService) {
  const db = service.store;
  app.get('/api/frames/:frameId/hidden', c => c.json(listHidden(service, c.get('frame'))));
  app.post('/api/frames/:frameId/hidden', async c => {
    const {assetId} = await body(c, schema.hidePhoto);
    hidePhoto(service, c.get('frame'), assetId, 'admin');
    return c.body(null, 204);
  });
  app.delete('/api/frames/:frameId/hidden/:assetId', c => {
    if (!db.run('DELETE FROM hidden_assets WHERE frame_id=? AND asset_id=?', c.get('frame').id, c.req.param('assetId')).changes) throw new ApiError(404, 'unknown_asset');
    service.publishNotifications(c.get('frame').id);
    return c.body(null, 204);
  });
  app.get('/api/frames/:frameId/hidden/:assetId/photo', async c => {
    const f = c.get('frame'), id = c.req.param('assetId');
    const row = db.get<{data: string}>(`SELECT a.data FROM hidden_assets h JOIN assets a ON a.frame_id=h.frame_id AND a.id=h.asset_id
      WHERE h.frame_id=? AND h.asset_id=?`, f.id, id);
    if (!row) throw new ApiError(404, 'unknown_asset');
    const {thumbhash, updatedAt} = JSON.parse(row.data) as {thumbhash: string | null; updatedAt: string};
    const etag = `"${thumbhash && /^[a-zA-Z0-9+/=_-]+$/.test(thumbhash) ? thumbhash : digest(row.data)}"`;
    const preview = await service.cache.open(`${f.id}:${f.immich_url}:${f.immich_user_id}:${id}:${updatedAt}:${etag}`, () => service.client(f).preview(id));
    return c.body(preview.body, 200, {'Content-Type': preview.mime, 'Cache-Control': 'private, max-age=3600', 'ETag': etag});
  });
}

/**
 * POST /api/f/:token/photo/:assetId/hide — display-token scoped, for the kiosk focus panel. 20 per
 * minute per frame and 120 per minute per IP; 204 also when the photo was already hidden.
 */
export function mountHiddenDisplay(app: Hono<AppEnv>, service: FrameService, config: Config) {
  const perFrame = controlRateLimit(service.now, 20), perIp = controlRateLimit(service.now, 120);
  const limited = (c: Context, retry: number) => { if (retry) { c.header('Retry-After', String(retry)); throw new ApiError(429, 'rate_limited'); } };
  app.post('/api/f/:token/photo/:assetId/hide', c => {
    const f = c.get('frame');
    if (c.req.header('X-Frame-Preview') === '1') return c.body(null, 204);
    limited(c, perIp(clientIp(c, config)));
    limited(c, perFrame(f.id));
    if (service.store.frame(f.id)?.display_token !== f.display_token) throw new ApiError(404, 'unknown_frame');
    hidePhoto(service, f, c.req.param('assetId'), 'display');
    return c.body(null, 204);
  });
}
