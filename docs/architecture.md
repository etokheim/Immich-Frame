# Architecture

```
 Family members ──share albums──▶ Immich ◀──x-api-key (frame user)── server (Hono + SQLite)
                                                                       │  sync worker / collections / scheduler
                                                                       │  image proxy + disk cache
                                                                       │  activity proxy + live poller
 HA dashboard ─ iframe ─▶ kiosk  /f/{token}  ◀── JSON + SSE ───────────┤
 Admin browser ──────────▶ admin /           ◀── JSON (session cookie) ┘
 Home Assistant ── control webhook / (later) MQTT ──▶ server ──SSE──▶ kiosk
```

## Server (`apps/server`)
- **Config:** env vars (`APP_URL`, `APP_SECRET`, `DATA_DIR`, `IMMICH_URL` default, `AUTH_MODE`, `OIDC_*`,
  `FRAME_ANCESTORS`, `IMAGE_CACHE_MB`, `ACTIVITY_POLL_MS`). `IMMICH_ALBUM_IDS` optionally limits the
  server to a comma-separated list of album UUIDs, used to isolate the live test fixture.
- **DB** (`node:sqlite`, WAL, migrations in code): `users`, `sessions`, `oidc_pending`, `frames`,
  `frame_albums`, `assets`, `album_assets`, `people`, `shown`, `frame_status`, `activity_seen`.
  - `frames` holds `immich_url`, `api_key_enc` (AES-GCM) and `settings` (JSON validated by zod, matching
    `FrameSettings` in `packages/shared`).
- **Immich client:** typed from the spec snapshot. Pagination follows `docs/immich-api.md`. Has timeouts,
  retries with backoff, and a concurrency limit.
- **Sync worker:** per frame, every `SYNC_MINUTES` (default 5) and on demand.
  1. List albums visible to the frame user.
  2. Apply exclusions and overrides.
  3. Page through each album's assets (`withExif`, `withPeople`).
  4. Upsert assets and album membership, recording `first_seen_at`. The first sync of a frame seeds
     everything as old.
  5. Mark disappeared assets `gone_at`.
  6. Resolve uploader names from `albumUsers`.
- **Collections** (`collections/*.ts`, pure functions over the asset table plus "now"): `new`,
  `on_this_day`, `birthday`, `album_story`, `occasion`, `trip`, `vintage`, `mix`. Each yields candidate
  chapters with a priority and a size range. See decision 0004.
- **Scheduler:** builds a rolling **programme**, a queue of chapters, per frame.
  - New photos (24 h window) lead a fresh programme, without padding from other collections. In a
    paginated programme they recur no sooner than 45 estimated minutes and six intervening chapters.
    The estimate is nine seconds per photo at normal tempo, independent of themes or client playback.
  - On-this-day uses the frame's timezone for today's date and the photographer's local date for photos.
  - Mix chapters have no title or subtitle.
  - On-this-day and birthday chapters appear a few times per day.
  - Album stories, trips and occasions are mixed with `mix` chapters.
  - Recently shown assets are down-weighted (`shown` table, reported by the kiosk).
  - Deterministic with a seed for tests.
- **Image proxy:** `GET /api/f/{token}/photo/{assetId}` streams Immich `preview` (≤1440 px). It refuses
  assets outside the frame's set and keeps an on-disk LRU cache. Headers: `Cache-Control: private,
  max-age=86400`, `ETag` = thumbhash.
- **Activity:** proxies list/create/delete as the frame user, choosing an album that contains the asset
  and has activity enabled. A **live poller** (per frame, `ACTIVITY_POLL_MS`, default 60 s) diffs album
  activity and pushes new likes and comments by others to kiosks over SSE.
- **Control and status:** `POST /api/control/{frameId}` (bearer control token per frame) → SSE to kiosks.
  The kiosk reports status every minute.
- **Auth:** decision 0003.

## Kiosk HTTP API (contract between server and kiosk; types in `packages/shared`)
All are under `/api/f/{token}`. A wrong token returns 404 `{error:"unknown_frame"}`.

| Method & path | Body / query | Returns |
|---|---|---|
| `GET /config` | – | `KioskConfig` |
| `GET /programme` | `?after={chapterId}&count={n≤10}` | `ProgrammePage` |
| `GET /photo/{assetId}` | – | JPEG/WebP preview (asset must be in the frame's set) |
| `GET /activity` | `?assetId=` | `PhotoActivity` |
| `POST /activity` | `CreateActivityRequest` | `FrameActivity` |
| `DELETE /activity/{id}` | – | 204 (only `isMine`) |
| `POST /shown` | `ShownReport` | 204 |
| `POST /status` | `FrameStatusReport` | 204 |
| `GET /events` | SSE | `FrameEvent` stream (event name = `type`); 25 s heartbeat comment |

The kiosk page itself is `GET /f/{token}`. The server serves `apps/kiosk/dist/index.html` for any token
and the kiosk resolves the token client-side. Static assets are served from `/kiosk/assets/*`.

Dev: `npm run dev` runs the server on :3000 and the kiosk on Vite :5174, which proxies `/api` to :3000.
The fake Immich runs on :3901.

## Kiosk (`apps/kiosk`)
- Vanilla TS. It boots from `/f/{token}`:
  1. Fetch `config` and the first `programme` page.
  2. Load the theme(s).
  3. Run the **director**.
- **Director:** pulls chapters, asks the active theme to `planScenes`, preloads and decodes, then calls the
  theme's `enter(scene, previous)`. Holds each scene for `dwell × tempo`.
  - At chapter boundaries it may switch themes (content matching, the evening schedule, or an album
    override) with an engine-level chapter transition.
  - Handles pause, resume, next, hidden pages, and SSE commands.
- **Stage and backends:** decision 0007. The DOM backend comes first, with an optional WebGL effect overlay.
- **Engine services for themes:** image loader and LRU, FLIP and motion helpers (respecting the `motion`
  setting), effect overlay, i18n and date formatting, a focus-mode host, a toast host, and a seeded RNG.
  See `docs/themes.md`.
- **Focus mode:** engine-owned flow (open, pause, like, comments, quick replies, send, close). It is skinned
  by the theme via CSS custom properties and an optional theme renderer.
- **Resilience:**
  - on fetch errors, keep showing cached chapters;
  - reload itself when the server's build id changes;
  - Screen Wake Lock where available;
  - pixel-shift protection: no static chrome stays put for hours.

## Admin (`apps/admin`)
React. Screens: onboarding, login, frames, frame detail, users, instance. Frame detail covers:
- the Immich key with a deep link and permission checklist;
- albums (auto-included, exclude toggle, theme override);
- theme and settings;
- the display URL and token rotation;
- the HA control token and YAML snippet;
- live status and a preview of the frame.

## Testing
- Unit tests (Vitest): collections, scheduler, pagination, crypto, auth.
- Integration: the server against `tools/fake-immich`, which behaves per `docs/immich-api.md`.
- E2E (Playwright): `npm run e2e` covers boot at 1480×1040 and 560×560, like/comment round-trips,
  an SSE activity toast and a newly synced chapter against fake Immich. Opt-in `npm run e2e:live`
  repeats browser boot and activity round-trips against the isolated real fixture album and verifies
  cleanup directly against Immich. See [`tools/e2e`](../tools/e2e/README.md).
- Harness: `tools/harness` renders every theme × scene × collection × viewport, then screenshots and checks
  for console errors and layout overflow.
- Soak: kiosk runs for 30 min accelerated. Heap and DOM-node growth are asserted.