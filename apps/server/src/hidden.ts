import type { Context, Hono } from 'hono';
import type { DisplayHiddenPhoto, HiddenPhoto } from '@frame/shared';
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
  // the last status report must not keep pointing at it (the frames list uses it as a thumbnail)
  db.run(`UPDATE frame_status SET report=json_set(report,'$.visibleAssetIds',
      (SELECT json_group_array(value) FROM json_each(report,'$.visibleAssetIds') WHERE value<>?)) WHERE frame_id=?`, assetId, f.id);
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

/** Show a photo on the frame again. Returns false when it was not hidden. */
export function unhidePhoto(service: FrameService, f: Frame, assetId: string) {
  if (!service.store.run('DELETE FROM hidden_assets WHERE frame_id=? AND asset_id=?', f.id, assetId).changes) return false;
  service.publishNotifications(f.id);
  return true;
}

/** Thumbnail of a hidden photo (the regular photo proxy refuses hidden photos). */
async function hiddenThumb(service: FrameService, c: Context<AppEnv>, f: Frame, id: string, size: 'preview' | 'thumbnail') {
  const row = service.store.get<{data: string}>(`SELECT a.data FROM hidden_assets h JOIN assets a ON a.frame_id=h.frame_id AND a.id=h.asset_id
    WHERE h.frame_id=? AND h.asset_id=?`, f.id, id);
  if (!row) throw new ApiError(404, 'unknown_asset');
  const {thumbhash, updatedAt} = JSON.parse(row.data) as {thumbhash: string | null; updatedAt: string};
  const tag = thumbhash && /^[a-zA-Z0-9+/=_-]+$/.test(thumbhash) ? thumbhash : digest(row.data);
  const etag = `"${size === 'thumbnail' ? 't' : ''}${tag}"`;
  const preview = await service.cache.open(`${f.id}:${f.immich_url}:${f.immich_user_id}:${id}:${updatedAt}:${etag}`, () => service.client(f).preview(id, size));
  return c.body(preview.body, 200, {'Content-Type': preview.mime, 'Cache-Control': 'private, max-age=3600', 'ETag': etag});
}

/** Admin routes under /api/frames/:frameId/hidden (the caller has already checked frame access). */
export function mountHiddenAdmin(app: Hono<AppEnv>, service: FrameService) {
  app.get('/api/frames/:frameId/hidden', c => c.json(listHidden(service, c.get('frame'))));
  app.post('/api/frames/:frameId/hidden', async c => {
    const {assetId} = await body(c, schema.hidePhoto);
    hidePhoto(service, c.get('frame'), assetId, 'admin');
    return c.body(null, 204);
  });
  app.delete('/api/frames/:frameId/hidden/:assetId', c => {
    if (!unhidePhoto(service, c.get('frame'), c.req.param('assetId'))) throw new ApiError(404, 'unknown_asset');
    return c.body(null, 204);
  });
  app.get('/api/frames/:frameId/hidden/:assetId/photo', c => hiddenThumb(service, c, c.get('frame'), c.req.param('assetId'), 'preview'));
}

/**
 * POST /api/f/:token/photo/:assetId/hide — display-token scoped, for the kiosk focus panel. 20 per
 * minute per frame and 120 per minute per IP; 204 also when the photo was already hidden.
 */
export function mountHiddenDisplay(app: Hono<AppEnv>, service: FrameService, config: Config) {
  const perFrame = controlRateLimit(service.now, 20), perIp = controlRateLimit(service.now, 120), reads = controlRateLimit(service.now, 240);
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
  /*
   * The overview's «Skjulte» tab (decision 0020): list hidden photos with display-token thumbnails and
   * show one again. Unhiding from the display is allowed: the display URL can already hide (with
   * confirmation) and react as the frame user, and showing a photo again restores the frame's normal set.
   */
  app.get('/api/f/:token/hidden', c => {
    const f = c.get('frame');
    limited(c, reads(f.id));
    return c.json(listHidden(service, f).slice(0, 200).map(({thumbUrl: _, ...h}): DisplayHiddenPhoto => {
      const data = service.store.get<{data: string}>('SELECT data FROM assets WHERE frame_id=? AND id=?', f.id, h.assetId)?.data;
      return {...h, thumb: data ? `/api/f/${f.display_token}/hidden/${encodeURIComponent(h.assetId)}/photo` : null,
        thumbhash: data ? (JSON.parse(data) as {thumbhash: string | null}).thumbhash ?? null : null};
    }));
  });
  app.get('/api/f/:token/hidden/:assetId/photo', c => {
    const f = c.get('frame');
    limited(c, reads(f.id));
    return hiddenThumb(service, c, f, c.req.param('assetId'), 'thumbnail');
  });
  app.delete('/api/f/:token/hidden/:assetId', c => {
    const f = c.get('frame');
    if (c.req.header('X-Frame-Preview') === '1') return c.body(null, 204);
    limited(c, perIp(clientIp(c, config)));
    limited(c, perFrame(f.id));
    if (service.store.frame(f.id)?.display_token !== f.display_token) throw new ApiError(404, 'unknown_frame');
    if (!unhidePhoto(service, f, c.req.param('assetId'))) throw new ApiError(404, 'unknown_asset');
    return c.body(null, 204);
  });
}
