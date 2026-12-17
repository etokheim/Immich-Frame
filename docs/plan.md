# Implementation plan (v2)

Status legend: ☐ todo · ◐ in progress · ☑ done (verified, merged).
Each phase is a branch and a PR to `master`, merged by the orchestrator after verification (decision 0011).
Model split: **[O]** Opus (visual/design), **[C]** Codex (server, integration, tests, tooling).

## Phase 0: Direction ☑
Three mockups (`design/sketches/`), the decisions in `docs/decisions/`, the Immich facts verified in
`docs/immich-api.md`, and the contracts (`packages/shared`, `packages/theme-api`).

## Phase 1: Foundation ☑
Goal: a frame that shows real Immich photos from the test album in Galleriveggen, end to end, with tests.
- [C] `apps/server`:
  - config, `node:sqlite` DB + migrations, local auth and onboarding (first user = admin);
  - frames CRUD with encrypted API keys;
  - Immich client (typed, paginated per `docs/immich-api.md`);
  - sync worker with first-seen tracking;
  - collections `new`, `on_this_day` and `mix`, plus a scheduler producing `ProgrammePage`;
  - photo proxy with disk cache;
  - activity proxy (list/create/delete own);
  - kiosk config, programme, shown and status endpoints;
  - SSE events endpoint (activity poller, control endpoint);
  - serves the built kiosk at `/f/:token`.
- [C] `tools/fake-immich`: in-memory Immich serving the endpoints we use, with shapes matching the
  v3.4.2 spec, including its quirks (e.g. `nextCursor: null` with `nextPage`). Seeded from
  `design/sketches/assets`.
- [C] Tests: Vitest unit and integration (server ↔ fake Immich); a live smoke script against
  the live test Immich (`LIVE_IMMICH_URL`) with the scoped key.
- [O] `apps/kiosk`:
  - engine: director, DOM stage, image LRU, motion/FLIP helpers honouring motion levels, WebGL effect
    overlay;
  - focus mode with like/comments/quick replies/send;
  - toast host, SSE client, status/shown reporting, empty/offline/error states, wake lock.
- [O] `themes/galleriveggen`: scenes `salong`, `diptyk`, `hovud`, `ein-dag-som-i-dag`, `nye-bilete`;
  transitions re-hang (FLIP), light sweep, ink wash (overlay). Fixes the sketch's review issues:
  - the comment panel at 860×560;
  - date and caption legibility at distance;
  - the ink transition must not cover faces mid-way.
- [O] `tools/harness`: renders scenes from fixture chapters at the decision 0006 viewports and takes
  screenshots.
- Kiosk status (branch `p1-kiosk`): engine, Galleriveggen and harness implemented; harness green at all
  five viewports (focus e2e vs mock 9/9); smoke-tested against the `p1` server + fake Immich (wall, like,
  comment). Open: real-device check on the Surface Pro 2; content-matched theme switching (Phase 3).
- [C] Playwright e2e against fake Immich: create a frame via the API, open the kiosk, see ≥ 2 photos on
  screen, like and comment round-trip, SSE activity toast.
- Exit criteria:
  - typecheck, unit and integration tests green;
  - e2e green;
  - harness screenshots reviewed;
  - live smoke against the test Immich (scoped key) shows the album in the kiosk;
  - like and comment visible in Immich.

## Phase 2: Admin UI and polish ☑
- [O] `apps/admin`, React, Nynorsk:
  - onboarding, login, frames, frame detail (key deep link and permission checklist, albums with
    exclude/theme override, theme and settings, display URL/rotate, HA control snippet, live status,
    preview);
  - users management.
  - Built on `p2-admin`: all screens above plus my account and read-only instance info (`GET /api/instance`).
    Playwright `tools/e2e/src/admin.test.ts` covers the full setup flow against fake Immich, including the
    missing-permission key path; screenshots in `tools/harness/out/admin/` (curated `review/`).
- [C] OIDC (Authentik) per instance, login rate limiting, `FRAME_ANCESTORS`, CSP; Docker image (Node 24,
  single image); local verification (`npm run verify`; GitHub CI on demand only, decision 0011).
- [O] Galleriveggen polish from a real-device check on the Surface Pro 2 (needs the owner to open the URL;
  fps reported via status).

## Phase 3: Collections and content-matched themes ☑
- [C] Collections `birthday` (per-frame registrations; Immich people are optional), `album_story`,
  `occasion` (date + album-name keywords), `trip` (time/place clustering), `vintage`; deterministic
  scheduling and repeat avoidance, admin programme preview, and tests with synthetic libraries.
- [O] Director: theme matching by affinities at chapter boundaries, rate-limited, with chapter transitions;
  album theme overrides.

## Phase 4: Kino and evening mode ☑
- [O] GL backend (tiles as quads, full-frame shader transitions: light leak, liquid glass, noise wipe,
  zoom-through, tile morph) and the `kino` theme from sketch B, with the review fixes (light leak must not
  burn out faces; the comment panel must not clip).
- [C] Evening schedule and dimming, the HA control endpoint documented with HA YAML (rest_command), and
  status sensors. MQTT discovery is optional and later.

## Navigation and overview ☑
Owner request: quick next/previous, a pause button, a home screen to browse and see likes/comments.
- Decisions 0012 (swipe + control bar, per-display pause, idle resume), 0013 (notifications), 0014 (overview).
- [C] Server: `notifications` table fed by the activity poller, per-frame seen seq, `/overview/recent`,
  `/timeline`, `/notifications`, `/notifications/seen`, thumbnail proxy
  size, per-frame rate limit; integration tests.
- [O] Kiosk: director `prev()` with history, NavHost (swipe/keys/control bar/status cluster),
  NotificationModel, OverviewHost; Theme API additions (additive in v1); admin `pauseMinutes` setting.
- Verified: unit/integration tests, Playwright e2e against fake Immich (swipe, controls, per-display pause,
  badge, overview, seen), harness navigation step at the five viewports for Galleriveggen and Kino.
- Open: real-device check on the Surface Pro 2 (swipe feel inside the HA iframe, overview scroll
  smoothness, legibility at 2 m); live check against the test Immich user (notifications from a second
  test user); Kino's default badge corner slightly overlaps the top-right photo in some layouts (a theme
  could set `--chrome-badge-*` or render its own).

## Phase 5: More themes ☑
- [O] Kjøkkenbordet (sketch C, with review fixes: calmer wood, larger photos, chrome kept clear of prints),
  Lysbilete (slide projector, vintage affinity), Stille (calm single photo), and Bursdag and Jul (occasion
  themes). Merged in round 3 (PR #5) and deployed in image `sha-b9eca8b`.

## Phase 6: Operations ☑
- ☑ GitOps deployment to the homelab `workstation` cluster at [frame.tokhe.im](https://frame.tokhe.im).
- ☑ Nightly encrypted SQLite backup.
- ☑ Kiosk service worker (app shell and last six programme chapters) and accelerated browser soak
  against fake Immich: merged in PR #4 and deployed. The soak runs as part of local `npm run verify`
  (decision 0011); GitHub CI is on demand only.

## Round 4
- Per-display pause only; remove frame-wide pause and its Home Assistant commands/state.
- Focus sheet: separate close and Like/likers; hide behind the overflow menu with confirmation.
- Overview v2: Nytt, Album, Likt, Varsel and Skjulte (decision 0020; likes mirror in migration 11).
- Per-device settings from the overview gear and admin «Einingar»; split appearance and evening
  settings (decision 0019; devices and appearance backfill in migration 10).
- Admin UI polish: shared segmented controls and optically centred step badges.
- Authentik SSO: verified-email linking of existing accounts, profile/role sync and 24-hour SSO sessions
  (migration 12; linking stays off until the owner stages accounts).
- Wall Surfaces run with a device override of motion «ingen» (fan noise): scenes only crossfade and nothing
  animates while a scene holds; an e2e test asserts every theme is idle (no rAF, no running animation).

## Privacy and testing
The production frame holds the household’s private library. Agents test only against fake Immich or
a local test server with Hermes test users, never against the production frame.

## Progress log
- 2026-12-14: server + kiosk + Galleriveggen + harness merged into `redesign/v2` (tests: server 17, kiosk 29,
  theme 10; harness clean at 5 viewports; live smoke vs real Immich passed). Live observation found:
  bare-wall mid-transition frame, meaningless mix title cards, inconsistent per-print dates, narrow hero
  caption column, `new` chapters padded with old photos and repeated too often. Fixes in progress (1b),
  plus full-stack Playwright e2e and live e2e.

- 2026-12-15: 1b fixes, Phase 2 (admin API + UI, OIDC, Docker, CI), Phase 3 collections and Phase 4 HA
  control merged; PR #2 merged to `master` (5eead91) with CI green. Fixed along the way: stuck ink
  transitions (superseded effect runs, animation watchdog), admin preview counted as a live screen,
  OIDC error redirects. Kino (GL backend + evening theme) in progress on `p4-kino`.
- 2026-12-15 (branch `feat/admin-round2`): admin round 2 — dark mode, saved/reused Immich keys,
  folded sections on configured frames, album mode «Alle album» with exclusions and new-album discovery
  rule, evening modes (system / Home Assistant scheme), hidden photos (admin + display endpoint), live
  preview with unsaved settings and viewport sizes; login gallery wall redrawn. Migrations 5–8.
- Known open theme items (closed 2026-12-17): the on-this-day edge and undersized pair companions were fixed
  in a23cd10. The 560×560 focus photo stays as is: the bottom sheet needs header, newest comment, quick
  replies and composer, and folding the quick replies would cost a tap on touch frames for a size no
  deployed display uses; landscape frames use the side panel.
- 2026-12-16 (round 3): PR #4 merged offline kiosk service-worker caching of the last six programme
  chapters, an accelerated Chromium soak against fake Immich, and near-duplicate spacing for Immich
  duplicate groups, stacks, and close captures from the same camera. PR #5 merged Kjøkkenbordet, Jul,
  Bursdag, Stille, and Lysbilete. Deployed image `sha-b9eca8b` to `frame.tokhe.im` via homelab #214.
  Verification now runs locally (`npm run verify`, decision 0011); GitHub CI runs on demand.

## Open questions / to verify
- ~~`people` for non-owner frame user~~ — verified: owner-only (docs/immich-api.md).
- ~~Real Surface Pro 2 frame rates~~ — good enough (owner, 2026-12-17); the wall Surfaces use motion «ingen» to
  keep the fan quiet.