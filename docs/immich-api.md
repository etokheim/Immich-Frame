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
  - `page`, `nextPage` and `total` are **deprecated since v3.2**. Paginate with `cursor` ← `nextCursor`.
- ✅ `AssetResponseDto` has top-level `width`, `height` (use these, not EXIF dimensions), `thumbhash`,
  `localDateTime` (photographer's local time, timezone-agnostic: use it for on-this-day and birthdays),
  `fileCreatedAt`, `createdAt` (upload time), `owner`, `ownerId`, `people`, `exifInfo`, `isFavorite`
  (only true for the asset's owner), `visibility`.
- ✅ `people` is returned for album members when requested (`peopleFromFaces`). It is empty for shared
  *links*. `PersonResponseDto` includes `birthDate` (nullable) and `name`.
  - 🔎 Whether `people` is populated for a *non-owner* frame user in practice, and whether it needs
    `person.read`. Test: `immich-live.people.test` once the second test user exists.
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
- 🔎 Create is refused when the album has activity disabled or the user is not a member. Test:
  `immich-live.activity.test` with the second test user as a shared member.
- Only delete likes where `activity.user.id === frameUser.id`; never someone else's like.

## Upload (test fixtures only)
- ✅ `POST /api/assets` multipart with required `fileCreatedAt`, `fileModifiedAt`, plus `assetData` and
  `filename`. Used to load the fixture photos for the Hermes test user.

## API key permissions
- ✅ Permission names exist in the spec: `user.read, album.read, asset.read, asset.view, activity.read,
  activity.create, activity.delete, person.read`.
- 🔎 That this set is sufficient end-to-end. Test: the live e2e run uses a key minted with exactly this
  set (`POST /api/api-keys`).

## Test instance
- Hermes test user `Hermes` (hermes@example.org) owns album «Hermes – Familieramme test» (57 fixture
  photos; 6 more uploaded but held back to test «Ny i dag»). Fixture photos: `design/sketches/assets/photos`
  (downscaled copies). 8 are AI-generated family scenes; the rest are Lorem Picsum photos. EXIF dates span
  2014–2026, and 9 are taken on 14 December.
- A second user (the frame user, a shared member, not the owner) is pending. It is needed to verify
  shared-album semantics.
