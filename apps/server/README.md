# Frame server — Phase 1

Requires Node.js 22.13+. From the repository root:

```sh
npm install
npm run dev          # server :3000, fake Immich :3901, kiosk if installed
npm run dev:seed     # in another terminal; prints the kiosk URL
npm run typecheck
npm test
npm run build
```

`dev:seed` creates a local admin on an empty instance. Set `DEV_ADMIN_USERNAME` and `DEV_ADMIN_PASSWORD` to use chosen credentials. When onboarding is already complete, provide the existing admin password. The fake service and its mutation endpoints bind to loopback and are for development/tests only.

For a built server, run `npm run start -w @frame/server`. Set `APP_SECRET` to a stable random secret (at least 32 characters) and `APP_URL` to the public origin. HTTPS `APP_URL` enables secure session cookies. Set `HOST`/`PORT` for the bind address (defaults: `127.0.0.1:3000`), and make `DATA_DIR` persistent and private (SQLite DB and preview cache). Optional settings: `IMMICH_URL` (default upstream), `SYNC_MINUTES` (5), `IMAGE_CACHE_MB` (512, 0 disables caching), `FRAME_ANCESTORS` (space-separated origins; defaults to `'self'` plus `HA_ORIGIN` if specified), `KIOSK_DIST`, and `BUILD_ID`. Phase 1 supports `AUTH_MODE=local`; OIDC is deferred. An instance administrator can set a new Immich URL; a regular frame owner can set or replace the key for the configured URL without changing the destination.

## JSON administration API

| Method | Path | JSON body (if any) |
| --- | --- | --- |
| GET/POST | `/api/auth/onboarding` | POST: `{username,password}` |
| POST | `/api/auth/login` | `{username,password}` |
| GET / POST | `/api/auth/me` / `/api/auth/logout` | — |
| GET/POST | `/api/frames` | POST: `{name}` |
| GET/PATCH/DELETE | `/api/frames/:frameId` | PATCH: `{name?, settings?}` (`FrameSettings` in full) |
| PUT | `/api/frames/:frameId/immich` | `{url?,apiKey}` (`GET /users/me` validates the key) |
| GET | `/api/frames/:frameId/albums` | — |
| PATCH | `/api/frames/:frameId/albums/:albumId` | `{excluded?,themeId?}` (`null` clears the override) |
| POST | `/api/frames/:frameId/sync` | — |
| POST | `/api/frames/:frameId/rotate-display-token` | — |
| POST | `/api/frames/:frameId/rotate-control-token` | — |
| GET/POST | `/api/users` | POST: `{username,password,role?}`, admin only |
| DELETE | `/api/users/:id` | Admin only; cannot delete the current user |

The onboarding and login routes issue a session cookie. Frame owners can manage their own frames; admins can manage all frames. Mutations from browsers must be same-origin. See [architecture](../../docs/architecture.md#kiosk-http-api-contract-between-server-and-kiosk-types-in-packagesshared) for the kiosk contract. `POST /api/control/:frameId` takes a shared `ControlCommand` and the frame's distinct control token as `Authorization: Bearer …`.

On-demand sync returns `{assets,added}`. A failed sync leaves the last successfully indexed catalogue intact and records a sanitized error for the admin. A first sync seeds assets as old. The programme uses a hard repeat window of up to 24 photos; it shortens that window for small libraries. A library with fewer than three photos can still play. New chapters contain exclusively photos seen for the first time in the past 24 hours, even if there are only one or two. They lead a fresh programme and repeat only after 45 minutes of estimated programme time and at least six intervening chapters. Mix chapters have no title or subtitle.

`npm run e2e` exercises the production build with fake Immich. `npm run e2e:live` is opt-in: it uses the designated fixture album and external scoped key, creates and verifies a like and a comment in Immich, then verifies cleanup. `npm run live:smoke` is the HTTP-only live check. Neither `npm test` nor `npm run e2e` uses live credentials.
