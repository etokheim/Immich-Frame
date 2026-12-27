# Architecture

```
 Family members ──share albums──▶ Immich ◀──x-api-key (frame user)── server (Hono + SQLite)
                                                                       │  sync worker / collections / scheduler
                                                                       │  image proxy + disk cache, live photo clips (ffmpeg)
                                                                       │  activity proxy + live poller
 HA dashboard ─ iframe ─▶ kiosk  /f/{token}  ◀── JSON + SSE ───────────┤
 Admin browser ──────────▶ admin /           ◀── JSON (session cookie) ┘
 Home Assistant ── control webhook / (later) MQTT ──▶ server ──SSE──▶ kiosk
```

## Server (`apps/server`)
- **Config:** env vars (`APP_URL`, `APP_SECRET`, `DATA_DIR`, `IMMICH_URL` default, `AUTH_MODE`, `OIDC_*`,
  `FRAME_ANCESTORS`, `IMAGE_CACHE_MB`, `CLIP_CACHE_MB`, `FFMPEG_PATH`, `ACTIVITY_POLL_MS`). `IMMICH_ALBUM_IDS` optionally limits the
  server to a comma-separated list of album UUIDs, used to isolate the live test fixture. See
  [deployment](deployment.md) for the complete env reference.
- **DB** (`node:sqlite`, WAL, migrations in code, `PRAGMA user_version` = migration count; 13 so far):
  `users`, `sessions`, `oidc_pending`, `frames`, `frame_albums`, `assets`, `album_assets`, `people`,
  `birthdays`, `shown`, `frame_status`, `activity_seen`, `notifications` (5), `immich_credentials` (6), `hidden_assets` (8).
  - `notifications` holds likes/comments by *other* users on the frame's photos (monotonic `seq`;
    `initial` marks history from an album's activity baseline, which is never unread);
    `frames.notifications_seen` is the highest seq seen by any display of the frame (decision 0013).
  - `frames` holds `immich_url`, `credential_id` (saved key, [decision 0015](decisions/0015-saved-immich-keys.md);
    the legacy `api_key_enc` is moved there at startup), `album_mode` (`all`|`selected`, 7) and `settings`
    (JSON validated by zod, matching `FrameSettings` in `packages/shared`; `evening.mode` since 9).
  - `frame_albums` holds per-album `excluded` (all mode), `selected` (selected mode), `theme`,
    `discovered_at` and `seeded_at` ([decision 0016](decisions/0016-album-selection.md)).
  - Migrations are append-only. Parallel branches that add migrations must renumber on merge.
- **Immich client:** typed from the spec snapshot. Pagination follows `docs/immich-api.md`. Has timeouts,
  retries with backoff, and a concurrency limit.
- **Sync worker:** per frame, every `SYNC_MINUTES` (default 5) and on demand.
  1. List albums visible to the frame user.
  2. Apply the album mode (all minus exclusions, or the explicit selection) and overrides.
  3. Page through each album's assets (`withExif`, `withPeople`).
  4. Upsert assets and album membership, recording `first_seen_at`. The first sync of a frame seeds
     everything as old; photos first seen through a never-synced album are new only if uploaded to
     Immich within 7 days (decision 0016). Hidden photos (`hidden_assets`) are kept but filtered out of
     every read.
  5. Mark disappeared assets `gone_at`.
  6. Resolve uploader names from `albumUsers`.
- **Collections** (`collections.ts`, pure functions over synced assets, eligible album memberships,
  registered birthdays, and the frame clock): `new`, `on_this_day`, `birthday`, `album_story`,
  `occasion`, `trip`, `vintage`, `mix`. See [decision 0004](decisions/0004-collections.md).
- **Scheduler:** builds a rolling **programme**, a queue of chapters, per frame. Prioritizes due new,
  birthday, occasion and on-this-day chapters, then rotates album stories, trips, vintage and mix.
  It excludes recent `shown` and queued assets when possible. Immich duplicate IDs, stack IDs, and
  captures within two seconds from the same owner and camera make/model are treated as near duplicates
  within a chapter and across the last 24 scheduled/reported photos. Tiny libraries can repeat an exact
  photo without switching to a near-duplicate variant. It carries cooldowns and rotation across
  known cursors. Selection is deterministic for the frame's seed and the current inputs.
- **Image proxy:** `GET /api/f/{token}/photo/{assetId}` streams Immich `preview` (≤1440 px);
  `?size=thumb` streams Immich `thumbnail` (≈250 px) for overview grids. Never originals. It refuses
  assets outside the frame's set and keeps an on-disk LRU cache. Headers: `Cache-Control: private,
  max-age=86400`, `ETag` = thumbhash (prefixed for thumbnails).
- **Live photo clips** ([decision 0022](decisions/0022-live-photos.md); `clips.ts`, `motion.ts`):
  `GET /api/f/{token}/photo/{assetId}/motion` has the photo route's authorisation and takes the video id from the
  stored still (`livePhotoVideoId`), never from the client.
  - On a cache miss the original is streamed to a temp file (≤ 64 MiB, 45 s) and converted by ffmpeg (60 s, then
    killed) to H.264 MP4: short side ≤ 720 px, ≤ 30 fps, first 5 s, no audio, no metadata, rotation applied, HDR
    mapped to BT.709 (ffmpeg 8+). Frames over 3 megapixels are refused to bound memory.
  - One conversion at a time, at most eight waiting; simultaneous requests for a clip share one. A client that leaves
    does not stop it: the clip is then ready for the next scene.
  - Clips live in `DATA_DIR/clips`, an LRU cache of its own (`CLIP_CACHE_MB`), keyed like previews plus the video id
    and `CLIP_VERSION` (raise it when the ffmpeg arguments change). With `0` nothing stays on disk and the last few
    clips are held in memory for two minutes. Temp files are in `clips/tmp`, emptied at startup.
  - As with previews, hiding a photo or deleting a frame refuses access at once but leaves the cached file to age out.
  - A clip that cannot be converted (or is missing or too big) is not tried again for 10 minutes, one that could not
    be fetched for 1 minute. A missing ffmpeg is logged once and remembered until restart.
- **Activity:** proxies list/create/delete as the frame user, choosing an album that contains the asset
  and has activity enabled. A **live poller** (per frame, `ACTIVITY_POLL_MS`, default 60 s) diffs album
  activity and pushes new likes and comments by others to kiosks over SSE. It also records them as
  notifications and pushes the frame's unread count (`notifications` event); a like that is taken back
  disappears again.
- **Overview:** read-only, display-token scoped views of the frame's eligible assets: recent shares
  (post-first-sync photos by first-seen time, then the initial import by upload time), a keyset-paginated
  timeline by taken date with a year index, and the notification list (decision 0014).
- **Control and status:** `POST /api/control/{frameId}` authenticates with a per-frame bearer token,
  stores sticky overrides, and fans out over SSE to displays of that frame. The kiosk reports status
  every minute; the same bearer token authorizes the compact HA state endpoint. See [Home Assistant](home-assistant.md).
- **Auth:** decision 0003.

## Kiosk HTTP API (contract between server and kiosk; types in `packages/shared`)
All are under `/api/f/{token}`. A wrong token returns 404 `{error:"unknown_frame"}`.

| Method & path | Body / query | Returns |
|---|---|---|
| `GET /config` | optional `?device=<id>` (registers this browser, decision 0019) | `KioskConfig` (with `device` when `?device=` was given, not in preview) |
| `PUT /devices/{deviceId}` | `UpdateDeviceRequest` (`name?`, `overrides?`) | `KioskDevice`; SSE `device` event to the frame's displays; 403 in preview |
| `GET /programme` | `?after={chapterId}&count={n≤10}` | `ProgrammePage` |
| `GET /photo/{assetId}` | – | JPEG/WebP preview (asset must be in the frame's set) |
| `GET`/`HEAD /photo/{assetId}/motion` | optional `Range` (one byte range), `If-None-Match`, `If-Range` | `video/mp4` 200/206 (304, 416); 404 `unknown_asset` or `no_motion`; 503 `motion_unavailable` (no ffmpeg, broken clip, queue full, Immich down): keep the still; 429 after 240/min per frame |
| `GET /activity` | `?assetId=` | `PhotoActivity` |
| `POST /activity` | `CreateActivityRequest` | `FrameActivity` |
| `DELETE /activity/{id}` | – | 204 (only `isMine`) |
| `POST /shown` | `ShownReport` | 204 |
| `POST /status` | `FrameStatusReport` (optional `deviceId`, `scheme`) | 204; also stored on the device's record |
| `POST /photo/{assetId}/hide` | – | 204; hides the photo from this frame ([decision 0017](decisions/0017-hidden-photos.md)); 404 for photos outside the frame's set; 429 after 20/min per frame or 120/min per IP |
| `GET /events` | SSE | `FrameEvent` stream (event name = `type`); 25 s heartbeat comment |
| `GET /overview/recent` | `?limit=1..60` (24) | `RecentPage` (`OverviewPhoto[]`, newest shares first) |
| `GET /timeline` | `?cursor=&year=YYYY&limit=1..120` (60) | `TimelinePage` (newest taken first, undated last; `years` on the first page) |
| `GET /notifications` | `?limit=0..50` (20) | `NotificationList` (`items`, `unread`, `latestSeq`) |
| `POST /notifications/seen` | `MarkSeenRequest` `{upTo}` | 204; clamps to the newest seq; SSE `notifications` to every display |
| `GET /overview/albums` | – | `AlbumList` (included albums with eligible photos, cover thumbnail, count) |
| `GET /overview/albums/{albumId}` | `?cursor=&limit=1..120` (60) | `AlbumPage` (newest taken first; `album` on the first page); 404 for albums not shown |
| `GET /overview/liked` | `?who=all\|mine\|{userId}&sort=newest\|most&cursor=&limit=1..60` (36) | `LikedPage` (`LikedPhoto[]` with `likes`, `likedBy`; `people` on the first page) |
| `GET /overview/history` | `?cursor=&limit=1..50` (20) | `HistoryPage` (likes/comments by others and batches of new shares, newest first) |
| `GET /hidden` | – | `DisplayHiddenPhoto[]` (≤ 200; [decision 0020](decisions/0020-overview-v2.md)) |
| `GET /hidden/{assetId}/photo` | – | thumbnail of a photo hidden from this frame (404 otherwise) |
| `DELETE /hidden/{assetId}` | – | 204; shows the photo again; 404 if not hidden; 429 after 20/min per frame or 120/min per IP |

The overview and notification routes share a per-frame rate limit (240 requests/min, 429 with
`Retry-After`). `OverviewPhoto` extends `FramePhoto` with `thumb` (the `?size=thumb` proxy URL) and
`sharedAt` (first seen; `null` for the initial import). The admin preview's `X-Frame-Preview: 1` turns
`/notifications/seen` and `DELETE /hidden/{assetId}` into no-ops. The overview v2 routes are computed
from the local library cache and the `likes` mirror (migration 11); they never call Immich. There is no
display `/control` route (pause is per display, [decision 0012](decisions/0012-slideshow-navigation.md));
an old kiosk posting to it gets 404 and keeps its local pause.

`FramePhoto.motion` is `{src}` for a live photo and `null` otherwise, whatever the `livePhotos` setting says. The first
request for a clip can take seconds. The CSP of the kiosk pages allows `media-src 'self'`; other pages allow no media.

The kiosk page itself is `GET /f/{token}`. The server serves `apps/kiosk/dist/index.html` for any token
and the kiosk resolves the token client-side. Static assets are served from `/kiosk/assets/*`.
The admin iframe uses `?preview=1`: it skips wake lock and telemetry and marks API fetches with
`X-Frame-Preview: 1`. The server accepts marked `/shown` and `/status` requests for a valid token
but does not record them. `KioskConfig.overrides` is independent of the owner's settings: `evening`
(`null` follows the schedule), `theme` (`null` follows automatic selection), `dim` (`null` uses the
applicable day/evening default). A `paused` flag stored by an older server is dropped. A kiosk that understands this field
should apply it at boot; its absence on an older server means defaults. `KioskConfig.haOrigins` lists
the origins whose `{type:"immich-family-frame:scheme", scheme}` messages set Home Assistant's dark mode;
`?scheme=dark|light` on the display URL gives the initial value ([decision 0010](decisions/0010-evening-mode-and-home-assistant.md)).
In preview mode the kiosk also accepts `{type:"immich-family-frame:preview", settings?, evening?, scheme?}` from its
same-origin parent and posts `{type:"immich-family-frame:preview-ready"}` once booted. A
`{type:"photos_hidden", assetIds}` event drops photos from queued chapters and skips the current scene. Live commands arrive as
`{type:"control", command: ControlCommand}`. `FrameStatusReport` can include `chapter: {kind, title}`;
for older clients the server can resolve `chapterId` from recent programme pages.

Dev: `npm run dev` runs the server on :3000 and the kiosk on Vite :5174, which proxies `/api` to :3000.
The fake Immich runs on :3901.

## Admin HTTP API

JSON contracts are exported by `@frame/shared` and `@frame/shared/admin` (`packages/shared/src/admin.ts`).
All routes in the table use the `/api` prefix. The authenticated routes use the same-origin
`frame_session` cookie. JSON bodies require `Content-Type: application/json`. Errors use
`AdminApiError` (`{error, detail?, missingPermissions?}`); successful 204s have no body. `401
login_required` means the UI should show login. `403 admin_required` means the current session has no
admin access. Frame routes return `404 unknown_frame` for both inaccessible and nonexistent frames.

| Method & path | Body / query | Returns |
|---|---|---|
| `GET /health` | Public | `{ok: true, buildId}` |
| `GET /auth/onboarding` | Public | `OnboardingStatus` (`required`, available login methods, SSO start URL and button label) |
| `POST /auth/onboarding` | `Credentials`; local or both on an empty install | 201 `AdminUser` and session cookie |
| `POST /auth/login` | `Credentials` | `AdminUser` and session cookie; 429 when rate limited |
| `POST /auth/logout` | – | 204; clears this app session (not the IdP session) |
| `GET /auth/me` | Session | `AdminUser` (`id`, `username`, `role`, `authProvider`) |
| `PUT /auth/password` | `ChangePasswordRequest`; own local account | 204; rotates this session and revokes the others |
| `GET /auth/oidc/start` | Public; top-level navigation from the SSO button | 302 to IdP with PKCE; sets short-lived callback cookie |
| `GET /auth/oidc/callback` | IdP redirect with `code` and `state` | 302 to `/` with session cookie |
| `GET /users` | Admin | `AdminUser[]` |
| `POST /users` | `CreateUserRequest`; admin | 201 `AdminUser`; creates a local account |
| `PATCH /users/{id}` | `UpdateUserRequest`; admin | `AdminUser`; 409 `last_admin` for forbidden demotion |
| `DELETE /users/{id}` | Admin | 204; removes user, sessions and owned frames; 409 for last admin or self-delete |
| `GET /instance` | Admin | `InstanceInfo`: app URL, auth mode, OIDC issuer and button label, frame ancestors, default Immich URL, build id (read-only, from env; no secrets) |
| `GET /themes` | Session | `AdminTheme[]` (`id`, `name`, `role`, `tone`) |
| `GET /frames` | Session | `AdminFrame[]`; all for admins, own for other users |
| `POST /frames` | `CreateFrameRequest` (`name`, optional saved `credentialId`) | 201 `AdminFrame`, owned by the caller; with a key it is validated first (403 `immich_missing_permissions`, 404 `unknown_key`) and a sync starts |
| `GET /immich-keys` | Session | `ImmichKey[]` the caller may reuse (no secrets): admins all, others their own and those on their frames |
| `DELETE /immich-keys/{id}` | Session | 204; 409 `key_in_use` while any frame uses it |
| `GET /frames/{frameId}` | Frame access | `AdminFrame`, including settings, live status, sync, display and HA details |
| `PATCH /frames/{frameId}` | `UpdateFrameRequest` (name, full `FrameSettings` and/or `albumMode`) | `AdminFrame`; switching to `selected` with nothing chosen selects the albums shown now |
| `DELETE /frames/{frameId}` | Frame access; optional `?removeKey=1` | 204; invalidates display and control tokens; `removeKey` also deletes the saved key if no other frame uses it |
| `PUT /frames/{frameId}/immich` | `SetImmichRequest`: `{apiKey, url?}` or `{credentialId}` | `SetImmichResponse` (`AdminFrame` plus `validation`); 403 `immich_missing_permissions` with `missingPermissions`; does not save rejected credentials; identical keys are stored once |
| `GET /frames/{frameId}/albums` | Frame access; key required | `AdminAlbum[]` visible to the Immich frame user, with `excluded`, `selected`, `included` (under the current mode) and `isNew`; `sharedBy` is the owner if different from the frame user |
| `PATCH /frames/{frameId}/albums/{albumId}` | `UpdateAlbumRequest` (`excluded`, `selected`, `themeId`; `null` clears override) | Updated `AdminAlbum`; inclusion changes trigger a sync shortly |
| `GET /frames/{frameId}/hidden` | Frame access | `HiddenPhoto[]`, newest first |
| `POST /frames/{frameId}/hidden` | `HidePhotoRequest` (`assetId`) | 204; 404 for photos outside the frame's set |
| `DELETE /frames/{frameId}/hidden/{assetId}` | Frame access | 204 («Vis igjen»); 404 if not hidden |
| `GET /frames/{frameId}/hidden/{assetId}/photo` | Frame access | Preview image of a hidden photo |
| `GET /frames/{frameId}/birthdays` | Frame access | `Birthday[]`, ordered by month/day then name |
| `POST /frames/{frameId}/birthdays` | `BirthdayInput` (`name`, calendar `date` as `YYYY-MM-DD`) | 201 `Birthday` |
| `PATCH /frames/{frameId}/birthdays/{id}` | `UpdateBirthdayRequest` (at least one field) | Updated `Birthday` |
| `DELETE /frames/{frameId}/birthdays/{id}` | Frame access | 204 |
| `GET /frames/{frameId}/programme-preview` | Frame access; optional `at` (ISO timestamp with zone, defaults to now) and `count` (1–100, default 10) | `ProgrammePreview`: array of `{kind, title, photoCount}` |
| `POST /frames/{frameId}/rotate-display-token` | Frame access | `AdminFrame` with new `displayUrl` and `displayToken`; closes existing kiosk SSE |
| `POST /frames/{frameId}/rotate-control-token` | Frame access | `AdminFrame` with new `controlToken` and `controlYaml` |
| `GET /frames/{frameId}/status` | Frame access | `LiveFrameStatus` (`receivedAt`, viewport, theme, chapter, visible asset IDs, fps, user agent, evening, device id, scheme) or `null` |
| `GET /frames/{frameId}/devices` | Frame access | `AdminDevice[]` (also in `AdminFrame.devices`): id, name, overrides, created/updated/last seen, last status (decision 0019) |
| `PATCH /frames/{frameId}/devices/{deviceId}` | `UpdateDeviceRequest` (`name?`, `overrides?`; a `null` override clears it) | Updated `AdminDevice`; the device follows over SSE (`device` event) |
| `DELETE /frames/{frameId}/devices/{deviceId}` | Frame access | 204; the device falls back to the frame's defaults and re-registers on its next config fetch |
| `GET /frames/{frameId}/sync` | Frame access | `SyncResult` (`at` and either `result` or `error`) or `null` before a recorded attempt |
| `POST /frames/{frameId}/sync` | Frame access | `SyncCounts` (`assets`, `added`) once complete; concurrent requests join the same sync |
| `POST /control/{frameId}` | `ControlCommand`, `Authorization: Bearer <controlToken>` | 204; no session cookie needed |
| `GET /control/{frameId}/state` | `Authorization: Bearer <controlToken>` | [`ControlState`](home-assistant.md#http-contract); no session cookie needed |

- Browser navigation errors on both OIDC routes redirect to `/login?error=<code>`; non-browser
  clients receive the matching JSON error and HTTP status.
- `AdminFrame.syncedAt` is the last **successful** sync; `lastSync.at` is the last recorded attempt,
  including failures. Programme preview schedules a fresh stream at `at` using the current library,
  settings and birthdays, plus shown reports from the prior seven days as of `at`. It does not
  reconstruct past library state, contact Immich, update shown history, or consume a kiosk cursor.
- The key is never returned. Use `REQUIRED_IMMICH_PERMISSIONS` for the checklist and
  `{immichUrl}/user-settings?isOpen=api-keys` for the deep link. Omitting `url` uses the frame's existing
  URL or the `IMMICH_URL` default. Only admins can set a different network destination. Treat display
  and control tokens and the display URL as secrets. `controlYaml` contains the full HA command and
  sensor configuration; it references a `!secret` instead of including the control token.
- Built-in theme choices come from `BUILT_IN_THEMES`; the server test compares the list against all
  built-in manifests. Add the new theme to the kiosk loader and this registry when shipping one.
- The admin SPA shell comes from `apps/admin/dist/index.html` at `/` and client routes (e.g.
  `/onboarding`, `/frames/{id}`); if not built, the server serves a minimal Nynorsk placeholder.
  Set Vite `base: '/admin-assets/'` (default `build.assetsDir: 'assets'`); browser routes stay rooted at `/`,
  and API fetches use absolute `/api/...` URLs. `/api`, `/f`, `/kiosk`, and `/admin-assets` are reserved;
  unknown requests in those namespaces do not fall back to the SPA.

## Kiosk (`apps/kiosk`)
- Vanilla TS. It boots from `/f/{token}`:
  1. Fetch `config` and the first `programme` page.
  2. Load the theme(s).
  3. Run the **director**.
- **Director:** pulls chapters, asks the active theme to `planScenes`, preloads and decodes, then calls the
  theme's `enter(scene, previous)`. Holds each scene for `dwell × tempo`.
  - At chapter boundaries it may switch themes (content matching, the evening schedule, or an album
    override) with an engine-level chapter transition.
  - Handles pause, resume, next, **prev** (a bounded history of the last 24 scenes, across chapter and
    theme boundaries), hidden pages, and SSE commands.
- **Navigation (`engine/nav.ts`, decision 0012):** horizontal swipe (touch and pointer drag) and arrow keys
  move one scene; a tap on bare wall or the bottom edge band, or a moving mouse, reveals the control bar
  (‹ · pause/play · Oversikt · ›), which hides after 4 s. The kiosk's pause holds this display only (director
  reason `user`, in memory, never sent to the server) and resumes by itself after `settings.pauseMinutes`
  without interaction. The HA screen pause (reason `screen`) is separate. A status cluster (paused pill, unread badge) sits beside the theme's clock.
- **Notifications (`engine/notifications.ts`, decision 0013):** mirrors the server's unread count (boot
  fetch + SSE), exposed to themes as `engine.notifications` / `ThemeInstance.notifications?()`.
- **Overview (`engine/overview.ts`, decision 0014):** full-screen «Oversikt» with Nyleg delt, Varsel and
  a lazy year/month timeline; photos open focus mode on top; returns to the slideshow after 2 min idle.
- **Stage and backends:** decision 0007. The DOM backend comes first, with an optional WebGL effect overlay.
- **Engine services for themes:** image loader and LRU, FLIP and motion helpers (respecting the `motion`
  setting), effect overlay, i18n and date formatting, a focus-mode host, a toast host, and a seeded RNG.
  See `docs/themes.md`.
- **Focus mode:** engine-owned flow (open, pause, like, comments, quick replies, send, close). It is skinned
  by the theme via CSS custom properties and an optional theme renderer.
- **Resilience:**
  - on fetch errors, keep showing cached chapters. The production service worker (`/f/` scope, HTTPS or
    localhost) can also boot offline after a successful online warmup. It precaches the versioned app
    shell and caches previews and metadata from up to six recent programme chapters for up to two
    display tokens per browser storage partition (32 MiB per token, ≤ 2 MiB per photo, up to seven days
    since a successful programme fetch). Offline playback uses only available previews. Admin previews,
    activity, control, telemetry and SSE are never served from this cache. A new build replaces the
    cache; known revoked tokens or hidden photos are removed on online responses/events. An offline
    browser cannot learn about revocation until it reconnects; clear the site data on shared devices.
  - reload itself when the server's build id changes;
  - Screen Wake Lock where available;
  - pixel-shift protection: no static chrome stays put for hours.

## Admin (`apps/admin`)
React 19 + Vite, no UI kit; a tiny history router (`src/router.tsx`), typed fetch helper (`src/api.ts`,
absolute `/api/...`), Nynorsk catalog `src/i18n.ts`, and the Galleriveggen palette and self-hosted fonts
(`src/fonts`). Dev: `npm run dev` also starts Vite on :5175, proxying `/api`, `/f` and `/kiosk` to :3000
and rewriting `Origin` to the server's `APP_URL` (override with `FRAME_APP_URL`). Screens: onboarding,
login, frames, frame detail, users, my account, instance. Frame detail covers:
- the Immich key with a deep link and permission checklist, or a saved key («Bruk»; unused keys can be
  removed);
- albums: mode «Alle album» (exclusions) or «Berre valde», «Nytt» badges, theme override;
- hidden photos with thumbnails and «Vis igjen», plus «På skjermen no» to hide what a live screen shows;
- theme and settings, including the evening mode (Tidsplan / Følg eininga / Følg Home Assistant /
  Alltid / Aldri);
- the display URL, token rotation and a live preview (unsaved settings, Surface 3:2 / 16:9 / 3:4
  portrait, day/evening);
- the HA control token and YAML snippet;
- live status.

On a fully set-up frame the Immich, Album and Home Assistant sections start folded to one-line summaries
(decision 0018). A top-bar switch picks the admin's colour scheme (system by default, stored per browser).

## Testing
- Unit tests (Vitest): collections, scheduler, pagination, crypto, auth.
- Integration: the server against `tools/fake-immich`, which behaves per `docs/immich-api.md`.
  It has three live photos: `LIVE_LANDSCAPE`, `LIVE_PORTRAIT` (stored sideways, with a rotation matrix) and
  `LIVE_CORRUPT` (cut short, so conversion fails). Their iPhone-like clips are in `tools/fake-immich/clips`; regenerate
  them with `make-clips.sh`. Conversion tests need `ffmpeg` and `ffprobe`, and are skipped with a message without them.
- E2E (Playwright): `npm run e2e` runs the kiosk suite (boot at 1480×1040 and 560×560, like/comment
  round-trips, an SSE activity toast, a newly synced chapter, swipe next/prev, the control bar, pause staying
  on its own display (two pages, reloads), the notification badge, the overview and marking notifications seen,
  birthday/holiday previews) and the admin suite
  (`tools/e2e/src/admin.test.ts`: onboarding, login, frame creation, a limited key's missing permissions,
  the valid key, albums, theme settings reaching the kiosk config, the copied display URL playing photos,
  users, account and instance, screenshots at 1280×800 and 390×844 in `tools/harness/out/admin/`, phone
  overflow check), all against fake Immich. Opt-in `npm run e2e:live`
  repeats browser boot and activity round-trips against the isolated real fixture album and verifies
  cleanup directly against Immich. See [`tools/e2e`](../tools/e2e/README.md).
- Harness: `tools/harness` renders every theme × scene × collection × viewport, then screenshots and checks
  for console errors and layout overflow.
- Soak: the fake-backed Chromium E2E suite accelerates the director dwell clock for 48 real scene
  transitions. It checks programme and scene progression, and samples post-GC JS heap and DOM nodes
  after warmup. The ops suite also verifies a cold reload from the worker with the network disabled.