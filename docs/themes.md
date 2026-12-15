# Themes

A theme is a complete look for the frame (decision 0005). It is a TypeScript module written against
**Theme API v1** (`packages/theme-api/src/index.ts`). That file is the authoritative contract; this
document explains how to use it.

## Anatomy
```
themes/<id>/
  package.json          name "@frame/theme-<id>", depends on @frame/theme-api, @frame/shared
  src/index.ts          export default defineTheme({ manifest, css, create })
  src/scenes/*.ts       one file per composition (salong, diptyk, …)
  src/styles.css        imported as a string; scope every rule under [data-theme="<id>"]
  README.md             design stance, scenes, transitions, performance notes
```

## Lifecycle (driven by the engine's director)
1. `create(ctx)` is called once per theme activation. `ctx.root` is the theme's own layer, and
   `ctx.engine` gives access to the engine services.
2. For each chapter, `planScenes(chapter)` splits the photos into `ScenePlan`s.
   - Choose compositions based on photo count and orientation.
   - In most scenes, show several photos.
   - Keep it pure apart from `engine.random()`.
3. Before each scene, the engine decodes `preload(plan)` (default: `plan.photos`).
4. `enter(plan, ctx)` renders the scene and runs the transition from `ctx.from`, the previous scene of
   this theme. It must:
   - remove `from`'s DOM, or reuse its elements for FLIP moves;
   - respect `ctx.signal`: on abort, jump to the end state.
5. The engine holds the scene for `plan.dwell × tempo`, then continues.
6. When another theme takes over at a chapter boundary, the engine calls `exit(scene)` (if defined), then
   `dispose()`.
7. `resize(viewport, scene)` must re-lay out the current scene instantly. Iframe widths change.

## Rules
- **Performance (decision 0006):**
  - Animate only `transform` and `opacity`. Pre-render shadows.
  - Use the effect overlay (`engine.effects`) for shader effects; it is `null` when unavailable (no WebGL,
    or `motion` is not `full`), so fall back. Read it when you need it: it is a getter. Your fragment shader
    is a body only (`void main(){…}`); the engine prepends the precision, `varying vec2 v_uv` and the uniforms
    `u_t` (0..1, linear — ease it in the shader), `u_res`, `u_seed` (`EffectSpec.seed`, take it from
    `engine.random()`), `u_color0..2`. Output premultiplied alpha. `onFrame(t)` reports the real progress
    each frame (follow it with DOM rather than wall-clock delays; slow GPUs run effects late).
    `resolution` (≤ 1) lowers the backing store for soft effects; `hold: true` keeps the final frame on
    screen until the next run or `release()` (call it in your transition's `finally`).
  - **Slow devices:** the overlay measures every run; below ~24 fps (or when `probe(fragment, resolution)`,
    a few blocking frames timed while the wall is idle, is too slow) it sets `effects.slow` for the rest of
    the session. The probe times your pass on 1/16 of the pixels (forced to finish, so it blocks briefly) and
    extrapolates. Check `slow` when choosing a transition and use a DOM-only one instead.
  - The effect canvas sits at `z-index: 5` in the stage. Theme elements with `z-index` ≥ 6 (and no
    stacking context on the way up) render above it, e.g. a chapter title printed on a wash.
  - Keep no more than about 12 photos on screen.
- **Motion levels:** animate through `engine.animate` and `engine.flip` so that `redusert` and `ingen`
  are honoured automatically. With `motion: "ingen"` a theme should use plain crossfades.
- **Text:** use `engine.t()` and the formatting helpers. Nynorsk only. Respect `settings.captions`
  (`ctx.settings` is a live object the engine updates in place). Captions must be legible across a room:
  nothing under 16 CSS px (uppercase labels ≥ 15 px), dates and counts preferably at ~21 px × scale.
- **Timing:** `TransitionContext.dwellMs` is the planned hold after `enter()` resolves; use it to time
  ambient motion (a pan). `TransitionContext.hint` is a requested transition from the harness or dev tools
  (one of `manifest.transitions`, or `"cut"` for none); honour it when you can.
- **Manifest extras:** list `scenes` (kinds `planScenes` can produce) and `transitions` (hint names) so the
  harness and dev tools can enumerate them.
- **Interaction is engine-owned:**
  - Expose photo elements via `SceneHandle.photoElements()`. Tapping one opens focus mode.
  - Don't add your own click handlers for like or comment.
  - Style the focus panel and toasts through `chromeVars()`:
    `--chrome-bg`, `--chrome-fg`, `--chrome-muted`, `--chrome-accent`, `--chrome-radius`,
    `--chrome-font`, `--chrome-font-display`, `--chrome-shadow`, and optionally `--chrome-like` (heart
    colour), `--chrome-scrim` (focus backdrop, any CSS background), `--chrome-line`, `--chrome-field`
    (inputs/buttons), `--chrome-chip`, `--chrome-toast-top` / `--chrome-toast-left` (toast position).
    The engine re-reads `chromeVars()` after every resize.
  - While a toast shows, the stage root carries `data-toast`; a theme can fade its own masthead under it
    (`.k-root[data-toast] [data-theme="<id>"] …`).
  - Reaction counts for a caption: `engine.activity(photo)` (cached; `null` when activity is off).
    Photo colour for ambient light: `engine.colorOf(photo)` (average sRGB, cached). Visual interest for
    choosing which photo gets the biggest slot: `engine.interestOf(photo)` (0..1, contrast + colourfulness +
    detail from the same tiny downsample, cached; combine it with relevance such as people/new).
  - First impression: `engine.placeholder(photo)` returns a data URL decoded from `photo.thumbhash` (or
    `null`). For the very first scene the engine waits only ~350 ms for previews when every photo has a
    thumbhash, so `engine.image()` may still be pending in `enter()`: hang the placeholder and fade the
    preview in when it resolves.
  - `ChapterInfo.title` is `null` for generic `mix` chapters: show no title card or header for those.
- **Fonts:** self-host them under `themes/<id>/fonts/`. No runtime CDN requests (decision 0003).
- **Determinism:** take randomness from `engine.random()` and time from `engine.now()`, so the harness
  produces stable screenshots.
- **Live activity:** `onActivity` may decorate a photo that is on screen, for example with a small heart
  bloom.

## Testing a theme
`npm run harness -- --theme <id> [--viewports 860x560,600x800] [--skip-fps]` serves `tools/harness/page`
(Vite), mounts the real engine with an in-memory mock of the Kiosk API (`tools/harness/page/mockApi.ts`)
and the fixture chapters in `tools/harness/page/fixtures.ts`: a `new` chapter from Marit, an
`on_this_day` chapter, a `mix` chapter and `album_story` chapters of 1–8 photos with mixed orientations.
Time is fixed to 2026-12-14 12:00 and the RNG is seeded. In headless Chromium with SwiftShader GL it
captures, for each decision 0006 viewport:
- every scene of every fixture chapter (entered with `hint: "cut"`);
- mid-transition frames for each named transition (the WebGL wash is sampled on its own progress);
- focus mode, the like animation, a live reply in the thread, and toasts;
- motion `ingen` + captions off, and a runtime resize;
- a focus-mode e2e against the mock (like/unlike only our own like, typed comment, quick reply, live
  comment, Lukk/Esc/tap-outside, pause/resume);
- console errors, overflow/overlap/text-size checks and transition fps (indicative only).

Output: `tools/harness/out/<id>/<viewport>/NN-*.png` and `summary.json`. `python3
tools/harness/src/sheets.py <id> <viewport>` builds contact sheets for review; keep a small curated set in
`tools/harness/out/<id>/review/` (committed). Review the screenshots, preferably with a vision model,
before calling a theme done. A real-device check on the Surface Pro 2 is required for verification.

## Built-in themes
| id | Role | Backend | Status |
|---|---|---|---|
| `galleriveggen` | main (default, light) | dom | Phase 1–2 |
| `kino` | main / evening (dark) | gl | Phase 4 |
| `kjokkenbordet` | main (light) | dom | Phase 5 |
| `lysbilete` | chapter (vintage affinity) | dom | Phase 5 |
| `stille` | main (calm, minimal motion) | dom | Phase 5 |
