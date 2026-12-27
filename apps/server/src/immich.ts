import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { components, paths } from '@frame/immich-types';
import { REQUIRED_IMMICH_PERMISSIONS, type ImmichPermission } from '@frame/shared';
import { setTimeout as delay } from 'node:timers/promises';
type S = components['schemas'];
type Json200<P extends keyof paths, M extends keyof paths[P]> = paths[P][M] extends {responses: {200: {content: {'application/json': infer T}}}} ? T : never;

export class ImmichError extends Error {
  constructor(public readonly status: number, message: string, readonly missingPermissions: ImmichPermission[] = [], readonly noObjectAccess = false) { super(message); }
}
export async function* paginate<T>(load: (paging: {page?: number; cursor?: string}) => Promise<{items: T[]; nextCursor: string | null; nextPage: string | null}>) {
  let paging: {page?: number; cursor?: string} = {page: 1};
  const seen = new Set(['p:1']);
  for (;;) {
    const result = await load(paging);
    yield* result.items;
    if (result.nextCursor != null) paging = {cursor: result.nextCursor};
    else if (result.nextPage != null && /^\d+$/.test(result.nextPage) && Number.isSafeInteger(Number(result.nextPage)) && Number(result.nextPage) > 0) paging = {page: Number(result.nextPage)};
    else if (result.nextPage == null) return;
    else throw new ImmichError(502, 'Immich returned an invalid page token');
    const marker = paging.cursor === undefined ? `p:${paging.page}` : `c:${paging.cursor}`;
    if (seen.has(marker)) throw new ImmichError(502, 'Immich repeated a pagination token');
    seen.add(marker);
  }
}
export class ImmichClient {
  private busy = 0;
  private readonly waiting: (() => void)[] = [];
  constructor(private readonly base: string, private readonly key: string, private readonly concurrency = 4) {}
  private async request<T>(path: string, consume: (r: Response) => Promise<T>, method = 'GET', body?: unknown, safe = method === 'GET',
    {timeout = 12_000, retries = 2, signal}: {timeout?: number; retries?: number; signal?: AbortSignal} = {}): Promise<T> {
    if (this.busy >= this.concurrency) await new Promise<void>(resolve => this.waiting.push(resolve));
    else this.busy++;
    try {
      for (let n = 0; ; n++) {
        try {
          const r = await fetch(`${this.base.replace(/\/+$/, '')}/api${path}`, {method, redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]),
            headers: {'x-api-key': this.key, ...(body === undefined ? {} : {'Content-Type': 'application/json'})}, body: body === undefined ? undefined : JSON.stringify(body)});
          if (!r.ok) {
            let permissions: ImmichPermission[] = [], noObjectAccess = false;
            if (r.status === 403 || r.status === 400) {
              const payload: {message?: unknown} | null = await r.json().catch(() => null);
              const msgs = Array.isArray(payload?.message) ? payload.message : [payload?.message];
              const messages = msgs.filter((m): m is string => typeof m === 'string');
              if (r.status === 403) {
                const reported = messages.flatMap(m => [...m.matchAll(/Missing required permission: ([a-z_]+\.[a-z_]+)/ig)].map(p => p[1]?.toLowerCase()));
                permissions = REQUIRED_IMMICH_PERMISSIONS.filter(p => reported.includes(p));
              } else {
                noObjectAccess = messages.some(m => /^Not found or no (album\.read|asset\.view|activity\.(create|delete)) access$/.test(m));
              }
            } else await r.body?.cancel();
            throw new ImmichError(r.status, permissions.length ? `Missing required permission: ${permissions.join(', ')}` : `Immich returned HTTP ${r.status}`, permissions, noObjectAccess);
          }
          return await consume(r);
        } catch (e) {
          const error = e instanceof ImmichError ? e : new ImmichError(502, 'Could not read the Immich response');
          if (!safe || signal?.aborted || n >= retries || (error.status < 500 && error.status !== 429)) throw error;
          await delay(200 * 2 ** n);
        }
      }
    } finally {
      const next = this.waiting.shift(); if (next) next(); else this.busy--;
    }
  }
  private json<T>(path: string, method = 'GET', body?: unknown, safe?: boolean) { return this.request<T>(path, r => r.json() as Promise<T>, method, body, safe); }
  version() { return this.json<Json200<'/server/version','get'>>('/server/version'); }
  me() { return this.json<Json200<'/users/me','get'>>('/users/me'); }
  user(id: string) { return this.json<Json200<'/users/{id}','get'>>(`/users/${encodeURIComponent(id)}`); }
  albums() { return this.json<Json200<'/albums','get'>>('/albums'); }
  album(id: string) { return this.json<Json200<'/albums/{id}','get'>>(`/albums/${encodeURIComponent(id)}`); }
  asset(id: string) { return this.json<Json200<'/assets/{id}','get'>>(`/assets/${encodeURIComponent(id)}`); }
  searchAlbum(id: string, size = 100) {
    return paginate(async paging => {
      const body: S['MetadataSearchDto'] = {albumIds: [id], size, withExif: true, withPeople: true, type: 'IMAGE', ...paging};
      return (await this.json<Json200<'/search/metadata','post'>>('/search/metadata', 'POST', body, true)).assets;
    });
  }
  /** `preview` (≤ 1440 px) for the wall and focus mode; `thumbnail` (≈ 250 px) for overview grids. Never the original. */
  preview(id: string, size: 'preview' | 'thumbnail' = 'preview') {
    return this.request(`/assets/${encodeURIComponent(id)}/thumbnail?size=${size}`, async res => {
      const limit = 16 * 1024 * 1024;
      const reader = res.body?.getReader();
      if (!reader) throw new ImmichError(502, 'Immich returned an empty preview');
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const {done,value} = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > limit) { await reader.cancel(); throw new ImmichError(502, 'Immich preview exceeded the size limit'); }
          chunks.push(value);
        }
      } finally { reader.releaseLock(); }
      const bytes = Buffer.concat(chunks, size);
      const mime = bytes[0] === 0xff && bytes[1] === 0xd8 ? 'image/jpeg' : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : null;
      if (!mime) throw new ImmichError(502, 'Immich returned an unsupported preview');
      return {bytes, mime};
    });
  }
  /**
   * A live photo's motion clip, streamed to `file` (QuickTime needs seeking, and a clip is too big to hold in memory).
   * It occupies one of the client's request slots while it downloads; the clip service fetches one clip at a time, so
   * previews always keep the others. A clip over `limit` is a 413, which is not retried.
   */
  video(id: string, file: string, {limit = 64 * 1024 * 1024, timeout = 45_000, signal}: {limit?: number; timeout?: number; signal?: AbortSignal} = {}) {
    return this.request(`/assets/${encodeURIComponent(id)}/video/playback`, async res => {
      const tooBig = () => new ImmichError(413, 'Immich clip exceeded the size limit');
      if (!res.body) throw new ImmichError(502, 'Immich returned an empty clip');
      if (Number(res.headers.get('Content-Length')) > limit) { await res.body.cancel(); throw tooBig(); }
      let size = 0;
      await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream<Uint8Array>), async function* (chunks: AsyncIterable<Uint8Array>) {
        for await (const chunk of chunks) {
          size += chunk.byteLength;
          if (size > limit) throw tooBig();
          yield chunk;
        }
      }, createWriteStream(file, {mode: 0o600}));
      if (!size) throw new ImmichError(502, 'Immich returned an empty clip');
    }, 'GET', undefined, true, {timeout, retries: 1, signal});
  }
  activities(albumId: string, assetId?: string) {
    return this.json<Json200<'/activities','get'>>('/activities?' + new URLSearchParams({albumId, ...(assetId ? {assetId} : {})}));
  }
  createActivity(body: S['ActivityCreateDto']) { return this.json<S['ActivityResponseDto']>('/activities', 'POST', body); }
  deleteActivity(id: string) { return this.request(`/activities/${encodeURIComponent(id)}`, async () => undefined, 'DELETE'); }
  async validateKey() {
    const absent = randomUUID();
    // Immich (checked on v3.4.2 and v4.0.1) checks API-key scope before resource access. Use fresh nonexistent IDs for the
    // mutating probes, so no likes, comments or other objects can be changed by validation.
    const deniedProbe = async (path: string, method = 'GET', body?: unknown) => {
      try { await this.request(path, async r => { await r.body?.cancel(); }, method, body); }
      catch (e) { if (e instanceof ImmichError && e.noObjectAccess) return; throw e; }
      throw new ImmichError(502, 'Unexpected success probing an absent Immich resource');
    };
    const me = this.me();
    const results = await Promise.allSettled([
      me, this.albums(), this.json('/search/metadata','POST',{size:1, page:1, withExif:true, withPeople:true, type:'IMAGE'},true),
      deniedProbe(`/assets/${absent}/thumbnail?size=preview`), deniedProbe(`/activities?albumId=${absent}`),
      deniedProbe('/activities','POST',{albumId:absent,type:'like'}), deniedProbe(`/activities/${absent}`,'DELETE'),
      this.request('/people?size=1',async r => { await r.body?.cancel(); }),
    ]);
    const scopes = new Set<ImmichPermission>();
    let other: ImmichError | undefined;
    for (const item of results) if (item.status === 'rejected') {
      if (!(item.reason instanceof ImmichError)) throw item.reason;
      if (!item.reason.missingPermissions.length) other ??= item.reason;
      for (const scope of item.reason.missingPermissions) scopes.add(scope);
    }
    if (other?.status === 401) throw other;
    const missingPermissions = REQUIRED_IMMICH_PERMISSIONS.filter(scope => scopes.has(scope));
    if (missingPermissions.length) return {missingPermissions, me:null};
    if (other) throw other;
    const user = await me;
    if (typeof user?.id !== 'string' || !user.id || (user.name !== null && typeof user.name !== 'string')) throw new ImmichError(502,'Immich returned an invalid user');
    return {missingPermissions, me:{id:user.id,name:user.name ?? ''}};
  }
}
