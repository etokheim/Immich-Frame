# Deployment

The image builds all npm workspaces and runs the bundled Hono server as the unprivileged `node`
user on Node 24 LTS. The server serves the kiosk and admin SPA from the same origin. Use a single
replica and keep `/data` on a persistent local volume (SQLite WAL and the preview cache).

```sh
# Save this value securely; reuse it on every restart and restore.
export APP_SECRET="$(openssl rand -hex 32)"
export APP_URL=https://frame.example.org
export TRUST_PROXY=true
export FRAME_ANCESTORS="'self' https://ha.example.org"
docker compose -f docker-compose.example.yml up -d --build
```

The example binds `127.0.0.1:3000` on the host for a reverse proxy. For a proxy on the Docker network,
remove the host port mapping and forward to `frame:3000`. Use HTTPS for all external traffic. Set the
exact browser-visible `APP_URL` (scheme, host, and port). Serve the whole instance at `/`, not under a
path prefix. Keep SSE responses unbuffered and allow idle periods longer than the 25-second heartbeat.
When `TRUST_PROXY=true`, only allow access from the trusted proxy; it must overwrite `X-Forwarded-For`
with one trusted client IP and `X-Forwarded-Proto` with `http` or `https`. Do not pass through incoming
client values or append a chain. Without proxy trust, rate limiting uses the peer socket address.
Avoid logging request bodies, cookies or authorization headers at the proxy. Redact the `/f/…`
and `/api/f/…` token path segments and OIDC callback query parameters from access logs.

`GET /api/health` is the unauthenticated container health check. Back up the SQLite database using a
consistent snapshot or stop the container before copying the data volume. The keys encrypted in the
DB depend on `APP_SECRET`; back up that secret separately. The image cache can be rebuilt. For bind
mounts, make the data directory writable only by the container's `node` user (UID/GID 1000 in this image).
Restrict access to an empty instance until the first administrator is registered, especially with local
onboarding or permissive SSO policies.

## Environment

| Variable | Default / behavior |
|---|---|
| `APP_URL` | `http://localhost:3000`; external origin for Origin checks, Secure cookies, display links, HA YAML and OIDC callback |
| `APP_SECRET` | Required (at least 32 characters); use high-entropy random text, not a password. Only `NODE_ENV=development` permits a fixed development default. |
| `DATA_DIR` | `data/` in the checkout; `/data` in the image |
| `HOST`, `PORT` | `127.0.0.1`, `3000` outside Docker; `0.0.0.0`, `3000` in the image |
| `TRUST_PROXY` | `false`; explicitly trust the proxy's single `X-Forwarded-For` IP and `X-Forwarded-Proto: https` |
| `FRAME_ANCESTORS` | Space-separated CSP `frame-ancestors` values (`'self'`, exact HTTP(S) origins, or `'none'` alone). Defaults to `'self'` plus `HA_ORIGIN` if set. Applies to both pages. |
| `HA_ORIGIN` | Optional Home Assistant origin, used only when `FRAME_ANCESTORS` is unset |
| `IMMICH_URL` | Default Immich base URL for frames, without `/api`; only an app admin can specify a new per-frame endpoint |
| `IMMICH_ALBUM_IDS` | Optional comma-separated album UUID filter for isolated fixtures; leave unset to use every visible album |
| `SYNC_MINUTES` | `5`; automatic sync interval per configured frame |
| `ACTIVITY_POLL_MS` | `60000`; Immich activity poll interval per frame |
| `IMAGE_CACHE_MB` | `512`; on-disk preview cache limit |
| `VINTAGE_BEFORE_YEAR` | `2000`; photos taken before this year are eligible for vintage chapters |
| `ADMIN_DIST`, `KIOSK_DIST` | `apps/admin/dist` and `apps/kiosk/dist`; overrides for custom build locations |
| `BUILD_ID` | Optional immutable build identifier; generated per process when unset |
| `NODE_ENV` | `production` in the image; production settings require an explicit `APP_SECRET` |
| `AUTH_MODE` | `local`, `oidc` or `both`; defaults to `local` |
| `AUTH_ALLOW_LOCAL_BREAK_GLASS` | `false`; in `oidc` mode allows login of local **admins** only, and lets an admin provision a local recovery admin. Does not enable local onboarding. |
| `OIDC_ISSUER` | Required for `oidc`/`both`; HTTPS issuer URL (not the discovery document URL) |
| `OIDC_CLIENT_ID` | Required for `oidc`/`both` |
| `OIDC_CLIENT_SECRET` | Required for a confidential client (`client_secret_basic`); omit for a public client with PKCE |
| `OIDC_SCOPES` | `openid profile email groups`; space-separated, must include `openid`; use scopes configured at the provider |
| `OIDC_BUTTON_TEXT` | `Logg inn med SSO` |
| `OIDC_ALLOWED_EMAILS` | Optional comma-separated verified email allowlist, case-insensitive |
| `OIDC_ALLOWED_GROUPS` | Optional comma-separated allowlist matched against string values in the `groups` claim, case-sensitive |
| `OIDC_ADMIN_GROUPS` | Optional comma-separated `groups` values that grant admin; if set, roles are reconciled on each successful OIDC login except that the last admin is not demoted |

Boolean flags accept `true`/`false` or `1`/`0`. Set environment values on the service, not only in
Compose's interpolation environment; uncomment the OIDC variables in the example as needed.

## OIDC / Authentik

1. Register the **exact** callback `https://frame.example.org/api/auth/oidc/callback`. Enable the
   authorization-code flow with S256 PKCE and use the provider's discovery issuer (including its path).
2. Configure claims for verified `email` and/or `groups`. The app consults UserInfo when needed and
   verifies it belongs to the same subject. With both allowlists configured, the account must satisfy
   **both**; a group list matches if at least one value is present. Empty lists impose no restriction.
3. Start sign-in from the app, not from a bookmarked provider callback. The first successful account on
   an empty database becomes admin. Accounts are keyed by `(issuer, subject)` and never linked to local
   users by email or name. With no admin group mapping, later OIDC accounts start as ordinary users
   and can be promoted in the app.
4. For emergency access in `oidc` mode, enable break-glass and provision and test a separate local admin
   while you can still sign in. For immediate revocation of a departed SSO user, also remove their
   provider access or app allowlist membership: deleting the user removes app sessions and owned frames,
   but an identity that retains login permission can provision a new account. Provider-side changes are
   checked on sign-in, not on every request. App logout does not sign out of the IdP.

## Home Assistant

`FRAME_ANCESTORS` is a browser policy, not authentication. The HA iframe uses the display-token URL;
HA's commands and state polling use the separate bearer control token. The frame admin page generates
YAML that references this token with `!secret`. See the [Home Assistant setup guide](home-assistant.md)
for dashboard, REST and automation examples. Rotate the appropriate token if it is exposed.
