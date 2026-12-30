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
- **GL backend (decision 0007, additive in API v1):** a theme whose manifest says `backend: "gl"` gets the
  stage's single WebGL canvas *under* its layer and draws photos through `engine.gl` (`GLStage`):
  - Describe a frame as data: `GLFrame { clear, ambient?, tiles: GLTile[], grain?, vignette?, grade? }`,
    where a tile is a photo quad (`rect` in CSS px, `uv` source crop, optional `mix` second photo for a tile
    morph, `opacity`, `radius`, `shadow`, `inner` falloff, `brightness`). `gl.cover(photo, w, h, zoom,
    focus)` gives face-safe cover-crop UVs (never outside the image).
  - `draw(frame)` once; `play(elapsedMs => frame, { fps })` for ambient motion (Ken Burns, default 30 fps);
    `animate(t => frame, ms)` for tile-pass animations (morphs, fades); `transition({ fragment, durationMs,
    from, to, p0, p1, seed, onFrame })` composites two offscreen frames in your shader. The fragment is a
    GLSL ES 1.0 body defining `vec3 transition(vec2 uv)`; the engine provides `u_t`, `u_res`, `u_seed`,
    `u_p0`/`u_p1`, `u_noise` (256² tileable fBm) and `fromColor`/`toColor`/`hash12`. WebGL1 is the
    baseline even when the context is WebGL2. Keep shaders cheap (target: Intel HD 4400).
  - Textures are engine-owned: uploaded from the decoded-image cache, downscaled to ≤ 1440 px, while the
    previous scene holds (`prepare(photos)`, also done on preload). `ambient(canvas)` makes a small
    backdrop texture (≤ 256 px; dispose it with the scene).
  - No rAF runs while nothing moves (after `draw`), while the director is paused, the page is hidden, the
    harness froze time or the context is lost. Under motion `ingen`, `play` draws one frame and
    `transition` becomes a 400 ms crossfade.
  - Adaptive guard: every `transition`/`animate` is measured; below ~24 fps `gl.slow` turns on for the
    session (`probe(fragment)` estimates it up front on 1/16 of the pixels). Choose a cheap crossfade then.
  - `engine.gl` is `null` without WebGL or while the context is lost (the stage root then carries
    `data-gl-lost`); the engine re-initialises and redraws the last frame on restore. A GL theme must keep a
    plain DOM rendering of every scene (`img` in its tiles) for those cases. Captions, titles and hit boxes
    are always DOM above the canvas.
  - `tone: "dark"` in the manifest gives the stage a dark background behind the theme.
- **Appearance (decision 0019):** declare `schemes` in the manifest (`["light", "dark"]`, or one; default
  `[tone]`, and `tone` is the first). The engine puts the scheme in use on `settings.scheme` and on the stage
  root as `data-scheme` (and `data-tone`), and may change it at any time, mid-scene. Style the dark variant
  with `.k-root[data-scheme="dark"] [data-theme="<id>"] …` (CSS custom properties make this cheap) and
  return matching values from `chromeVars()`, which the engine re-reads on a change. Never change layout
  per scheme. Mats and prints keep their own colours in both.
- **Evening dim (decision 0019):** declare `paper`, a selector for the elements evening mode dims: photos
  and light «paper» (white mats, polaroid borders, light cards), never the wall. The engine applies
  `filter: brightness(var(--k-photo-dim))` to them while dimmed (`data-dimmed` on the stage root, plus
  `data-evening` in evening mode); default `img`. Do not match an element and its own descendant, and do not
  set `filter` on those elements yourself. GL tiles are dimmed in the shader. Evening also holds scenes 25 %
  longer; nothing else is needed from a theme.
- **Music** ([decision 0023](decisions/0023-music.md)): add `apps/kiosk/src/music/<theme id>-<n>.mp3`; the engine plays it.
  A theme without files is silent.
- **Live photos (decision 0022) are engine-owned** (`apps/kiosk/src/engine/live.ts`); a DOM theme gets them
  without doing anything. After a scene has settled, the engine lays a `<video>` exactly over the
  photo's `<img>`, as its next sibling, plays the clip once and takes it away; the still stays underneath.
  What it relies on:
  - `photoElements()` returns the elements on show now, each with the photo's `<img>` in a clipping box
    (`overflow: hidden`, positioned). Overlays on the photo (gloss, badges) come after the `<img>`, so they lie
    over the clip as well. If the element has two faces, the front's `<img>` comes first.
  - The clip copies the still's box, `object-position`, `border-radius`, `transform` and running transform
    animations (a slow zoom on the `<img>`). Tilts, pans and evening dim on the elements around it need nothing.
  - Optional: `SceneHandle.nextMove()` for a scene that turns, moves or covers its prints during the hold
    (Kjøkkenbordet's album pages and pile). It returns `{ inMs, lastsMs }` or `null`; clips end before the move,
    and the engine calls `photoElements()` again after it.
  - Do not select `video` in theme CSS, and do not keep a reference to it. GL themes play clips in focus mode
    only.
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
    colour), `--chrome-danger` (the destructive «Skjul frå ramma» item and its confirm button; defaults to
    `--chrome-like`), `--chrome-scrim` (focus backdrop, any CSS background), `--chrome-line`, `--chrome-field`
    (inputs/buttons), `--chrome-chip`, `--chrome-toast-top` / `--chrome-toast-left` (toast position).
    The engine re-reads `chromeVars()` after every resize and after every scene enters, so a var may
    follow the current scene (Kino places its badge per scene). `--chrome-panel-max` (px, default 560) caps the
    landscape side panel's width; `--chrome-sheet-inset` (px, default 0) floats the portrait/small-frame
    bottom sheet as an inset card. On frames under 640 px tall the sheet is sized for one comment and grows
    only when the newest comment would not fit whole; near-square small frames put a tall photo beside a
    slim side panel (`.k-panel.slim`) when that makes it clearly larger. Lukk sits at the top right and
    the liker summary sits beside or just below Lik. The ⋯ button (`.k-more-b`) stays with the photo actions,
    including in tight sheets, and opens «Skjul frå ramma» (`.k-menu`) before confirmation.
  - Beyond the vars, the chrome root carries `data-chrome-theme="<id>"` of the active theme, so a theme
    can skin engine chrome in its own CSS (`.k-chrome[data-chrome-theme="<id>"] .k-chip { … }`), e.g. the
    «Kommentarar» heading `.k-thread-h` (hidden by default). Keep such rules visual; the markup and
    behaviour stay engine-owned.
  - Photo titles: prefer `photo.description` (the Immich description) when present.
  - While a toast shows, the stage root carries `data-toast`; a theme can fade its own masthead under it
    (`.k-root[data-toast] [data-theme="<id>"] …`). Likewise `data-controls` while the control bar shows,
    `data-overview` while the overview is open and `data-focus` in focus mode.
  - Engine chrome (toasts, controls, status, overview, focus) sits at `z-index: 30` above the theme layer:
    keep theme `z-index` values below 30.
- **Navigation, notifications and the overview are engine-owned (decisions 0012–0014):**
  - Swipe, arrow keys, the control bar (‹ · pause/play · Oversikt · ›) and the overview need nothing from a
    theme. A tap on a photo element still opens focus mode; a tap anywhere else (bare wall, captions, the
    bottom edge band) toggles the control bar, so keep hit boxes to the photos themselves.
  - Mark your clock with `data-chrome-anchor="clock"`: the engine's status cluster (unread badge and the
    «Pausa» pill) sits just left of its first line. Without an anchor it uses the
    `--chrome-badge-top` / `--chrome-badge-right` corner (default 16 px / 18 px), sized by
    `--chrome-badge-height`. Keep that corner on bare wall or wholly inside a photo, never across a photo
    edge (Kino's `badgeSpot` picks the dark gutter, a side margin, or an inset spot on the top-right photo).
  - `engine.notifications` is the unread state (`{unread, latest}`); `ThemeInstance.notifications?(state)`
    is called after `create()` and on every change. Return `true` to render your own indicator (the engine
    then hides its badge), and call `engine.openOverview("varsel")` when it is tapped.
  - Skin with chrome variables (all optional): `--chrome-nav-bg`, `--chrome-nav-fg`, `--chrome-nav-radius`,
    `--chrome-nav-button-radius`, `--chrome-nav-primary` / `--chrome-nav-primary-fg` (the pause button),
    `--chrome-nav-bottom`; `--chrome-badge-bg`, `--chrome-badge-fg`, `--chrome-badge-top`,
    `--chrome-badge-right`; `--chrome-ov-bg` (overview background over an opaque `--chrome-bg`,
    default `--chrome-scrim`) and `--chrome-mat` (mats around overview prints, default `--chrome-field`).
    The overview's controls also follow `--chrome-control-radius`, `--chrome-accent`, `--chrome-chip`,
    `--chrome-line` and the two fonts. Its tab bar, filter chips and sort toggle (decision 0020) use the
    accent fill when selected, with `--chrome-on-accent` (default `#fff`) for text and icons on it; a
    theme with a light accent (Kino, Jul, Lysbilete) sets a dark `--chrome-on-accent`. The
    overview root carries `data-ov-tab="nytt|album|likt|varsel|skjulte"` for tab-specific skinning.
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

## Content matching («Tilpass tema til bileta»)
With `settings.matchContent` on, the engine may hand a chapter to the theme whose `affinities` fit it best
(`apps/kiosk/src/engine/affinity.ts`; see «Content matching» below for thresholds, precedence and the rate
limit). Lysbilete takes vintage chapters and chapters whose photos all predate 2000; Jul, Nyttår and Bursdag take
their occasions. Switches happen only at chapter boundaries.

## Testing a theme
`npm run harness -- --theme <id> [--viewports 860x560,600x800] [--skip-fps]` serves `tools/harness/page`
(Vite), mounts the real engine with an in-memory mock of the Kiosk API (`tools/harness/page/mockApi.ts`)
and the fixture chapters in `tools/harness/page/fixtures.ts`: a `new` chapter from Marit, an
`on_this_day` chapter, a `mix` chapter, `album_story` chapters of 1–8 photos with mixed orientations and a
`vintage` chapter (re-dated 1978–1994; the harness checks it is handed to Lysbilete).
Time is fixed to 2026-12-14 12:00 and the RNG is seeded. In headless Chromium with SwiftShader GL it
captures, for each decision 0006 viewport:
- every scene of every fixture chapter (entered with `hint: "cut"`);
- mid-transition frames for each named transition (the WebGL wash is sampled on its own progress);
- focus mode, the like animation, a live reply in the thread, and toasts;
- motion `ingen` + captions off, and a runtime resize;
- on the first viewport: the evening switch Galleriveggen → Kino (Kveldstema) at a chapter boundary, once
  from the schedule (clock started at 19:59:45, evening from 20:00) and once from an HA `evening` command
  at noon;
- appearance and evening dim (decision 0019): always-dark, dark + evening (no overlay on a dark wall),
  light + evening at 60 % (half on the wall), a live device override switching the scheme within the scene,
  and the per-device settings page from the overview's gear in each scheme the theme has (tap applies and
  saves an override; «Følg standard» inherits again). `--only-appearance` runs just this step,
  `--skip-appearance` skips it;
- live photos (decision 0022): before / during / after on the wall, every way out of a playing clip, evening dim,
  prints that move, the sound switch, focus mode's selector and boomerang, the settings row, and playback under motion `ingen`.
  The clips are small VP9 files (`tools/harness/assets/`), because Playwright's Chromium cannot decode H.264.
  Only this step turns live photos on. `--only-live` runs just this step, `--skip-live` skips it;
- GL themes only: WebGL context loss (DOM takes over, playback continues), restore (GL again), and a
  browser without WebGL (DOM fallback);
- a focus-mode e2e against the mock (like/unlike only our own like, typed comment, quick reply, live
  comment, ⋯ menu and hide confirmation, Lukk/Esc/tap-outside, pause/resume); `--only-focus` runs just
  this step and captures the open sheet, menu and confirmation with action fit checks;
- a navigation step on a touch screen: badge beside the clock, tap-to-reveal and auto-hide, swipe
  next/previous, a mouse drag, arrow keys, tap-to-focus, the per-display pause and «Pausa» pill, the overview
  (sections, seen marking, year jump, focus on top, the badge opening «Varsel», idle return), with chrome
  checks (targets ≥ 44 px, text ≥ 15.5 px, no sideways overflow, badge clear of the clock). `--only-nav`
  runs just this step;
- console errors, overflow/overlap/text-size checks and transition fps (indicative only).

Output: `tools/harness/out/<id>/<viewport>/NN-*.png` and `summary.json`. `python3
tools/harness/src/sheets.py <id> <viewport>` builds contact sheets for review; keep a small curated set in
`tools/harness/out/<id>/review/` (committed). Review the screenshots, preferably with a vision model,
before calling a theme done. A real-device check on the Surface Pro 2 is required for verification.

## Built-in themes
| id | Role | Schemes | Backend | Status |
|---|---|---|---|---|
| `galleriveggen` | main (default) | light, dark | dom | Phase 1–2 |
| `kino` | main / evening theme | dark | gl | Phase 4 |
| `kjokkenbordet` | main | light, dark | dom | Phase 5 (implemented) |
| `lysbilete` | chapter (vintage affinity) | dark | dom | Phase 5 (implemented) |
| `stille` | main (calm, one photo, minimal motion) | light, dark | dom | Phase 5 (implemented) |
| `jul` | main + content match `occasion: christmas` | dark | dom | Phase 5 |
| `nyttar` | main + content match `occasion: new_year` | dark | dom | implemented |
| `bursdag` | main + content match `birthday` | light | dom | Phase 5 |

## Content matching
With «Tilpass tema til bileta» (`settings.matchContent`) on, `ThemeRuntime.select` hands a chapter to the
theme made for it (`apps/kiosk/src/engine/affinity.ts`). Precedence: album override → HA `theme` command →
content match → evening theme → main theme. Only a theme whose affinity scores ≥ 0.95 for the chapter (and
higher than the main theme's own) takes over, so generic affinities never steal chapters from the owner's
choice; while the device wants a dark appearance (or an evening theme plays) only a match that has a dark
scheme takes over. Hand-offs happen at chapter boundaries and at
most once per 4 minutes; a run of matching chapters stays in the matched theme, and the next chapter goes
back to the main theme. Declare an affinity with every condition it needs (`collection`, `occasion`,
`takenBefore`); all named conditions must hold.
