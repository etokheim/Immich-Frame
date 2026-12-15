# 0011 — Workflow

- Work happens in phases (see `docs/plan.md`). Each phase has its own branch and a PR to `master`. The
  orchestrating agent merges once the phase is verified: unit and integration tests, e2e against the
  fake Immich, a live check against the test Immich user, and visual review of harness screenshots.
- Decisions are recorded in `docs/decisions/`. Superseded decisions are deleted (git keeps the history).
- Opus does design and visual work; Codex does server, integration, tests and tooling. This balances the
  two token budgets.
- Live Immich testing uses the Hermes test users and albums only. The owner's personal photos are off limits.
