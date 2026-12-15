# Browser end-to-end tests

From the repository root (Node 22.13+):

```sh
npm ci
npx playwright install chromium    # skip if the pinned browser is cached
npm run e2e
npm run e2e:live                     # opt-in, writes then cleans up test activity
```

Both commands build the production kiosk, admin and server first. `npm run e2e` also runs
`src/admin.test.ts` (alone: `npm run e2e:admin -w @frame/e2e` after a build), which drives the admin SPA
from onboarding to a playing kiosk against fake Immich, including a key with missing permissions, and
writes screenshots to `tools/harness/out/admin/{1280x800,390x844}/`. Contact sheets for review:
`python3 tools/harness/src/admin-sheets.py tools/harness/out/admin <dest>`. Playwright uses the same pinned
Chromium revision and SwiftShader flags as the theme harness. Each suite starts a new frame
server on a kernel-assigned loopback port with a private temporary `DATA_DIR`; fake Immich also
gets its own loopback port. The fake suite covers touch focus, likes, comments, polled SSE
activity, asset sync and new-chapter playback. Each suite checks boot at 1480×1040 and 560×560.

The live suite reads `~/src/immich-frame-fixtures/.scoped-key` and checks `album.json` against the
pinned Hermes test album. The production server is restricted to that album with `IMMICH_ALBUM_IDS`.
The live test skips photos already liked by the frame user, verifies writes and removals directly
through Immich, and reconciles its test like and uniquely tagged comment in `finally`. Run one live
suite at a time for the shared frame identity. Provisioning, browser checks, and cleanup use no
existing frame-server instance.
