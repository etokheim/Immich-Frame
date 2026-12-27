import type { Hono } from 'hono';
import { controlRateLimit } from './home-assistant.js';
import type { AppEnv } from './http.js';
import { ImmichError } from './immich.js';
import { ApiError, type FrameService } from './service.js';

/**
 * GET /api/f/:token/photo/:assetId/motion — a live photo's clip (decision 0022), under the photo route's rules. The
 * clip's id comes from the stored still, never from the client. Immich owns the conversion: only its encoded MP4 is
 * passed on. When Immich has none it offers the original (HEVC in QuickTime), and the answer is 503.
 * 240 per minute per frame: a playback is a few range requests.
 */
export function mountMotion(app: Hono<AppEnv>, service: FrameService) {
  const db = service.store, perFrame = controlRateLimit(service.now, 240);
  app.get('/api/f/:token/photo/:assetId/motion', async c => {
    const f = c.get('frame'), id = c.req.param('assetId');
    const retry = perFrame(f.id);
    if (retry) { c.header('Retry-After', String(retry)); throw new ApiError(429, 'rate_limited'); }
    const row = db.photo(f.id, id);
    if (!row) throw new ApiError(404, 'unknown_asset');
    const {livePhotoVideoId: video} = JSON.parse(row.data) as {livePhotoVideoId?: string | null};
    if (!video) throw new ApiError(404, 'no_motion');
    // One plain range. With If-Range the whole clip is always a correct answer (Immich's ETags are weak, which never match there).
    const asked = c.req.header('Range')?.trim();
    const range = asked && !c.req.header('If-Range') && /^bytes=(\d+-\d*|-\d+)$/.test(asked) ? asked : undefined;
    const clip = await service.client(f).video(video, {range, signal: c.req.raw.signal}).catch(e => {
      if (!(e instanceof ImmichError)) throw e;
      if (e.status === 416) return null;
      throw new ApiError(503, 'motion_unavailable');
    });
    if (!clip) return c.body(null, 416, {'Accept-Ranges': 'bytes'});
    let passedOn = false;
    try {
      // The photo may have been hidden, or the frame changed, in the meantime.
      const current = db.frame(f.id);
      if (current?.display_token !== f.display_token || current.immich_url !== f.immich_url || current.immich_user_id !== f.immich_user_id || !db.photo(f.id, id)) throw new ApiError(404, 'unknown_asset');
      if (clip.headers.get('Content-Type')?.split(';')[0]?.trim() !== 'video/mp4' || !clip.body) throw new ApiError(503, 'motion_unavailable');
      const headers: Record<string, string> = {'Content-Type': 'video/mp4', 'Cache-Control': 'private, max-age=86400', 'Accept-Ranges': 'bytes'};
      for (const name of ['ETag', 'Content-Length', 'Content-Range']) { const value = clip.headers.get(name); if (value) headers[name] = value; }
      // Hono answers HEAD through this handler and drops the body unread, which would leave the download open.
      if (c.req.method === 'HEAD') return c.body(null, 200, headers);
      passedOn = true;
      return c.body(clip.body, clip.status === 206 ? 206 : 200, headers);
    } finally { if (!passedOn) await clip.body?.cancel().catch(() => undefined); }
  });
}
