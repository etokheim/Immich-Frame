import { randomUUID } from 'node:crypto';
import { readFile, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import { Hono } from 'hono';
import type { components } from '@frame/immich-types';

type S = components['schemas'];
const assetsDir = new URL('../../../design/sketches/assets/', import.meta.url);
const fixtures: {src: string; taken: string; width: number; height: number; people: boolean}[] = JSON.parse(
  readFileSync(new URL('fixture.js', assetsDir), 'utf8').replace(/^window\.FIXTURE_PHOTOS\s*=\s*|;\s*$/g, ''),
);
const fixed = '2026-12-14T08:00:00.000Z';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const MARIT = uuid(1), FRAME_USER = uuid(2), ALBUM = uuid(3), SECOND_ALBUM = uuid(4);
/** Other family members in shared albums (they like and comment, never own albums). */
export const OLA = uuid(12), KARI = uuid(13);
export const CHRISTMAS_ALBUM = uuid(8), MAY_ALBUM = uuid(9), TRIP_ALBUM = uuid(10), BIRTHDAY_ALBUM = uuid(11);
export const assetId = (index: number) => uuid(100 + index);
export const PRIVATE_ALBUM = uuid(7);
export const LIMITED_KEY = 'fake-limited-key';
export const FRAME_KEY = 'fake-frame-key', OWNER_KEY = 'fake-owner-key';
export const PERMISSIONS = ['user.read', 'album.read', 'asset.read', 'asset.view', 'activity.read', 'activity.create', 'activity.delete', 'person.read'];
const user = (id: string, name: string): S['UserResponseDto'] => ({ id, name, email: `${id}@example.invalid`, profileImagePath: '', avatarColor: 'primary', profileChangedAt: fixed });
const marit = user(MARIT, 'Marit'), frame = user(FRAME_USER, 'Bileteramme');
const users = new Map([[MARIT, marit], [FRAME_USER, frame], [OLA, user(OLA, 'Ola')], [KARI, user(KARI, 'Kari')]]);
/**
 * Live photos: a landscape clip, a portrait one stored sideways with a rotation matrix (both HEVC + AAC in MOV with the
 * moov atom last, see make-clips.sh), and a broken one (the landscape clip cut in half, so it has no moov atom).
 */
export const LIVE_LANDSCAPE = assetId(7), LIVE_PORTRAIT = assetId(6), LIVE_CORRUPT = assetId(38);
export const videoId = (still: string) => still.replace(/^0{8}/, '00000001');
const clipFile = (name: string) => readFileSync(new URL(`../clips/${name}`, import.meta.url));
const landscapeClip = clipFile('landscape.mov');
const clips = new Map([
  {still: LIVE_LANDSCAPE, bytes: landscapeClip}, {still: LIVE_PORTRAIT, bytes: clipFile('portrait.mov')},
  {still: LIVE_CORRUPT, bytes: landscapeClip.subarray(0, landscapeClip.length >> 1)},
].map(clip => [videoId(clip.still), clip]));
const jpg = promisify(readFile);
const indices = (start: number, end: number) => Array.from({length:end-start},(_,i) => start+i);
const december = indices(8,14), may = indices(14,20), trip = indices(20,28), vintage = indices(28,34);
const seedMetadata = (i: number, fallback: string) => ({
  taken: december.includes(i) ? (i === 13 ? '2020-01-02T12:00:00' : `2019-12-${20+i-8}T12:00:00`) :
    may.includes(i) ? `${2004+i}-05-${i === 19 ? 16 : 17}T12:00:00` :
    trip.includes(i) ? `2022-07-${10+i-20}T12:00:00` : vintage.includes(i) ? `${1960+i-28}-07-01T12:00:00` : fallback,
  city: trip.includes(i) ? 'Bergen' : 'Oslo',
  longitude: trip.includes(i) ? 5.32 : 10.75,
  latitude: trip.includes(i) ? 60.39 : 59.91,
});
type Album = { id: string; name: string; assets: Set<string>; enabled: boolean; shared: boolean; description?: string; updatedAt?: string };
type Activity = S['ActivityResponseDto'] & { albumId: string };
type Identity = { id: string; permissions: readonly string[] };

/** Photo descriptions (Immich exifInfo.description) for the first fixture photos. */
const DESCRIPTIONS: Record<number, string> = { 0: 'Bollebaking på kjøkenet', 1: 'Endeleg snø!', 2: 'Fjelltur over fjorden', 3: 'Lesestund før leggetid', 4: 'Bursdag i hagen', 7: 'Pynta i bunad' };

export function createFakeImmich(options: {admin?: boolean} = {}) {
  const app = new Hono();
  const keys = new Map<string, Identity>([[FRAME_KEY, {id: FRAME_USER, permissions: PERMISSIONS}], [OWNER_KEY, {id: MARIT, permissions: PERMISSIONS}], [LIMITED_KEY, {id: FRAME_USER, permissions: PERMISSIONS.filter(p => !['asset.read','activity.delete','person.read'].includes(p))}]]);
  const albums = new Map<string, Album>();
  const activity = new Map<string, Activity>();
  const photos = new Map<string, S['AssetResponseDto']>(fixtures.map((f, i) => {
    const {taken, city, latitude, longitude} = seedMetadata(i,f.taken);
    return [assetId(i), {
      id: assetId(i), type: 'IMAGE', thumbhash: null, localDateTime: taken + '.000Z', duration: null,
      livePhotoVideoId: clips.has(videoId(assetId(i))) ? videoId(assetId(i)) : null,
      hasMetadata: true, width: f.width, height: f.height, createdAt: fixed, ownerId: MARIT,
      originalPath: `upload/${basename(f.src)}`, originalFileName: basename(f.src), originalMimeType: 'image/jpeg',
      fileCreatedAt: taken + '.000Z', fileModifiedAt: fixed, updatedAt: fixed, isFavorite: false, isArchived: false,
      isTrashed: false, isOffline: false, visibility: 'timeline', checksum: Buffer.from(assetId(i)).toString('base64'), isEdited: false,
      exifInfo: { dateTimeOriginal: taken + '.000Z', exifImageWidth: f.width, exifImageHeight: f.height, make: null, model: null, fileSizeInByte: null, orientation: null, modifyDate: null, timeZone: null, lensModel: null, fNumber: null, focalLength: null, iso: null, exposureTime: null, latitude, longitude, city, state: null, country: 'Noreg', description: DESCRIPTIONS[i] ?? null, projectionType: null, rating: null },
      people: f.people ? [{ id: uuid(5), name: 'Sigrid', birthDate: '2015-12-16', thumbnailPath: '', isHidden: false, otherPeople: [], sharedBy: [], sharedWith: [] }] : [],
    }];
  }));
  const reset = () => {
    albums.clear(); activity.clear();
    albums.set(ALBUM, { id: ALBUM, name: 'Familiebilete', assets: new Set([...photos.keys()].slice(0, 40)), enabled: true, shared: true });
    albums.set(SECOND_ALBUM, { id: SECOND_ALBUM, name: 'På tur', assets: new Set([...photos.keys()].slice(39, 57)), enabled: false, shared: true });
    albums.set(PRIVATE_ALBUM, { id: PRIVATE_ALBUM, name: 'Privat', assets: new Set([assetId(62)]), enabled: true, shared: false });
    for (const item of [
      {id:CHRISTMAS_ALBUM,name:'Jul 2019',description:'Julefeiring heime\nFleire minne',updatedAt:'2026-12-15T08:00:00Z',members:december},
      {id:MAY_ALBUM,name:'17. mai',description:'Tog og flagg',members:may},
      {id:TRIP_ALBUM,name:'Sommar i Bergen',description:'Frå Bryggen til Fløyen',members:trip},
      {id:BIRTHDAY_ALBUM,name:'Feiring i hagen',description:'Sigrid saman med familien',members:[4,34,35,36]},
    ]) {
      const {members,...album} = item;
      albums.set(album.id,{...album,assets:new Set(members.map(assetId)),enabled:true,shared:true});
    }
  };
  reset();
  const dto = (album: Album): S['AlbumResponseDto'] => ({ id: album.id, albumName: album.name, description: album.description ?? '', createdAt: fixed, updatedAt: album.updatedAt ?? fixed,
    albumThumbnailAssetId: album.assets.values().next().value ?? null, shared: album.shared, albumUsers: [{user: marit, role: 'owner'}, ...(album.shared ? [{user: frame, role: 'viewer' as const}] : [])],
    hasSharedLink: false, assetCount: album.assets.size, isActivityEnabled: album.enabled, isPinned: false });
  const member = (a: Album, id: string) => id === MARIT || ((id === FRAME_USER || id === OLA || id === KARI) && a.shared);
  const visible = (id: string, who: Identity) => who.id === MARIT || [...albums.values()].some(a => member(a, who.id) && a.assets.has(id));
  const strip = ({albumId: _, ...row}: Activity): S['ActivityResponseDto'] => row;
  function create(body: S['ActivityCreateDto'], actor: S['UserResponseDto']): Activity | null {
    const a = albums.get(body.albumId);
    if (!a || !member(a, actor.id) || !a.enabled || (body.assetId && !a.assets.has(body.assetId))) return null;
    if (body.type === 'like') {
      const existing = [...activity.values()].find(row => row.type === 'like' && row.assetId === (body.assetId ?? null) && row.albumId === body.albumId && row.user.id === actor.id);
      if (existing) return existing;
    }
    const row = {id: randomUUID(), albumId: a.id, assetId: body.assetId ?? null, type: body.type, comment: body.type === 'comment' ? body.comment ?? null : null, createdAt: new Date().toISOString(), user: actor};
    activity.set(row.id, row);
    return row;
  }
  const auth = (permission?: string) => async (c: import('hono').Context, next: import('hono').Next) => {
    const who = keys.get(c.req.header('x-api-key') ?? '');
    if (!who) return c.json({message: 'Invalid API key', statusCode: 401, error: 'Unauthorized'}, 401);
    if (permission && !who.permissions.includes(permission)) return c.json({message: `Missing required permission: ${permission}`, statusCode: 403, error: 'Forbidden'}, 403);
    c.set('who', who); await next();
  };
  const who = (c: import('hono').Context): Identity => c.get('who');
  app.get('/api/server/version', c => c.json({major: 4, minor: 0, patch: 1, prerelease: null, featureLevel: 5} satisfies S['ServerVersionResponseDto']));
  app.get('/api/users/me', auth('user.read'), c => c.json({ ...users.get(who(c).id)!, clusterGroupId: uuid(6), storageLabel: null, shouldChangePassword: false,
    isAdmin: false, createdAt: fixed, deletedAt: null, updatedAt: fixed, oauthId: '', quotaSizeInBytes: null, quotaUsageInBytes: 0, status: 'active', license: null } satisfies S['UserAdminResponseDto']));
  app.get('/api/users/:id', auth('user.read'), c => { const u = users.get(c.req.param('id')!); return u ? c.json(u) : c.json({message: 'User not found'}, 404); });
  app.get('/api/albums', auth('album.read'), c => {
    const q = c.req.query();
    return c.json([...albums.values()].filter(a => member(a, who(c).id) && (q.isOwned === undefined || (who(c).id === MARIT) === (q.isOwned === 'true')) && (q.isShared === undefined || a.shared === (q.isShared === 'true')) && (!q.id || q.id === a.id) && (!q.name || q.name === a.name) && (!q.assetId || a.assets.has(q.assetId))).map(dto));
  });
  app.get('/api/albums/:id', auth('album.read'), c => { const a = albums.get(c.req.param('id')!); return a && member(a, who(c).id) ? c.json(dto(a)) : c.json({message: 'Album not found'}, 404); });
  app.post('/api/search/metadata', auth('asset.read'), async c => {
    const b = await c.req.json<S['MetadataSearchDto']>();
    const size = b.size ?? 250, page = b.cursor === undefined ? b.page ?? 1 : Number(b.cursor);
    if (!Number.isInteger(size) || size < 1 || size > 1000 || !Number.isInteger(page) || page < 1) return c.json({message: 'Invalid pagination'}, 400);
    if (b.albumIds?.some(id => { const a = albums.get(id); return !a || !member(a, who(c).id); })) return c.json({message: 'Album not found'}, 404);
    const all = [...photos.values()].filter(x => (!b.type || x.type === b.type) && (b.albumIds ? b.albumIds.some(id => albums.get(id)?.assets.has(x.id)) : x.ownerId === who(c).id));
    const items = all.slice((page - 1) * size, page * size).map(({exifInfo, people, ...x}) => ({...x, ...(b.withExif ? {exifInfo} : {}), ...(b.withPeople ? {people: x.ownerId === who(c).id ? people : []} : {})}));
    return c.json({assets: {count: items.length, items, nextPage: page * size < all.length ? String(page + 1) : null, nextCursor: null}} satisfies S['SearchResponseDto']);
  });
  app.get('/api/assets/:id', auth('asset.read'), c => {
    const id = c.req.param('id')!, x = photos.get(id);
    return x && visible(id, who(c)) ? c.json({...x, owner: marit, people: x.ownerId === who(c).id ? x.people : []}) : c.json({message: 'Asset not found'}, 404);
  });
  app.get('/api/people', auth('person.read'), c => c.json({people:[], total:0, hidden:0, hasNextPage:false}));
  app.get('/api/assets/:id/thumbnail', auth('asset.view'), async c => {
    const id = c.req.param('id')!, x = photos.get(id);
    if (!x || !visible(id, who(c))) return c.json({message: 'Not found or no asset.view access'}, 400);
    // `thumbnail` would be a ≈250 px WebP on a real server; the fake serves the same fixture JPEG
    if (c.req.query('size') !== 'preview' && c.req.query('size') !== 'thumbnail') return c.json({message: 'Only preview and thumbnail are supported'}, 400);
    return c.body(await jpg(new URL(`photos/${x.originalFileName}`, assetsDir)), 200, {'Content-Type': 'image/jpeg'});
  });
  // The hidden motion clip of a live photo: the original file, with byte ranges, for whoever may see the still.
  app.get('/api/assets/:id/video/playback', auth('asset.view'), c => {
    const clip = clips.get(c.req.param('id')!);
    if (!clip || !visible(clip.still, who(c))) return c.json({message: 'Not Found', statusCode: 404, error: 'Not Found'}, 404);
    const size = clip.bytes.length, m = /^bytes=(\d+)-(\d*)$/.exec(c.req.header('Range') ?? '');
    const start = Number(m?.[1] ?? 0), end = Math.min(m?.[2] ? Number(m[2]) : size - 1, size - 1);
    if (start > end) return c.body(null, 416, {'Content-Range': `bytes */${size}`});
    return c.body(new Uint8Array(clip.bytes.subarray(start, end + 1)), m ? 206 : 200, {'Content-Type': 'video/quicktime', 'Accept-Ranges': 'bytes',
      'Content-Length': String(end - start + 1), ...(m ? {'Content-Range': `bytes ${start}-${end}/${size}`} : {})});
  });
  app.get('/api/activities', auth('activity.read'), c => {
    const q = c.req.query(), a = albums.get(q.albumId ?? '');
    if (!a || !member(a, who(c).id)) return c.json({message: 'Not found or no album.read access'}, 400);
    if (!a.enabled) return c.json({message: 'Activity disabled'}, 403);
    return c.json([...activity.values()].filter(r => r.albumId === a.id && (!q.assetId || q.assetId === r.assetId) && (!q.type || q.type === r.type) && (!q.level || q.level === (r.assetId ? 'asset' : 'album')) && (!q.userId || q.userId === r.user.id)).map(strip));
  });
  app.post('/api/activities', auth('activity.create'), async c => {
    const b = await c.req.json<S['ActivityCreateDto']>();
    if (!(b.type === 'like' || (b.type === 'comment' && typeof b.comment === 'string' && b.comment.trim()))) return c.json({message: 'Invalid activity'}, 400);
    const row = create(b, users.get(who(c).id)!);
    return row ? c.json(strip(row), 201) : c.json({message: 'Not found or no activity.create access'}, 400);
  });
  app.delete('/api/activities/:id', auth('activity.delete'), c => {
    const id = c.req.param('id')!, row = activity.get(id);
    if (!row) return c.json({message: 'Not found or no activity.delete access'}, 400);
    const a = albums.get(row.albumId);
    if (!a?.enabled || !member(a, who(c).id) || row.user.id !== who(c).id) return c.json({message: 'Cannot delete activity'}, 403);
    activity.delete(id); return c.body(null, 204);
  });
  if (options.admin) {
    app.post('/__fake/reset', c => { reset(); return c.body(null, 204); });
    app.post('/__fake/add-asset-to-album', async c => {
      const {albumId = ALBUM, assetId: id} = await c.req.json<{albumId?: string; assetId?: string}>();
      const a = albums.get(albumId), chosen = id ?? [...photos.keys()].find(x => ![...albums.values()].some(a => a.assets.has(x)));
      if (!a || !chosen || !photos.has(chosen)) return c.json({message: 'Unknown album or asset'}, 404);
      a.assets.add(chosen); return c.json({albumId, assetId: chosen}, 201);
    });
    // Share a new album with the frame user; `uploadedAt` rewrites its photos' Immich upload time (createdAt).
    app.post('/__fake/add-album', async c => {
      const b = await c.req.json<{id?: string; name: string; assetIds: string[]; shared?: boolean; uploadedAt?: string}>();
      if (!b.name || !Array.isArray(b.assetIds) || b.assetIds.some(id => !photos.has(id))) return c.json({message: 'Invalid album'}, 400);
      const id = b.id ?? randomUUID();
      if (b.uploadedAt) for (const a of b.assetIds) photos.set(a, {...photos.get(a)!, createdAt: b.uploadedAt});
      albums.set(id, {id, name: b.name, assets: new Set(b.assetIds), enabled: true, shared: b.shared ?? true});
      return c.json({id}, 201);
    });
    // Likes and comments from several family members (and the frame user) for the overview's «Likt» and «Varsel».
    app.post('/__fake/seed-social', c => {
      const seeded: string[] = [];
      const add = (i: number, userId: string, type: 'like' | 'comment', comment?: string) => {
        const row = create({albumId: ALBUM, assetId: assetId(i), type, ...(comment ? {comment} : {})}, users.get(userId)!);
        if (row) seeded.push(row.id);
      };
      for (const u of [OLA, KARI, MARIT]) add(5, u, 'like');
      for (const u of [OLA, KARI, MARIT, FRAME_USER]) add(6, u, 'like');
      for (const u of [KARI, FRAME_USER]) add(9, u, 'like');
      add(11, MARIT, 'like'); add(12, OLA, 'like');
      add(7, KARI, 'comment', 'For eit fint bilete!'); add(12, MARIT, 'comment', 'Kjekt å sjå dette att.');
      return c.json({ids: seeded}, 201);
    });
    app.post('/__fake/add-activity', async c => {
      const b = await c.req.json<S['ActivityCreateDto'] & {userId?: string}>();
      const actor = users.get(b.userId ?? MARIT), row = actor && create(b, actor);
      return row ? c.json(strip(row), 201) : c.json({message: 'Invalid activity'}, 400);
    });
  }
  return app;
}
