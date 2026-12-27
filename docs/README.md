# Documentation index

| File | What it holds |
|---|---|
| `decisions/` | One file per **current, binding** decision (ADR-lite). Superseded decisions are deleted; git history keeps them. Change a decision in the same PR as the code that changes it. |
| `architecture.md` | How the system is put together. Kept in sync with the code. |
| `deployment.md` | Container setup, environment variables, reverse proxy and OIDC. |
| `immich-api.md` | Immich API facts **verified** against a real server (v4.0.1; facts only checked on v3.4.2 are labelled) or its source. Verify before relying on anything about Immich, and record it here. |
| `themes.md` | The Theme API contract and how to write and test a theme. |
| `plan.md` | Phased implementation plan and its status. |
| `../design/sketches/` | Phase 0 visual direction mockups: A Galleriveggen, B Kino, C Kjøkkenbordet. They are look-and-feel references, not production code. |

## Working rules
- Frame UI language is Norwegian Nynorsk (`nn`); every user-facing string goes through the i18n catalog.
- Immich access is by API key only. Never collect Immich passwords.
- Tests use the Hermes test users and albums only. Never touch the owner's personal photos.
- Don't claim a feature works until it has run against a real or faithfully mocked Immich. Report what was actually exercised.
- Performance budget: Surface Pro 2 in a Home Assistant iframe (decision 0006).
- Work happens on a branch per phase with a PR to `master`, merged once the phase is verified (unit tests, e2e and visual review).
- Model split: Opus for visual and design work (kiosk look, themes, admin UI, visual review); Codex for the server, Immich integration, tests, tooling, CI and Docker.
