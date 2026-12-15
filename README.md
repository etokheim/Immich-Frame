# Immich Family Frame

A self-hosted, always-on family photo frame for [Immich](https://immich.app). It is built for Home
Assistant dashboards and tablets: themed scenes with several photos at a time, likes and comments written
back to Immich, and "new today", "on this day", birthday and album-story chapters. The UI is in Nynorsk.

**Status:** v2 rewrite in progress. See `docs/plan.md`.

- Decisions: `docs/decisions/`
- Architecture and HTTP API: `docs/architecture.md`
- Immich API facts (verified): `docs/immich-api.md`
- Writing themes: `docs/themes.md`
- Design references: `design/sketches/`

## Development
```bash
npm ci
npm run typecheck
npm test
npm run dev        # server :3000 + kiosk :5174 + fake Immich :3901
npm run e2e        # Playwright against the fake Immich
npm run harness    # theme screenshots at the target viewports
```
