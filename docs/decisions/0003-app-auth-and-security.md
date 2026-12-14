# 0003 — App authentication and security

**Decision.**
- The admin UI is protected by the app's own login:
  - The first account created on an empty install is an admin (onboarding at `/onboarding`). There is no
    default password.
  - Roles are `admin` (users, all frames, instance settings) and `user` (only their own frames).
  - Optional OIDC (e.g. Authentik) configured **per instance** (`OIDC_*` env). `AUTH_MODE=local|oidc|both`,
    with break-glass local login.
- Kiosk screens authenticate with an unguessable **display token** in the URL (`/f/{token}`). They are
  never behind interactive SSO, because IdPs cannot be framed in HA iframes. The token can be rotated.
  Possession of the URL means the holder can view the frame's photos and react as the frame user.
- Immich API keys are **encrypted at rest** (AES-256-GCM, key from `APP_SECRET`) and never sent to browsers.
- The asset proxy serves only assets that belong to the frame's current asset set. Responses are
  `Cache-Control: private`.
- Same-origin only: no CORS. Cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` behind HTTPS. Login is
  rate-limited. `FRAME_ANCESTORS` is configurable (default: self plus the configured HA origin).
- No third-party runtime requests from the kiosk. Fonts are self-hosted.
