import type { components, paths } from '@frame/immich-types';
import { setTimeout as delay } from 'node:timers/promises';
type S = components['schemas'];
type Json200<P extends keyof paths, M extends keyof paths[P]> = paths[P][M] extends {responses: {200: {content: {'application/json': infer T}}}} ? T : never;

export class ImmichError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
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
  private async request<T>(path: string, consume: (r: Response) => Promise<T>, method = 'GET', body?: unknown, safe = method === 'GET'): Promise<T> {
    if (this.busy >= this.concurrency) await new Promise<void>(resolve => this.waiting.push(resolve));
    else this.busy++;
    try {
      for (let n = 0; ; n++) {
        try {
          const r = await fetch(`${this.base.replace(/\/+$/, '')}/api${path}`, {method, redirect: 'error', signal: AbortSignal.timeout(12_000),
            headers: {'x-api-key': this.key, ...(body === undefined ? {} : {'Content-Type': 'application/json'})}, body: body === undefined ? undefined : JSON.stringify(body)});
          if (!r.ok) {
            let permission: string | undefined;
            if (r.status === 403) {
              const payload: {message?: unknown} | null = await r.json().catch(() => null);
              const msgs = Array.isArray(payload?.message) ? payload.message : [payload?.message];
              permission = msgs.flatMap(m => typeof m === 'string' ? m.match(/Missing required permission: ([a-z_]+\.[a-z_]+)/i)?.[1] ?? [] : [])[0];
            } else await r.body?.cancel();
            throw new ImmichError(r.status, permission ? `Missing required permission: ${permission}` : `Immich returned HTTP ${r.status}`);
          }
          return await consume(r);
        } catch (e) {
          const error = e instanceof ImmichError ? e : new ImmichError(502, 'Could not read the Immich response');
          if (!safe || n >= 2 || (error.status < 500 && error.status !== 429)) throw error;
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
  preview(id: string) {
    return this.request(`/assets/${encodeURIComponent(id)}/thumbnail?size=preview`, async res => {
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
  activities(albumId: string, assetId?: string) {
    return this.json<Json200<'/activities','get'>>('/activities?' + new URLSearchParams({albumId, ...(assetId ? {assetId} : {})}));
  }
  createActivity(body: S['ActivityCreateDto']) { return this.json<S['ActivityResponseDto']>('/activities', 'POST', body); }
  deleteActivity(id: string) { return this.request(`/activities/${encodeURIComponent(id)}`, async () => undefined, 'DELETE'); }
}
