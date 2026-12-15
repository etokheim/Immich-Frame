# Immich API — verified facts

Verified against **Immich v3.4.2** (`GET /api/server/version` → `{"major":3,"minor":4,"patch":2}` on the
Hermes test instance), its OpenAPI spec (`/api/spec.json`, snapshot in `packages/immich-types`), and the
server source at tag `v3.4.2`. Each fact is marked ✅ verified, or 🔎 not yet verified at runtime
(listed with the test that will verify it). When you verify something, update this file.

## Albums
- ✅ `GET /api/albums` (perm `album.read`) takes query params `isOwned`, `isShared`, `assetId`, `name`, `id`.
  Without filters it returns owned albums plus albums shared with the user.
- ✅ `AlbumResponseDto` fields: `id, albumName, description, assetCount, shared, isActivityEnabled,
  albumUsers, albumThumbnailAssetId, startDate, endDate, lastModifiedAssetTimestamp, order, createdAt,
  updatedAt, hasSharedLink, contributorCounts`. A new album has `isActivityEnabled: true` by default
  (seen on create).
- ✅ **There is no "asset added to album at" timestamp** in any REST DTO. The sync stream type
  `SyncAlbumToAssetV1` has only `albumId, assetId`. We track first-seen ourselves (decision 0004).
- ✅ `GET /albums/{id}` no longer embeds assets in v3. Album contents come from search.

## Assets and search
- ✅ `POST /api/search/metadata` (perm `asset.read`) with `albumIds: [id]`, `withExif`, `withPeople`,
  `type: "IMAGE"`, `size`. Response: `{albums, assets: {count, items, nextCursor, facets, total*, nextPage*}}`.
  - ✅ `page`/`nextPage`/`total` are marked deprecated since v3.2, but on 3.4.2 `search/metadata` **still
    returns `nextCursor: null` and a populated `nextPage`** (runtime, 2026-12-14). Paginate with
    `cursor ← nextCursor` when present, else `page ← nextPage`; stop when both are null.
  - ✅ Without `albumIds`, a frame user's search returns only its *own* assets (0 for a frame user).
    Always search per album.
- ✅ `AssetResponseDto` has top-level `width`, `height` (use these, not EXIF dimensions), `thumbhash`,
  `localDateTime` (photographer's local time, timezone-agnostic: use it for on-this-day and birthdays),
  `fileCreatedAt`, `createdAt` (upload time), `owner`, `ownerId`, `people`, `exifInfo`, `isFavorite`
  (only true for the asset's owner), `visibility`.
- 📄 `exifInfo.description` (nullable string, the description a user types in Immich) per the v3.4.2
  spec (`ExifResponseDto`); passed to the kiosk as `FramePhoto.description` and used as the photo's title.
  Not yet verified against the live test server.
- ✅ `people` is returned for album members when requested (`peopleFromFaces`). It is empty for shared
  *links*. `PersonResponseDto` includes `birthDate` (nullable) and `name`.
  - ✅ **People are owner-only in practice.** This was tested on 2026-12-14. Faces were assigned to named people
    with birth dates on the owner's (Hermes) assets. The owner sees `people` in both `search/metadata`
    and `GET /assets/{id}`. The frame user (viewer on the shared album) gets `people: []` from both,
    even with a full-permission key. Birthday collections therefore cannot rely on Immich people
    (decision 0004).
  - ✅ Face *detection* runs (the test photos have 1–5 faces each, `GET /faces?id=` as owner). Immich only
    creates a person automatically after several similar faces (the "minimum recognised faces" setting),
    so one-off faces stay unassigned until someone names them. Test people (Bestemor Ingrid 1951-12-16,
    Bestefar Nils, Sigrid 2019-12-15, Olav 2017-06-21) were created via `POST /people` +
    `PUT /faces/{personId}` `{id: faceId}`.
- ✅ `search/metadata` items do **not** include `owner` (only `ownerId`). Resolve uploader names from
  `album.albumUsers[].user` (includes the owner, `role: "owner"`) or `GET /users/{id}` (`user.read`,
  works for the frame user). `GET /assets/{id}` does include `owner`.
- ✅ `GET /api/users` works for a normal user and lists all users on the instance (names only needed).
- ✅ `GET /api/assets/{id}/thumbnail?size=preview|thumbnail|fullsize` (perm `asset.view`). `fullsize`
  may redirect to the original (needs `asset.download`). We use `preview`.

## Memories
- ✅ `GET /api/memories?type=on_this_day|birthday&for=YYYY-MM-DD` (perm `memory.read`).
- ✅ Memories are generated **per owner, from that owner's own assets only**:
  - on this day: `asset.ownerId = owner`;
  - birthday: people owned by the owner with `birthDate`, 5 assets per year, shown 3 days ahead.
  A frame user with only shared albums therefore gets **no** memories. Source:
  `server/src/services/memory.service.ts`, `asset.repository.ts#getByDayOfYear`,
  `person.repository.ts#forBirthdayMemories`. We compute our own collections (decision 0004).

## Activity (likes and comments)
- ✅ `POST /api/activities` (perm `activity.create`) body `{albumId, assetId?, type: "like"|"comment",
  comment?}`. `albumId` is required.
- ✅ `GET /api/activities?albumId&assetId&type&level&userId` (perm `activity.read`).
- ✅ `DELETE /api/activities/{id}` (perm `activity.delete`).
- ✅ A shared member with role **viewer** can create and delete their own likes and comments
  (runtime, Hermes Test as viewer).
- ✅ `GET /api/activities?albumId=` without `assetId` lists all activity in the album (the live feed polls this).
- ✅ `GET /api/activities/statistics` needs `activity.statistics`. We don't request it; counts are derived
  from the list.
- 🔎 Create is refused when activity is disabled on the album (not yet exercised).
- Only delete likes where `activity.user.id === frameUser.id`; never someone else's like.

## Upload (test fixtures only)
- ✅ `POST /api/assets` multipart with required `fileCreatedAt`, `fileModifiedAt`, plus `assetData` and
  `filename`. Used to load the fixture photos for the Hermes test user.

## API key permissions
- ✅ Permission names exist in the spec: `user.read, album.read, asset.read, asset.view, activity.read,
  activity.create, activity.delete, person.read`.
- ✅ This set is sufficient (runtime, 2026-12-14). A key minted via `POST /api/api-keys` with exactly
  this set could: `users/me`, list albums, search the album with exif and people, `GET /assets/{id}`,
  fetch the preview thumbnail, create, list and delete a like, and `GET /users/{id}`. The Playwright
  live suite also confirms creating and deleting a comment with this same scoped viewer key, with
  direct Immich activity readback after each action.

- During admin key validation, `GET /people` checks `person.read`. Activity read/create/delete and
  preview scope probes use fresh nonexistent UUIDs: v3.4.2's auth guard checks key permissions before
  resource access, then `requireAccess` reports `400 Not found or no … access`. This prevents any test
  reaction from being created on a real album and works even for empty accounts. The probe behavior
  is covered against fake Immich; verified against v3.4.2 `middleware/auth.guard.ts`,
  `utils/access.ts`, `controllers/person.controller.ts` and `services/activity.service.ts` source.

## Test instance
- Hermes test user `Hermes` (a test account) owns album «Hermes – Familieramme test» (57 fixture
  photos; 6 more uploaded but held back to test «Ny i dag»). Fixture photos: `design/sketches/assets/photos`
  (downscaled copies). 8 are AI-generated family scenes; the rest are Lorem Picsum photos. EXIF dates span
  2014–2026, and 9 are taken on 14 December.
- Frame test user `Hermes Test` (a second test account) is a **viewer** on the
  test album. Keys: env `IMMICH_FRAME_TEST_API_KEY` (full permissions; for fixture admin), plus a
  scoped e2e key with exactly the minimum permission set (kept outside the repo).
- The read-only Phase 3 smoke on 2026-12-15 saw 60 photos in this album. Neither `localDateTime` nor
  `exifInfo.dateTimeOriginal` exposed a 20–31 December or 17 May capture date, and the album name
  did not match a holiday. Both holiday previews therefore fell back to album stories and mix;
  holiday selection is covered by fake-Immich integration and end-to-end tests.