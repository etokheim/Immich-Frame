# 0021 — Sign-in methods: link SSO to an account; password policy in the admin

Status: accepted (2026-12-17)

## Context

With Authentik enabled, a family member who signs in with SSO gets a new, empty account next to their
existing password account. The only way to join them was email linking (`OIDC_LINK_EXISTING=email`),
which needs provider-verified addresses that Authentik's default mapping does not give, staging by an
admin, and turned the account SSO-only. The owner also wants SSO to become the main way in, with the
password route reduced or turned off from the admin, recoverable from the server.

## Decision

- **Link identities, not accounts.** A signed-in user chooses «Kopla til» in «Kontoen min»; the SSO round
  trip carries the account id (pending OIDC state) and the callback checks that the same session is still
  signed in, then attaches `(issuer, subject)` to that account. Proving both credentials in one flow is the
  usual pattern (GitHub, Grafana, Nextcloud) and needs no verified email. Username, password, role, frames
  and keys stay; SSO logins of an account that has a password no longer rename it.
- **Take over an unused duplicate.** If the identity already belongs to another account that is unused
  (role `user`, no frames, no saved Immich keys), the callback stores a single-use, 10-minute take-over
  (cookie scoped to the take-over endpoint, bound to the account) and the page asks to delete the other
  account. Accounts in use are never merged; an admin deletes or empties them first. A general merge of
  frames between two used accounts was left out as rarely needed and easy to get wrong.
- **Both methods, or either.** An account may have a password, an SSO identity, or both. «Kopla frå» is
  refused when the password is not a usable method; «Fjern passordet» (current password required) is
  refused without an SSO identity.
- **Password policy in the admin.** `all | admins | off`, stored in `instance_settings` (migration 13),
  default from `AUTH_MODE` and break-glass. Only with SSO configured. Restricting needs the acting admin to
  have SSO linked and a live discovery check, and signs out accounts that lose their last method. SSO itself
  stays an environment setting: the provider and its secret live in GitOps, and turning SSO off from a web
  page could lock out SSO-only accounts.
- **Recovery** without a working sign-in: `AUTH_PASSWORD_LOGIN` (wins and locks the admin control) or
  `node apps/server/dist/server.mjs auth password-login all` inside the container (no restart).
- Email linking stays for compatibility but is deprecated.

## Consequences

- The login page puts SSO first under `admins`, with the password form folded as the administrators'
  fallback; under `off` it shows only SSO.
- `AdminUser` gains `password` and `sso`; `authProvider` is `oidc` only for SSO-only accounts.
- Tests: server integration (link, take-over, refusal, policy guards, env lock, CLI) and a browser e2e
  against an in-process fake OIDC provider (`tools/e2e/src/sso.test.ts`).
