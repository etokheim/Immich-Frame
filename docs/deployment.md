# Deployment

The image builds all npm workspaces and runs the bundled Hono server as the unprivileged `node`
user on Node 24 LTS. The server serves the kiosk and admin SPA from the same origin. Use a single
replica and keep `/data` on a persistent local volume (SQLite WAL, the preview cache and the live photo clips).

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
DB depend on `APP_SECRET`; back up that secret separately. The image and clip caches (`cache/`, `clips/`) can be rebuilt. For bind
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
| `CLIP_CACHE_MB` | `512`; on-disk limit for converted live photo clips, separate from `IMAGE_CACHE_MB`. `0` keeps none on disk (clips are converted again for each showing) and removes existing ones at startup |
| `FFMPEG_PATH` | `ffmpeg` (found on `PATH`; included in the image). Without a working ffmpeg live photos are shown as stills. Use ffmpeg 8 or newer: older versions work but show HDR clips with dull colours |
| `VINTAGE_BEFORE_YEAR` | `2000`; photos taken before this year are eligible for vintage chapters |
| `ADMIN_DIST`, `KIOSK_DIST` | `apps/admin/dist` and `apps/kiosk/dist`; overrides for custom build locations |
| `BUILD_ID` | Optional immutable build identifier; generated per process when unset |
| `NODE_ENV` | `production` in the image; production settings require an explicit `APP_SECRET` |
| `AUTH_MODE` | `local`, `oidc` or `both`; defaults to `local` |
| `AUTH_ALLOW_LOCAL_BREAK_GLASS` | `false`; in `oidc` mode the default password policy becomes `admins` (password sign-in for administrators only) instead of `off`. Does not enable local onboarding. |
| `AUTH_PASSWORD_LOGIN` | Unset (default). `all`, `admins` or `off` pins the password sign-in policy and locks it in the admin; set `all` to recover when locked out. Ignored with `AUTH_MODE=local` (always `all`). |
| `OIDC_ISSUER` | Required for `oidc`/`both`; HTTPS issuer URL (not the discovery document URL) |
| `OIDC_CLIENT_ID` | Required for `oidc`/`both` |
| `OIDC_CLIENT_SECRET` | Required for a confidential client (`client_secret_basic`); omit for a public client with PKCE |
| `OIDC_SCOPES` | `openid profile email groups`; space-separated, must include `openid`; use scopes configured at the provider |
| `OIDC_BUTTON_TEXT` | `Logg inn med SSO` |
| `OIDC_ALLOWED_EMAILS` | Optional comma-separated verified email allowlist, case-insensitive |
| `OIDC_ALLOWED_GROUPS` | Optional comma-separated allowlist matched against string values in the `groups` claim, case-sensitive |
| `OIDC_ADMIN_GROUPS` | Optional comma-separated `groups` values that grant admin; when configured, every successful OIDC login reconciles the user's role, including demotion of the last SSO admin |
| `OIDC_LINK_EXISTING` | Deprecated (use «Kopla til» in «Kontoen min»). `off` (default) or `email`; links exactly one existing local account by an admin-assigned email and a matching verified OIDC email |

Boolean flags accept `true`/`false` or `1`/`0`. Set environment values on the service, not only in
Compose's interpolation environment; uncomment the OIDC variables in the example as needed.

## Live photos: memory, disk and licence

The server converts the motion clips of live photos with ffmpeg ([decision 0022](decisions/0022-live-photos.md)), one at a
time, on first showing.

- **Memory:** ffmpeg is a second process in the same container. Peak resident memory measured on x86-64 with 3 s, 30 fps
  HEVC clips and the image's ffmpeg 9.1 (Ubuntu's 8.0.1 in parentheses):

  | Clip | Peak |
  |---|---|
  | 1440×1080, 8-bit | 138 MiB (161) |
  | 1440×1080, 10-bit | 153 MiB (178) |
  | 1920×1440, 10-bit (the largest accepted) | 179 MiB (203) |

  The idle server itself used about 95 MiB with an empty database, and grows with the library. **Set a container memory
  limit of at least 512 MiB;** 320 MiB leaves little or no margin. On Kubernetes with cgroup v2, running out can
  restart the whole container rather than only stop ffmpeg.
- **CPU:** about 3 CPU seconds per clip on the development machine, at low priority. Each clip is converted once
  while it stays in the cache.
- **Disk:** `CLIP_CACHE_MB` on top of `IMAGE_CACHE_MB`. The bit rate is capped at 4 Mbit/s, so a clip is at most about
  3.5 MB. Conversion needs up to about 70 MB more for temporary files, also under `DATA_DIR`.
- **Licence:** the image copies the `ffmpeg` binary from
  [`mwader/static-ffmpeg:9.1-1`](https://github.com/wader/static-ffmpeg), pinned by digest. It is built with
  `--enable-gpl --enable-version3` (x264, x265), so that binary is under the **GPL v3 or later**. The server runs it as a
  separate program. Whoever distributes the image must meet the GPL's terms for ffmpeg, such as offering its source.
  H.264 and HEVC may also be covered by patents in some countries.

## OIDC

- Register the exact callback `/api/auth/oidc/callback` under `APP_URL`. Use authorization code with
  S256 PKCE and the provider's discovery issuer, including its path. Start sign-in from the app.
- Accounts are keyed by `(issuer, subject)`. The app creates and updates users **just in time** at
  sign-in: display name and email are copied from claims, and `preferred_username` is used when it
  doesn't conflict. Profile email is informational unless the provider verifies it. Pre-provisioning
  users without sign-in would require SCIM, which is not implemented.
- If both allowlists are configured the identity must satisfy both. Each group list matches any one
  name, case-sensitively. If `OIDC_ADMIN_GROUPS` is set, only those groups grant OIDC admin, even on
  an empty database. Otherwise the first user on an empty database becomes admin and later roles
  can be managed in the app. Keep a separate, tested local admin in `both` mode or explicitly enable
  `AUTH_ALLOW_LOCAL_BREAK_GLASS=true` in `oidc` mode; never link the recovery account.
- Group and allowlist changes are checked at sign-in. A callback with a verified identity that fails
  the allowlist revokes that user's sessions, as does a role change during login. Where the IdP
  blocks login before the callback or a user doesn't sign in again, existing OIDC sessions expire
  within 24 hours (no sliding renewal). Upgrading to this schema signs out pre-existing SSO sessions
  once. App logout does not log out of the IdP; frame display/control tokens are separate.

### Authentik

Create an application named **Immich Family Frame**, slug `immich-frame`, with an OAuth2/OpenID
provider. Use **Confidential**, token endpoint authentication `client_secret_basic`, the
**Authorization Code** grant with S256 PKCE, and a **strict** redirect URI:
`https://frame.tokhe.im/api/auth/oidc/callback`. Select an **RSA signing key** (e.g. Authentik's
self-signed certificate/key pair for RS256, not the client secret), include claims in the ID token,
and use **per-provider issuer mode** with `OIDC_ISSUER=https://authentik.tokhe.im/application/o/immich-frame/`.
Choose **Based on user UUID** for the subject (hashed user ID is also stable); don't use email or
username and don't change the issuer or subject mode after users have signed in.

Select the default `openid`, `profile`, and `email` mappings and set `OIDC_SCOPES=openid profile email`:
Authentik's default `profile` mapping emits group names in `groups`. If using customized mappings,
ensure `groups` is a list of group names and request a separate `groups` scope only if you defined it.
Set `OIDC_ALLOWED_GROUPS=immich-frame-users` and assign members in Authentik (also bind that group to
the Authentik application, so others are stopped before the frame). Leave `OIDC_ADMIN_GROUPS` unset to
manage admins in the frame's **Users** screen: SSO logins then keep the role set there, new SSO users
start as users, and the very first account of an empty instance becomes admin. Set it only if Authentik
should own admin rights; then every login reconciles the role from the groups.

**Linking existing accounts:** each person signs in with their existing account and chooses
**Kontoen min → Kopla til** (decision 0021). The SSO round trip attaches the identity to that account;
username, password, role, frames and keys stay. If the person already signed in with SSO and got a
separate account, and that account is unused (no frames, no saved Immich keys, not an admin), the app
offers to delete it and take its identity over; otherwise it refuses and an admin must delete it first.
Afterwards the person may keep the password as a second sign-in method or remove it.

**Deprecated email linking:** Keep it off. Authentik's default email mapping returns
`email_verified: false`. Enable linking only after deploying a provider mapping backed by an actual
email-verification process (never return `true` for arbitrary profile addresses). Then, in app **Users**,
enter the verified address on each intended local account and set `OIDC_LINK_EXISTING=email` for the
migration. The first matching SSO login preserves the account ID, frames, and Immich keys, logs the
link, revokes old sessions, and converts that account to SSO-only. Disabling linking afterwards does
not undo links. Stage before first SSO login: already-provisioned SSO users aren't merged with locals.

## Password sign-in and recovery

With SSO configured, **Instansen → Innlogging** sets who may still sign in with a password: everyone,
administrators only (recommended: a fallback when the IdP is down) or nobody. Restricting it requires
the acting admin to have SSO linked and the provider to answer discovery at that moment, and it signs
out accounts that lose their last sign-in method. The default follows `AUTH_MODE` (`both` → everyone;
`oidc` → administrators with `AUTH_ALLOW_LOCAL_BREAK_GLASS=true`, else nobody). `AUTH_PASSWORD_LOGIN`
pins the value and locks the admin control.

Locked out (SSO down and password sign-in off)? Either set `AUTH_PASSWORD_LOGIN=all` and restart, or run
inside the container, which takes effect at once:

```sh
node apps/server/dist/server.mjs auth password-login all   # or admins | off | default
```

## Home Assistant

`FRAME_ANCESTORS` is a browser policy, not authentication. The HA iframe uses the display-token URL;
HA's commands and state polling use the separate bearer control token. The frame admin page generates
YAML that references this token with `!secret`. See the [Home Assistant setup guide](home-assistant.md)
for dashboard, REST and automation examples. Rotate the appropriate token if it is exposed.
