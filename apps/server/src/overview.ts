import type { components } from '@frame/immich-types';
import type { AlbumList, AlbumPage, HistoryItem, HistoryPage, LikedPage, LikedPerson, LikedPhoto, LikedSort, OverviewAlbum } from '@frame/shared';
import { Store, included } from './db.js';
import type { Frame } from './db.js';
import { ApiError, decodeCursor, encodeCursor, photoSrc, takenOf, toOverviewPhoto, type AssetRow, type FrameService } from './service.js';

type S = components['schemas'];

/**
 * Overview v2 (decision 0020): albums, likes and a history of likes, comments and new shares. Everything
 * is computed from the frame's local library cache (assets, album memberships, the notifications table and
 * the `likes` mirror kept by the activity poller): no request here goes to Immich.
 */
type Row = {row: AssetRow; x: S['AssetResponseDto']};

const parsed = (rows: AssetRow[]) => new Map<string, Row>(rows.map(row => [row.id, {row, x: JSON.parse(row.data) as S['AssetResponseDto']}]));

function cover(f: Frame, r: Row) {
  return {id: r.row.id, thumb: `${photoSrc(f, r.row.id)}?size=thumb`, thumbhash: r.x.thumbhash ?? null, width: r.x.width ?? 1, height: r.x.height ?? 1};
}

/** Included albums with at least one eligible photo, by name; cover = newest taken photo. */
function albumCards(service: FrameService, f: Frame, onlyId?: string): OverviewAlbum[] {
  const db = service.store, assets = parsed(db.assets(f.id));
  const members = new Map<string, Row[]>();
  for (const {asset_id, album_id} of db.memberships(f.id)) {
    if (onlyId !== undefined && album_id !== onlyId) continue;
    const r = assets.get(asset_id);
    if (!r) continue;
    const list = members.get(album_id) ?? [];
    list.push(r); members.set(album_id, list);
  }
  const key = (r: Row) => takenOf(r.x)?.slice(0, 19) ?? '';
  const out: OverviewAlbum[] = [];
  for (const a of db.includedAlbums(f.id)) {
    const list = members.get(a.id);
    if (!list?.length) continue;
    let best = list[0]!, shared = 0;
    for (const r of list) {
      const k = key(r), b = key(best);
      if (k > b || (k === b && r.row.id < best.row.id)) best = r;
      if (!r.row.initial_import) shared = Math.max(shared, r.row.first_seen_at);
    }
    out.push({id: a.id, name: a.name, count: list.length, cover: cover(f, best), latestSharedAt: shared ? new Date(shared).toISOString() : null});
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'nn') || a.id.localeCompare(b.id));
}

export function albums(service: FrameService, f: Frame): AlbumList {
  return {albums: albumCards(service, f)};
}

export function albumPage(service: FrameService, f: Frame, albumId: string, limit: number, cursor?: string): AlbumPage {
  const db = service.store;
  if (!db.includedAlbums(f.id).some(a => a.id === albumId)) throw new ApiError(404, 'unknown_album');
  const only = new Set(db.memberships(f.id).filter(m => m.album_id === albumId).map(m => m.asset_id));
  const page = service.timeline(f, limit, cursor, undefined, only);
  const result: AlbumPage = {photos: page.photos, nextCursor: page.nextCursor};
  if (cursor === undefined) {
    const album = albumCards(service, f, albumId)[0];
    if (!album) throw new ApiError(404, 'unknown_album');
    result.album = album;
  }
  return result;
}

type LikeRow = {asset_id: string; user_id: string; user_name: string; created_at: string};
const ms = (iso: string) => Date.parse(iso) || 0;

/** Likes on eligible photos, from activity-enabled included albums (one per user and photo, newest kept). */
function likesByAsset(service: FrameService, f: Frame, assets: Map<string, Row>) {
  const rows = service.store.all<LikeRow>(`SELECT l.asset_id,l.user_id,l.user_name,l.created_at FROM likes l
    JOIN frame_albums fa ON fa.frame_id=l.frame_id AND fa.id=l.album_id
    WHERE l.frame_id=? AND fa.activity_enabled=1 AND ${included('fa')}`, f.id);
  const byAsset = new Map<string, Map<string, LikeRow>>();
  for (const l of rows) {
    if (!assets.has(l.asset_id)) continue;
    const users = byAsset.get(l.asset_id) ?? new Map<string, LikeRow>();
    const old = users.get(l.user_id);
    if (!old || ms(l.created_at) > ms(old.created_at)) users.set(l.user_id, l);
    byAsset.set(l.asset_id, users);
  }
  return byAsset;
}

export function liked(service: FrameService, f: Frame, who: string, sort: LikedSort, limit: number, cursor?: string): LikedPage {
  const now = service.now(), me = f.immich_user_id ?? '';
  const assets = parsed(service.store.assets(f.id)), byAsset = likesByAsset(service, f, assets);
  const people = new Map<string, LikedPerson>();
  type Item = {id: string; likes: number; at: number; users: LikeRow[]};
  const items: Item[] = [];
  for (const [assetId, users] of byAsset) {
    const list = [...users.values()].sort((a, b) => ms(b.created_at) - ms(a.created_at) || a.user_id.localeCompare(b.user_id));
    for (const l of list) {
      const p = people.get(l.user_id) ?? {id: l.user_id, name: l.user_name, count: 0, isMine: l.user_id === me};
      p.count++; people.set(l.user_id, p);
    }
    const match = who === 'all' ? list : list.filter(l => l.user_id === (who === 'mine' ? me : who));
    if (!match.length) continue;
    items.push({id: assetId, likes: list.length, at: ms(match[0]!.created_at), users: list});
  }
  const cmp = (a: {id: string; likes: number; at: number}, b: {id: string; likes: number; at: number}) =>
    (sort === 'most' ? b.likes - a.likes : 0) || b.at - a.at || a.id.localeCompare(b.id);
  items.sort(cmp);
  let start = 0;
  if (cursor !== undefined) {
    const c = decodeCursor(cursor), m = c && /^(\d{1,6}):(\d{1,15})$/.exec(c[0]);
    if (!c || !m) throw new ApiError(400, 'invalid_cursor');
    const pivot = {id: c[1], likes: Number(m[1]), at: Number(m[2])};
    start = items.findIndex(i => cmp(i, pivot) > 0);
    if (start < 0) start = items.length;
  }
  const page = items.slice(start, start + limit), last = page[page.length - 1];
  const photos: LikedPhoto[] = page.map(i => {
    const r = assets.get(i.id)!;
    return {...toOverviewPhoto(f, r.row, now, r.x), likes: i.likes, likedAt: new Date(i.at).toISOString(),
      likedBy: i.users.slice(0, 4).map(u => ({id: u.user_id, name: u.user_name, isMine: u.user_id === me}))};
  });
  const result: LikedPage = {photos, nextCursor: last && start + limit < items.length ? encodeCursor(`${last.likes}:${last.at}`, last.id) : null};
  if (cursor === undefined) {
    result.people = [...people.values()].sort((a, b) => Number(b.isMine) - Number(a.isMine) || b.count - a.count || a.name.localeCompare(b.name, 'nn') || a.id.localeCompare(b.id));
  }
  return result;
}

/** How far back the history looks: the newest notifications and share batches (bounded work per request). */
const HISTORY_NOTES = 500, HISTORY_SHARES = 200;

export function history(service: FrameService, f: Frame, limit: number, cursor?: string): HistoryPage {
  const db = service.store, now = service.now(), seen = db.frame(f.id)?.notifications_seen ?? f.notifications_seen;
  const rows = db.assets(f.id), assets = parsed(rows);
  const items: (HistoryItem & {at: number})[] = [];
  const notes = db.all<{seq: number; id: string; asset_id: string; type: 'like' | 'comment'; comment: string | null; user_id: string; user_name: string; created_at: string; initial: number}>(
    `SELECT n.* FROM notifications n WHERE n.frame_id=? AND ${Store.eligibleNotification} ORDER BY n.seq DESC LIMIT ?`, f.id, HISTORY_NOTES);
  for (const n of notes) {
    const r = assets.get(n.asset_id);
    if (!r) continue;
    items.push({kind: n.type, seq: n.seq, id: n.id, comment: n.comment, createdAt: n.created_at, user: {id: n.user_id, name: n.user_name},
      photo: toOverviewPhoto(f, r.row, now, r.x), unread: !n.initial && n.seq > seen, at: ms(n.created_at)});
  }
  // a batch = photos one person shared that the same sync picked up (the initial import is not news)
  const batches = new Map<string, Row[]>();
  for (const r of assets.values()) {
    if (r.row.initial_import) continue;
    const k = `${r.row.first_seen_at}:${r.x.ownerId ?? ''}`;
    const list = batches.get(k) ?? [];
    list.push(r); batches.set(k, list);
  }
  const newest = [...batches.entries()].sort((a, b) => b[1][0]!.row.first_seen_at - a[1][0]!.row.first_seen_at || a[0].localeCompare(b[0])).slice(0, HISTORY_SHARES);
  for (const [k, list] of newest) {
    list.sort((a, b) => (Date.parse(b.x.createdAt ?? '') || 0) - (Date.parse(a.x.createdAt ?? '') || 0) || a.row.id.localeCompare(b.row.id));
    const first = list[0]!, at = first.row.first_seen_at, albums = new Set(list.map(r => r.row.album_id));
    items.push({kind: 'share', id: `share:${k}`, createdAt: new Date(at).toISOString(),
      user: first.row.uploader_name ? {id: first.x.ownerId, name: first.row.uploader_name} : null, count: list.length,
      albumName: albums.size === 1 ? first.row.album_name : null, photos: list.slice(0, 4).map(r => toOverviewPhoto(f, r.row, now, r.x)), at});
  }
  const cmp = (a: {at: number; id: string}, b: {at: number; id: string}) => b.at - a.at || a.id.localeCompare(b.id);
  items.sort(cmp);
  let start = 0;
  if (cursor !== undefined) {
    const c = decodeCursor(cursor);
    if (!c || !/^\d{1,15}$/.test(c[0])) throw new ApiError(400, 'invalid_cursor');
    const pivot = {at: Number(c[0]), id: c[1]};
    start = items.findIndex(i => cmp(i, pivot) > 0);
    if (start < 0) start = items.length;
  }
  const page = items.slice(start, start + limit), last = page[page.length - 1];
  return {items: page.map(({at: _, ...item}) => item as HistoryItem), nextCursor: last && start + limit < items.length ? encodeCursor(String(last.at), last.id) : null};
}

