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
  - Use the effect overlay (`engine.effects`) for shader effects; it is `null` when unavailable, so fall
    back.
  - Keep no more than about 12 photos on screen.
- **Motion levels:** animate through `engine.animate` and `engine.flip` so that `redusert` and `ingen`
  are honoured automatically. With `motion: "ingen"` a theme should use plain crossfades.
- **Text:** use `engine.t()` and the formatting helpers. Nynorsk only. Respect `settings.captions`.
- **Interaction is engine-owned:**
  - Expose photo elements via `SceneHandle.photoElements()`. Tapping one opens focus mode.
  - Don't add your own click handlers for like or comment.
  - Style the focus panel and toasts through `chromeVars()`:
    `--chrome-bg`, `--chrome-fg`, `--chrome-muted`, `--chrome-accent`, `--chrome-radius`,
    `--chrome-font`, `--chrome-font-display`, `--chrome-shadow`.
- **Fonts:** self-host them under `themes/<id>/fonts/`. No runtime CDN requests (decision 0003).
- **Determinism:** take randomness from `engine.random()` and time from `engine.now()`, so the harness
  produces stable screenshots.
- **Live activity:** `onActivity` may decorate a photo that is on screen, for example with a small heart
  bloom.

## Testing a theme
`npm run harness -- --theme <id>` renders every scene kind for each collection fixture at the decision 0006
viewports. For each render it saves:
- an entry screenshot;
- a mid-transition screenshot;
- a focus-mode screenshot;
- console errors and overflow checks.

Output goes to `tools/harness/out/<id>/`. Review the screenshots, preferably with a vision model, before
calling a theme done. A real-device check on the Surface Pro 2 is required for verification.

## Built-in themes
| id | Role | Backend | Status |
|---|---|---|---|
| `galleriveggen` | main (default, light) | dom | Phase 1–2 |
| `kino` | main / evening (dark) | gl | Phase 4 |
| `kjokkenbordet` | main (light) | dom | Phase 5 |
| `lysbilete` | chapter (vintage affinity) | dom | Phase 5 |
| `stille` | main (calm, minimal motion) | dom | Phase 5 |
