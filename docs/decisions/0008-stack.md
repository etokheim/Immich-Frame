# 0008 — Stack and repo layout

- TypeScript monorepo with npm workspaces. Node ≥ 22.13 (Docker image: Node 24 LTS).
- `apps/server` — Hono; SQLite via built-in `node:sqlite` (no native build step); Immich client typed from
  the Immich OpenAPI spec (`openapi-typescript`, spec snapshot in `packages/immich-types`).
- `apps/kiosk` — vanilla TS engine plus bundled built-in themes (Vite).
- `apps/admin` — React admin UI (Vite).
- `packages/shared` — DTOs shared by server, kiosk and admin (programme, scene items, activity events).
- `packages/theme-api` — the Theme API types, documented in `docs/themes.md`.
- `themes/<id>/` — built-in theme modules.
- `tools/fake-immich` — a fake Immich server for tests, shaped by the real spec.
- `tools/harness` — theme harness: renders scenes with fixture data at the target sizes and screenshots them.
- Tests: Vitest (unit and integration), Playwright (e2e, harness, soak).
- The server serves the built kiosk at `/f/{token}` and the admin at `/`. Ships as one Docker image.
