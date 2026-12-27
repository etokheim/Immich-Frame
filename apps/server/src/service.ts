import { join } from 'node:path';
import type { components } from '@frame/immich-types';
import type { Birthday, FrameActivity, FrameEvent, FrameNotification, FramePhoto, FrameStatusReport, NotificationList, OverviewPhoto, ProgrammePage, RecentPage, TimelinePage } from '@frame/shared';
import type { CollectionAlbum } from './collections.js';
import { PreviewCache } from './cache.js';
import { ClipService } from './clips.js';
import { isNew, localClock } from './collections.js';
import { decrypt, token } from './crypto.js';
import { Store, albumIncluded, included, settingsOf } from './db.js';
import type { Asset, Frame, SyncAsset } from './db.js';
import { credentialSecret, migrateLegacyKeys } from './credentials.js';
import { ImmichClient, ImmichError } from './immich.js';
import { RECENT_SHOWN, schedule, type ScheduleState } from './scheduler.js';
import type { Config } from './config.js';

type S = components['schemas'];
/**
 * Photos first seen through an album the frame has never synced before (a newly shared, newly created
 * or re-included album) count as new only if they were uploaded to Immich within this window; older
 * ones join as part of the library (decision 0016).
 */
export const DISCOVERY_NEW_MS = 7 * 86_400_000;
const albumUpdatedAt = (a: S['AlbumResponseDto']) => Math.max(0,...[a.createdAt,a.updatedAt,a.lastModifiedAssetTimestamp].map(x => Date.parse(x ?? '') || 0));
/** Immich 4 may send `null` for an unnamed user or person (v5 will, instead of ""); our columns are NOT NULL. */
export const nameOf = (name: string | null) => name ?? '';
export const photoSrc = (frame: Frame, id: string) => `/api/f/${frame.display_token}/photo/${encodeURIComponent(id)}`;
export type AssetRow = Asset & {album_id: string; album_name: string; activity_enabled: number; theme: string | null};
/** Taken date as the photographer's local time, ISO without zone. */
export const takenOf = (x: S['AssetResponseDto']) => x.localDateTime?.replace(/(?:Z|[+-]\d\d:\d\d)$/i, '') ?? null;
export function toPhoto(f: Frame, row: AssetRow, now: number, x: S['AssetResponseDto'] = JSON.parse(row.data)): FramePhoto {
  return {id: x.id, src: photoSrc(f, x.id), width: x.width ?? 1, height: x.height ?? 1, takenAt: takenOf(x),
    thumbhash: x.thumbhash, albumId: row.album_id, albumName: row.album_name, activityEnabled: !!row.activity_enabled,
    uploader: row.uploader_name ? {id: x.ownerId, name: row.uploader_name} : null, people: (x.people ?? []).map(({id,name}) => ({id,name:nameOf(name)})),
    place: x.exifInfo?.city || x.exifInfo?.country ? { city: x.exifInfo.city ?? null, country: x.exifInfo.country ?? null } : null,
    isNew: isNew(row.first_seen_at, now, !!row.initial_import), focus: null,
    description: x.exifInfo?.description?.trim() || null,
    motion: x.livePhotoVideoId ? {src: `${photoSrc(f, x.id)}/motion`} : null};
}
export function toOverviewPhoto(f: Frame, row: AssetRow, now: number, x: S['AssetResponseDto'] = JSON.parse(row.data)): OverviewPhoto {
  const photo = toPhoto(f, row, now, x);
  return {...photo, thumb: `${photo.src}?size=thumb`, sharedAt: row.initial_import ? null : new Date(row.first_seen_at).toISOString()};
}
/** Opaque timeline cursor: the last item's sort key and id. */
export const encodeCursor = (key: string, id: string) => Buffer.from(JSON.stringify([key, id])).toString('base64url');
export function decodeCursor(cursor: string): [string, string] | null {
  try {
    const v: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    return Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'string' && v[0].length <= 40 && v[1].length <= 120 ? [v[0], v[1]] : null;
  } catch { return null; }
}
export function toActivity(f: Frame, albumId: string, a: S['ActivityResponseDto']): FrameActivity {
  return { id: a.id, type: a.type, assetId: a.assetId, albumId, comment: a.comment ?? null, createdAt: a.createdAt,
    user: {id: a.user.id, name: nameOf(a.user.name)}, isMine: a.user.id === f.immich_user_id };
}
export class ApiError extends Error {
  constructor(readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 503, readonly code: string) { super(code); }
}
export class FrameService {
  readonly store: Store;
  readonly cache: PreviewCache;
  readonly clips: ClipService;
  readonly buildId: string;
  private readonly clients = new Map<string, {fingerprint: string; client: ImmichClient}>();
  private readonly syncs = new Map<string, Promise<{assets: number; added: number}>>();
  private readonly polls = new Map<string, Promise<void>>();
  private readonly listeners = new Map<string, Set<{event: (ev: FrameEvent) => void; close: () => void}>>();
  private readonly pageHistory = new Map<string, Map<string, {recent: string[]; state: ScheduleState; generation: number; chapter: NonNullable<FrameStatusReport['chapter']>}>>();
  private readonly timers: ReturnType<typeof setInterval>[] = [];
  private readonly soon = new Map<string, ReturnType<typeof setTimeout>>();
  constructor(readonly config: Config, readonly now: () => number, private readonly allowedAlbums?: readonly string[], buildId?: string) {
    this.store = new Store(config.dataDir);
    migrateLegacyKeys(this.store, config.secret, now());
    this.cache = new PreviewCache(join(config.dataDir, 'cache'), config.cacheBytes);
    this.clips = new ClipService({dir: join(config.dataDir, 'clips'), maxBytes: config.clipCacheBytes, ffmpeg: config.ffmpegPath, now});
    this.buildId = config.buildId ?? buildId ?? token().slice(0, 16);
  }
  client(f: Frame) {
    if (!f.immich_url || (!f.credential_id && !f.api_key_enc)) throw new ApiError(409, 'immich_not_configured');
    const keyEnc = f.credential_id ? this.store.get<{key_enc: string}>('SELECT key_enc FROM immich_credentials WHERE id=?', f.credential_id)?.key_enc : f.api_key_enc;
    const fingerprint = `${f.immich_url}\0${f.credential_id ?? ''}\0${keyEnc ?? ''}`;
    let entry = this.clients.get(f.id);
    if (entry?.fingerprint !== fingerprint) {
      // Legacy per-frame keys that could not be migrated still work until replaced.
      const key = f.credential_id ? credentialSecret(this.store, this.config.secret, f.credential_id).key : decrypt(this.config.secret, f.api_key_enc!, f.id);
      entry = {fingerprint, client: new ImmichClient(f.immich_url, key)};
      this.clients.set(f.id, entry);
    }
    return entry.client;
  }
  /** A client for a saved key (validation before a frame uses it). */
  clientFor(credentialId: string) {
    const {url, key} = credentialSecret(this.store, this.config.secret, credentialId);
    return new ImmichClient(url, key, 8);
  }
  /** Sync shortly after an album change (debounced; waits for a running sync). No-op before start(). */
  syncSoon(id: string, ms = 1500) {
    if (!this.timers.length) return;
    clearTimeout(this.soon.get(id));
    const timer = setTimeout(async () => {
      this.soon.delete(id);
      await this.syncs.get(id)?.catch(() => undefined);
      void Promise.resolve().then(() => this.sync(id)).catch(() => undefined);
    }, ms);
    timer.unref();
    this.soon.set(id, timer);
  }
  listAlbums(client: ImmichClient) {
    return this.allowedAlbums ? Promise.all(this.allowedAlbums.map(id => client.album(id))) : client.albums();
  }
  publish(id: string, event: FrameEvent) { for (const l of this.listeners.get(id) ?? []) l.event(event); }
  subscribe(id: string, event: (ev: FrameEvent) => void, close: () => void) {
    const set = this.listeners.get(id) ?? new Set(); this.listeners.set(id, set);
    const l = {event,close}; set.add(l);
    return () => { set.delete(l); if (!set.size && this.listeners.get(id) === set) this.listeners.delete(id); };
  }
  disconnect(id: string) { for (const l of this.listeners.get(id) ?? []) l.close(); this.listeners.delete(id); }
  forget(id: string) { this.disconnect(id); this.clients.delete(id); this.pageHistory.delete(id); }
  start() {
    if (this.timers.length) return;
    const frames = () => this.store.all<Frame>('SELECT * FROM frames WHERE credential_id IS NOT NULL OR api_key_enc IS NOT NULL');
    const sync = () => { for (const f of frames()) void this.sync(f.id).catch(() => undefined); };
    const poll = () => { for (const f of frames()) void this.poll(f.id).catch(() => undefined); };
    this.timers.push(setInterval(sync, this.config.syncMs), setInterval(poll, this.config.pollMs));
    for (const timer of this.timers) timer.unref();
    sync(); poll();
    void this.clips.available(); // tells the operator at startup, not at the first live photo
  }
  async close() {
    for (const timer of this.timers.splice(0)) clearInterval(timer);
    for (const timer of this.soon.values()) clearTimeout(timer);
    this.soon.clear();
    for (const id of [...this.listeners.keys()]) this.disconnect(id);
    await this.clips.close();
    await Promise.allSettled([...this.syncs.values(), ...this.polls.values()]);
    this.store.db.close();
  }
  sync(id: string) {
    let job = this.syncs.get(id);
    if (!job) {
      const f = this.store.frame(id);
      if (!f) throw new ApiError(404, 'unknown_frame');
      job = this.doSync(f).catch(e => {
        const detail = e instanceof ImmichError || e instanceof ApiError ? e.message : 'Could not sync the frame';
        this.store.run('UPDATE frames SET sync_error=?,sync_finished_at=?,sync_result=NULL WHERE id=? AND generation=?', detail,this.now(),id,f.generation);
        throw e;
      }).finally(() => this.syncs.delete(id));
      this.syncs.set(id, job);
    }
    return job;
  }
  private async doSync(frame: Frame) {
    const db = this.store, id = frame.id, client = this.client(frame);
    const albums = (await this.listAlbums(client)).sort((a,b) => a.id.localeCompare(b.id));
    // Album mode: 'all' includes every visible album unless excluded (new ones too); 'selected' only chosen ones.
    const known = new Map(db.albums(id, true).map(a => [a.id, a]));
    const excluded = new Set(albums.filter(a => {
      const row = known.get(a.id);
      return row ? !albumIncluded(frame.album_mode, {...row, visible: 1}) : frame.album_mode === 'selected';
    }).map(a => a.id));
    const seeded = new Set([...known.values()].filter(a => a.seeded_at !== null).map(a => a.id));
    const people = new Map<string, S['PersonResponseDto']>();
    const names = new Map<string, string | null>();
    for (const album of albums) for (const {user} of album.albumUsers) names.set(user.id, user.name);
    const assets = new Map<string, SyncAsset>(), links: [string,string][] = [], viaSeeded = new Set<string>();
    for (const a of albums) {
      if (excluded.has(a.id)) continue;
      for await (const asset of client.searchAlbum(a.id)) {
        if (asset.isTrashed || asset.isOffline || asset.type !== 'IMAGE') continue;
        links.push([a.id, asset.id]);
        if (seeded.has(a.id)) viaSeeded.add(asset.id);
        if (assets.has(asset.id)) continue;
        if (!names.has(asset.ownerId)) {
          const name = await client.user(asset.ownerId).then(u => u.name).catch(e => { if (e instanceof ImmichError && e.status === 404) return null; throw e; });
          names.set(asset.ownerId, name);
        }
        for (const p of asset.people ?? []) people.set(p.id, p);
        assets.set(asset.id, {asset, uploaderName: names.get(asset.ownerId) ?? null});
      }
    }
    const baselines = new Map<string, S['ActivityResponseDto'][]>();
    for (const a of albums) {
      if (a.isActivityEnabled && !excluded.has(a.id) && !db.get('SELECT 1 FROM activity_seen WHERE frame_id=? AND album_id=? AND id=?', id, a.id, 'baseline')) {
        baselines.set(a.id, await client.activities(a.id));
      }
    }
    const now = this.now(), initial = frame.synced_at === null, added = new Map<string | null, number>();
    const result = db.transaction(() => {
      if (db.frame(id)?.generation !== frame.generation) throw new ApiError(409, 'frame_changed');
      db.run('UPDATE frame_albums SET visible=0 WHERE frame_id=?', id);
      for (const a of albums) db.run(`INSERT INTO frame_albums(frame_id,id,name,activity_enabled,description,updated_at,discovered_at) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(frame_id,id) DO UPDATE SET name=excluded.name, activity_enabled=excluded.activity_enabled,
        description=excluded.description, updated_at=excluded.updated_at, visible=1, discovered_at=COALESCE(frame_albums.discovered_at,excluded.discovered_at)`,
        id, a.id, a.albumName, Number(a.isActivityEnabled), a.description ?? '', albumUpdatedAt(a), initial ? 0 : now);
      for (const a of albums) if (!excluded.has(a.id)) db.run('UPDATE frame_albums SET seeded_at=COALESCE(seeded_at,?) WHERE frame_id=? AND id=?', now, id, a.id);
      db.run('DELETE FROM album_assets WHERE frame_id=?', id);
      db.run('UPDATE assets SET gone_at=? WHERE frame_id=? AND gone_at IS NULL', now, id);
      for (const {asset, uploaderName} of assets.values()) {
        // Old photos arriving with a never-synced album join as library, not as "new" (decision 0016).
        const uploaded = Date.parse(asset.createdAt ?? '');
        const old = initial || (!viaSeeded.has(asset.id) && !(uploaded > now - DISCOVERY_NEW_MS));
        const result = db.run('INSERT OR IGNORE INTO assets(frame_id,id,first_seen_at,initial_import,data,uploader_name) VALUES(?,?,?,?,?,?)',
          id, asset.id, now, Number(old), JSON.stringify(asset), uploaderName);
        if (!result.changes) db.run('UPDATE assets SET gone_at=NULL,data=?,uploader_name=? WHERE frame_id=? AND id=?', JSON.stringify(asset), uploaderName, id, asset.id);
        else if (!old) added.set(uploaderName, (added.get(uploaderName) ?? 0) + 1);
      }
      for (const [albumId, assetId] of links) db.run('INSERT OR IGNORE INTO album_assets VALUES(?,?,?)', id, albumId, assetId);
      db.run('DELETE FROM people WHERE frame_id=?', id);
      for (const p of people.values()) db.run('INSERT INTO people VALUES(?,?,?,?)', id, p.id, nameOf(p.name), p.birthDate);
      for (const [albumId, items] of baselines) {
        const baseline = db.run('INSERT OR IGNORE INTO activity_seen VALUES(?,?,?)', id, albumId, 'baseline');
        if (baseline.changes) for (const item of items) {
          db.run('INSERT OR IGNORE INTO activity_seen VALUES(?,?,?)', id, albumId, item.id);
          // existing activity is history, never unread
          this.recordNotification(frame, albumId, item, true);
        }
        this.mirrorLikes(id, albumId, items);
      }
      const counts = {assets: assets.size, added: [...added.values()].reduce((a,b) => a+b,0)};
      db.run('UPDATE frames SET synced_at=?,sync_finished_at=?,sync_result=?,sync_error=NULL WHERE id=?', now,now,JSON.stringify(counts),id);
      db.run('DELETE FROM shown WHERE frame_id=? AND at<?', id, now - 7 * 86_400_000);
      db.run(`DELETE FROM activity_seen WHERE frame_id=? AND album_id IN (SELECT id FROM frame_albums fa WHERE frame_id=? AND (NOT ${included('fa')} OR activity_enabled=0))`, id, id);
      db.run(`DELETE FROM likes WHERE frame_id=? AND album_id IN (SELECT id FROM frame_albums fa WHERE frame_id=? AND (NOT ${included('fa')} OR activity_enabled=0))`, id, id);
      return counts;
    });
    for (const [uploaderName, count] of added) this.publish(id, {type:'new_photos', count, uploaderName});
    return result;
  }
  poll(id: string) {
    let job = this.polls.get(id);
    if (!job) { job = this.doPoll(id).finally(() => this.polls.delete(id)); this.polls.set(id, job); }
    return job;
  }
  private async doPoll(id: string) {
    const db = this.store, f = db.frame(id);
    if (!f || (!f.credential_id && !f.api_key_enc)) return;
    for (const a of db.includedAlbums(id)) {
      if (!a.activity_enabled) continue;
      const items = await this.client(f).activities(a.id);
      const current = db.frame(id);
      const album = db.includedAlbums(id).find(x => x.id === a.id);
      if (!current || current.generation !== f.generation || !album || !album.activity_enabled) return;
      const changed = db.transaction(() => {
        let changed = false;
        const seeded = db.get('SELECT 1 FROM activity_seen WHERE frame_id=? AND album_id=? AND id=?', id, a.id, 'baseline');
        for (const item of items) {
          const result = db.run('INSERT OR IGNORE INTO activity_seen VALUES(?,?,?)', id, a.id, item.id);
          if (result.changes && this.recordNotification(current, a.id, item, !seeded)) changed ||= !!seeded;
          if (!seeded || !result.changes || item.user.id === current.immich_user_id) continue;
          const asset = item.assetId ? db.photo(id, item.assetId) : null;
          if (item.assetId && !asset) continue;
          this.publish(id, {type:'activity', activity: toActivity(current, a.id, item), asset: asset ? {id: asset.id, src: photoSrc(current, asset.id)} : null});
        }
        const activeIds = new Set(items.map(item => item.id));
        for (const {id: activityId} of db.all<{id:string}>('SELECT id FROM activity_seen WHERE frame_id=? AND album_id=? AND id<>?', id, a.id, 'baseline')) {
          if (!activeIds.has(activityId)) db.run('DELETE FROM activity_seen WHERE frame_id=? AND album_id=? AND id=?', id, a.id, activityId);
        }
        // a like that was taken back (or a deleted comment) is no longer news
        for (const {id: gone} of db.all<{id:string}>('SELECT id FROM notifications WHERE frame_id=? AND album_id=?', id, a.id)) {
          if (!activeIds.has(gone)) changed = db.run('DELETE FROM notifications WHERE frame_id=? AND id=?', id, gone).changes > 0 || changed;
        }
        db.run('INSERT OR IGNORE INTO activity_seen VALUES(?,?,?)', id, a.id, 'baseline');
        this.mirrorLikes(id, a.id, items);
        return changed;
      });
      if (changed) this.publishNotifications(id);
    }
  }
  /**
   * Store a like/comment by someone else on one of the frame's photos. `initial` marks history imported
   * with an album's activity baseline: listed, never unread. Returns true when a row was added.
   */
  private recordNotification(f: Frame, albumId: string, item: S['ActivityResponseDto'], initial: boolean) {
    if (item.user.id === f.immich_user_id || !item.assetId || (item.type !== 'like' && item.type !== 'comment')) return false;
    if (!this.store.photo(f.id, item.assetId)) return false;
    return this.store.run(`INSERT OR IGNORE INTO notifications(frame_id,id,album_id,asset_id,type,comment,user_id,user_name,created_at,initial)
      VALUES(?,?,?,?,?,?,?,?,?,?)`, f.id, item.id, albumId, item.assetId, item.type, item.comment ?? null, item.user.id, nameOf(item.user.name), item.createdAt, Number(initial)).changes > 0;
  }
  /** Replace the album's like mirror (everyone's likes, the frame user's too) with what Immich returned. */
  private mirrorLikes(frameId: string, albumId: string, items: S['ActivityResponseDto'][]) {
    this.store.run('DELETE FROM likes WHERE frame_id=? AND album_id=?', frameId, albumId);
    for (const item of items) this.recordLike(frameId, albumId, item);
  }
  /** Mirror one like (also right after the frame itself likes a photo, ahead of the next poll). */
  recordLike(frameId: string, albumId: string, item: S['ActivityResponseDto']) {
    if (item.type !== 'like' || !item.assetId) return;
    this.store.run('INSERT OR IGNORE INTO likes(frame_id,album_id,id,asset_id,user_id,user_name,created_at) VALUES(?,?,?,?,?,?,?)',
      frameId, albumId, item.id, item.assetId, item.user.id, nameOf(item.user.name), item.createdAt);
  }
  publishNotifications(frameId: string) {
    const {unread, latest} = this.store.notificationCounts(frameId);
    this.publish(frameId, {type:'notifications', unread, latestSeq: latest});
  }
  notifications(f: Frame, limit: number): NotificationList {
    const now = this.now(), seen = this.store.frame(f.id)?.notifications_seen ?? f.notifications_seen;
    const rows = limit ? this.store.all<{seq:number; id:string; asset_id:string; type:'like'|'comment'; comment:string|null; user_id:string; user_name:string; created_at:string; initial:number}>(
      `SELECT n.* FROM notifications n WHERE n.frame_id=? AND ${Store.eligibleNotification} ORDER BY n.seq DESC LIMIT ?`, f.id, limit) : [];
    const items: FrameNotification[] = [];
    for (const n of rows) {
      const row = this.store.photo(f.id, n.asset_id);
      if (!row) continue;
      items.push({seq:n.seq, id:n.id, type:n.type, comment:n.comment, createdAt:n.created_at, user:{id:n.user_id, name:n.user_name},
        photo:toOverviewPhoto(f, row, now), unread:!n.initial && n.seq > seen});
    }
    const {unread, latest} = this.store.notificationCounts(f.id);
    return {items, unread, latestSeq: latest};
  }
  markSeen(f: Frame, upTo: number) {
    const changed = this.store.run(`UPDATE frames SET notifications_seen=max(notifications_seen, min(?, (SELECT coalesce(max(seq),0) FROM notifications WHERE frame_id=?)))
      WHERE id=? AND display_token=?`, upTo, f.id, f.id, f.display_token).changes;
    if (changed) this.publishNotifications(f.id);
  }
  /** Newest shares first: photos added after the first sync by first-seen time, then the initial import by upload time. */
  recent(f: Frame, limit: number): RecentPage {
    const now = this.now();
    const rows = this.store.assets(f.id).map(row => ({row, x: JSON.parse(row.data) as S['AssetResponseDto']}));
    const at = ({row, x}: (typeof rows)[number]) => row.initial_import ? Date.parse(x.createdAt ?? '') || 0 : row.first_seen_at;
    rows.sort((a, b) => (a.row.initial_import - b.row.initial_import) || at(b) - at(a) || a.row.id.localeCompare(b.row.id));
    return {photos: rows.slice(0, limit).map(({row, x}) => toOverviewPhoto(f, row, now, x))};
  }
  /** Photos by taken date, newest first, undated last; keyset-paginated with an opaque cursor. */
  timeline(f: Frame, limit: number, cursor?: string, year?: number, only?: ReadonlySet<string>): TimelinePage {
    const now = this.now();
    const rows = this.store.assets(f.id).filter(row => !only || only.has(row.id)).map(row => { const x = JSON.parse(row.data) as S['AssetResponseDto']; return {row, x, key: takenOf(x)?.slice(0, 19) ?? ''}; });
    rows.sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : a.row.id.localeCompare(b.row.id)));
    let start = 0;
    if (cursor !== undefined) {
      const c = decodeCursor(cursor);
      if (!c) throw new ApiError(400, 'invalid_cursor');
      const [key, id] = c;
      start = rows.findIndex(r => r.key < key || (r.key === key && r.row.id.localeCompare(id) > 0));
      if (start < 0) start = rows.length;
    } else if (year !== undefined) {
      const prefix = String(year).padStart(4, '0');
      start = rows.findIndex(r => r.key !== '' && r.key.slice(0, 4) <= prefix);
      if (start < 0) start = rows.length;
    }
    const page = rows.slice(start, start + limit), last = page[page.length - 1];
    const result: TimelinePage = {photos: page.map(({row, x}) => toOverviewPhoto(f, row, now, x)),
      nextCursor: last && start + limit < rows.length ? encodeCursor(last.key, last.row.id) : null};
    if (cursor === undefined) {
      const years = new Map<number | null, number>();
      for (const r of rows) { const y = r.key ? Number(r.key.slice(0, 4)) : null; years.set(y, (years.get(y) ?? 0) + 1); }
      result.years = [...years].map(([y, count]) => ({year: y, count}));
    }
    return result;
  }
  private buildProgramme(f: Frame, count: number, now: number, history?: NonNullable<ReturnType<typeof this.pageHistory.get>>, after?: string): ProgrammePage {
    const zone = settingsOf(f).timeZone;
    const albums = new Map(this.store.includedAlbums(f.id).map(a => [a.id,{
      id:a.id, name:a.name, description:a.description, updatedAt:a.updated_at, theme:a.theme,
    }]));
    const memberships = new Map<string, CollectionAlbum[]>();
    for (const {asset_id,album_id} of this.store.memberships(f.id)) {
      const list = memberships.get(asset_id) ?? [];
      list.push(albums.get(album_id)!); memberships.set(asset_id,list);
    }
    const photos = this.store.assets(f.id).map(row => {
      const x = JSON.parse(row.data) as S['AssetResponseDto'];
      const photo = toPhoto(f, row, now, x);
      const latitude = x.exifInfo?.latitude, longitude = x.exifInfo?.longitude;
      const exif = x.exifInfo, model = exif?.model?.trim().toLowerCase();
      // Use real capture metadata, not an upload timestamp. Scope a camera model to its owner.
      const original = exif?.dateTimeOriginal;
      const time = original ? Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/i.test(original) ? original : `${original}Z`)
        : photo.takenAt ? Date.parse(`${photo.takenAt}Z`) : NaN;
      const capture = {duplicateId:x.duplicateId, stackId:x.stack?.id, time,
        device: model && x.ownerId ? JSON.stringify([x.ownerId, exif?.make?.trim().toLowerCase() ?? "", model]) : undefined};
      return {photo, capture, theme: row.theme, favorite: x.isFavorite, albums: memberships.get(x.id),
        gps: typeof latitude === 'number' && typeof longitude === 'number' ? {latitude,longitude} : undefined};
    });
    const reported = this.store.all<{asset_id:string}>('SELECT asset_id FROM shown WHERE frame_id=? AND at BETWEEN ? AND ? GROUP BY asset_id ORDER BY max(at) DESC,max(id) DESC LIMIT ?',
      f.id, now - 7 * 86_400_000, now, RECENT_SHOWN).map(x => x.asset_id);
    const birthdays = this.store.all<Birthday>('SELECT id,name,date FROM birthdays WHERE frame_id=?',f.id);
    const cursor = after ? history?.get(after) : undefined;
    const queued = cursor?.generation === f.generation ? cursor : undefined;
    const recent = [...new Set([...(queued?.recent ?? []), ...reported])].slice(0, RECENT_SHOWN);
    let prev = recent;
    const page = schedule(photos, {now, zone, seed: `${f.id}:${f.generation}:${localClock(now, zone).day}`, count, after, recent, state:queued?.state,
      birthdays, vintageBeforeYear:this.config.vintageBeforeYear, includedAlbumCount:albums.size,
      onChapter: history ? (chapter,state) => {
        prev = [...new Set([...chapter.photos.map(p => p.id), ...prev])].slice(0, RECENT_SHOWN);
        const {kind,title} = chapter.info;
        history.set(chapter.id,{recent:prev,state,generation:f.generation,chapter:{kind,title}});
      } : undefined});
    if (history) while (history.size > 120) history.delete(history.keys().next().value!);
    return page;
  }
  programme(f: Frame, count: number, after?: string): ProgrammePage {
    let history = this.pageHistory.get(f.id);
    if (!history) { history = new Map(); this.pageHistory.set(f.id, history); }
    return this.buildProgramme(f,count,this.now(),history,after);
  }
  programmeChapter(frameId: string, id: string) {
    return this.pageHistory.get(frameId)?.get(id)?.chapter;
  }
  previewProgramme(f: Frame, count: number, now: number): ProgrammePage {
    return this.buildProgramme(f,count,now);
  }
}
