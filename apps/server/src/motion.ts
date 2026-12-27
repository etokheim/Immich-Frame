import type { Hono } from 'hono';
import { CLIP_VERSION, ClipUnavailable } from './clips.js';
import { digest } from './crypto.js';
import { controlRateLimit } from './home-assistant.js';
import type { AppEnv } from './http.js';
import { ApiError, type FrameService } from './service.js';

/** One `bytes=` range. null: serve the whole clip (no, malformed or several ranges); 'none': outside the clip (416). */
export function byteRange(header: string | undefined, size: number): {start: number; end: number} | 'none' | null {
  const m = /^bytes=(\d*)-(\d*)$/i.exec(header?.trim() ?? '');
  if (!m || (!m[1] && !m[2])) return null;
  if (!m[1]) { const n = Number(m[2]); return n && size ? {start: Math.max(0, size - n), end: size - 1} : 'none'; }
  const start = Number(m[1]), end = m[2] ? Number(m[2]) : Infinity;
  if (end < start) return null;
  return start < size ? {start, end: Math.min(end, size - 1)} : 'none';
}

/**
 * GET /api/f/:token/photo/:assetId/motion — a live photo's clip (decision 0022), under the photo route's rules. The
 * clip's id comes from the stored still, never from the client. 240 per minute per frame: a playback is a few range
 * requests, and conversions are bounded separately by the clip service.
 */
export function mountMotion(app: Hono<AppEnv>, service: FrameService) {
  const db = service.store, perFrame = controlRateLimit(service.now, 240);
  app.get('/api/f/:token/photo/:assetId/motion', async c => {
    const f = c.get('frame'), id = c.req.param('assetId');
    const retry = perFrame(f.id);
    if (retry) { c.header('Retry-After', String(retry)); throw new ApiError(429, 'rate_limited'); }
    const row = db.photo(f.id, id);
    if (!row) throw new ApiError(404, 'unknown_asset');
    const {livePhotoVideoId: video, updatedAt} = JSON.parse(row.data) as {livePhotoVideoId?: string | null; updatedAt: string};
    if (!video) throw new ApiError(404, 'no_motion');
    const key = `${f.id}:${f.immich_url}:${f.immich_user_id}:${id}:${updatedAt}:${video}`;
    const etag = `"m${digest(`${key}:${CLIP_VERSION}`).slice(0, 32)}"`;
    const headers = {'ETag': etag, 'Cache-Control': 'private, max-age=86400', 'Accept-Ranges': 'bytes'};
    const tags = c.req.header('If-None-Match')?.split(',').map(x => x.trim().replace(/^W\//, ''));
    if (tags?.some(x => x === '*' || x === etag)) return c.body(null, 304, headers);
    const clip = await service.clips.open(key, (file, signal) => service.client(f).video(video, file, {signal})).catch(e => {
      if (e instanceof ClipUnavailable) throw new ApiError(503, 'motion_unavailable');
      throw e;
    });
    let streaming = false;
    try {
      // Making a clip takes seconds: the photo may have been hidden, or the frame changed, in the meantime.
      const current = db.frame(f.id);
      if (current?.display_token !== f.display_token || current.immich_url !== f.immich_url || current.immich_user_id !== f.immich_user_id || !db.photo(f.id, id)) throw new ApiError(404, 'unknown_asset');
      const ifRange = c.req.header('If-Range');
      const range = ifRange && ifRange !== etag ? null : byteRange(c.req.header('Range'), clip.size);
      if (range === 'none') return c.body(null, 416, {'Accept-Ranges': 'bytes', 'Content-Range': `bytes */${clip.size}`});
      const {start, end} = range ?? {start: 0, end: clip.size - 1};
      const all = {...headers, 'Content-Type': 'video/mp4', 'Content-Length': String(end - start + 1), ...(range ? {'Content-Range': `bytes ${start}-${end}/${clip.size}`} : {})};
      // Hono answers HEAD through this handler and drops the body unread, which would leave the file open.
      if (c.req.method === 'HEAD') return c.body(null, range ? 206 : 200, all);
      const body = clip.stream(start, end);
      streaming = true;
      return c.body(body, range ? 206 : 200, all);
    } finally { if (!streaming) await clip.close(); }
  });
}
