# B — «Kino»

Cinematic, immersive and dark. The frame works like a small cinema: the photos are the light source, and everything else stays in the dark around them.

Open it with `python3 -m http.server -d sketches` and go to `http://localhost:8000/B-kino/`. Don't use `file://`.

## Design stance

- **Photos are the light.** The surround is near-black. Each scene builds a tiny ambient texture from its *own* photos, placed where they sit on screen, then blurs and darkens it. Colour therefore bleeds softly out from each photo into the dark, like light from a screen in a dark room. A low, slow drift and film grain keep it alive.
- **Composed frames, not slides.** Each scene is a complete composition (layout + type). Transitions run between whole composed frames on the GPU.
- **Few words, set well.** Cormorant Garamond (italic) for the one big line per scene (*For fem år sidan*, *frå Marit*). Inter for small labels. Captions fade out after about 4.5 s. A tap on empty background brings them back.
- **Calm motion.** Slow Ken Burns zooms toward the subject, or out of it, at different speeds on each tile. Nothing moves fast except the transitions themselves.
- **Grandparent-proof interaction.** Tap a photo to enlarge it. One big heart button, large quick-reply chips, «Lukk». Tapping outside closes it, and it also closes by itself after 45 s.

## Scenes (cycling every 7 s in the sketch; `?interval=20` for a calmer pace)

| Scene | What it is | Orientation logic |
|---|---|---|
| **Nye bilete frå Marit** | Intro: avatar, kicker *NYE BILETE*, big *frå Marit*, one large tile plus a row of 3. «Ny i dag» badges on the following scenes. | Text column left (landscape) or on top (portrait). |
| **Mosaikk** (3 or 4 photos) | Asymmetric: one large tile whose width follows its aspect, then a stack of 2, or 1 + 2. Thin gutters, ambient frame around it. | Portrait viewport: large tile on top, row below. |
| **Kinosplitt** | Two portraits at near-natural aspect, full height, with ambient light on both sides. | Portrait viewport: stacked, with more cropping allowed. |
| **Heilskjerm** | Full-bleed hero with a serif date and «Delt av …». Used for landscape photos only; 4 of 16 scenes. | Always cover; Ken Burns toward the focal point. |
| **Ein dag som i dag** | 14 Dec in earlier years, grouped by year: *For fem / åtte / eitt / ni år sidan*, plus the weekday and date. Two photos layered like prints on a table. | Text left or top. |

The playlist is hand-curated from the fixture: 16 scenes, all 5 kinds, and 4 «on this day» years (2021, 2018, 2025, 2017). Year numbers are written out in Nynorsk words.

## Transitions (they cycle; the review bar shows which comes next)

1. **Lyslekkasje** (light-leak burn): a curved, noise-edged diagonal front, with a warm film-burn core that ramps deep red → orange → pale gold. An off-frame flare slides along the top. A soft highlight shoulder keeps it from clipping to white.
2. **Mosaikk-morf** (tile morph): tiles fly from layout A to layout B. Tiles are matched by nearest centre so travel stays short, the motion is staggered, and each tile lifts (scales down slightly, rounder corners, deeper shadow) while the photo inside cross-dissolves. The ambient background crossfades. This is the only transition that draws tiles directly, without FBOs.
3. **Flytande glas** (liquid glass): an organic dissolve. A low-frequency noise field refracts both frames, with a slight RGB split and a sheen on the melt edge.
4. **Støysveip** (directional noise wipe): a wavy front that changes angle each time, a parallax push on both frames, a shadow on the incoming side and a hairline light edge.
5. **Zoom gjennom** (zoom-blur through): dives into frame A's largest tile with 12 jittered radial taps, crosses at the midpoint with a soft flash, and settles out of frame B.

## Interaction

- **Tap a photo** → focus mode. The tile animates from its cropped Ken-Burns framing to the full uncropped photo (in WebGL), the stage dims, and the slideshow pauses.
- **The panel** (right side in landscape, bottom sheet in portrait) has:
  - uploader with a «Ny i dag» tag, and *Teke 14. desember 2021*
  - **Lik** / **Likt** (56 px), with a heart burst: big heart, ring and 16 particles
  - a «Du og Ola likte dette» line
  - comments from Ola and Marit; your own («Bestemor») are right-aligned
  - chips «❤️ Så fint!», «😍 Nydeleg!», «😂», «Kva tid var dette?» (one tap sends)
  - «Skriv ein kommentar …» + **Send**, and **Lukk**

  Double-tapping the photo likes it. Tap outside to close and resume.
- **Live activity (simulated every 13 s):** «Marit likte eit bilete», «Ola kommenterte», «Marit la til 5 nye bilete». If the photo is on screen, a heart pulses on that tile. If you are looking at that photo, the comment slides into the open thread live and no toast appears.
- **Review controls:** `→` / `←`, swipe, `Space` = pause. Tapping empty background shows an auto-hiding pill (‹ scene · n/16 · next transition ❚❚ ›). Use `?dev` to pin it.
- **URL flags:** `?interval=N` (seconds), `?lite` (no Ken Burns; renders only when something changes), `?nogl` (DOM fallback), `?noevents`, `?hold=0.5` (freeze transitions at 50 %, for review).

## Performance (Surface Pro 2 / Intel HD 4400)

- **One WebGL2 canvas** with `antialias:false`, `alpha:false`, no depth or stencil.
- **Backing store:** DPR is capped at 1.5, and the total is capped at 1.6 MP. At 1280×720 CSS on a 150 % screen that gives about 1.32× (1686×948), not 1920×1080. Photos are ≤1400 px, so nothing above that is visible anyway.
- **Textures:** each photo is uploaded once, with mipmaps (minified tiles would shimmer without them). An LRU keeps about 22 photo textures resident and deletes the rest (≈ 7 MB each with mips → ~150 MB worst case; HD 4400 uses shared RAM). Uploads happen while idle, during the previous scene, never during a transition.
- **Ambient:** built once per scene on a 112×64 2D canvas (`ctx.filter = blur()`), then uploaded as a small texture. There is no per-frame blur.
- **Cost while idle (Ken Burns only):** a background quad plus 1–5 tile quads, with soft SDF shadows and rounded corners in the fragment shader. That is about 2× overdraw. Drawn at **30 fps** (every other rAF) because the drift is slow.
- **When nothing moves** (pause, focus mode, `?lite`): **no GPU work at all**. rAF early-outs, and the canvas keeps its last frame.
- **Cost during a transition:** 2 scene renders into 2 RGBA8 FBOs plus 1 composite pass. Each transition is its own compiled program, so there are no uber-shader branches. The heaviest is zoom: 12 taps × 2 only around the midpoint, and the shader branches so each pixel mostly samples one frame. Liquid uses 6 frame taps + 6 noise taps. Noise comes from a 256² pre-baked tileable fBm texture; there is no procedural noise in shaders. Morph uses no FBOs.
- **Pausing:** rAF stops when `document.hidden`. Activity timers check `document.hidden`. Time deltas are clamped, so there is no jump on return.
- **No `backdrop-filter`** anywhere. Over a WebGL canvas it forces expensive re-compositing on old Intel GPUs. Panels use opaque-ish gradients instead.
- **Measured:** headless Chromium 1255 on **SwiftShader (CPU rasteriser)** at 1280×720, DPR 1, across 3 runs: morph ≈ 6–15 fps, leak ≈ 4–9, wipe ≈ 3.5–10, liquid ≈ 3–6, zoom ≈ 3–6. The numbers vary a lot with host load, and SwiftShader is a CPU software rasteriser. They only show *relative* cost (morph is cheapest; zoom and liquid are heaviest) and say nothing about HD 4400 throughput. The real device is still **unverified**. Expected worst case is about 3 full-screen passes at ~1.6 MP, which is roughly 5 MP of fragments with ≤ 24 taps, well within HD 4400 fill rate. Measure on the real Surface before committing. If zoom drops frames, cut its taps to 8 or render transitions at DPR 1.0.
- **Slow frames slow the animation down:** frame `dt` is clamped to 80 ms, so on a device that renders slower than ~12 fps, transitions play in slow motion instead of skipping frames. This was visible headless.
- **Context loss** is caught (`preventDefault`). A real build should rebuild textures on `webglcontextrestored`.

## Non-WebGL fallback

If `webgl2` is unavailable (or with `?nogl`), the same layout engine drives absolutely positioned `div`s with `background-image: cover` and focal-point `background-position`. Scenes swap with a 1.4 s CSS opacity crossfade, and the body colour comes from the ambient canvas. Focus mode uses an `<img>` that animates from the tile rect to the focus rect. There are no shader transitions, no grain and no Ken Burns. It is implemented minimally and only smoke-tested.

## Verification done

- Headless Chromium (Playwright, `--use-angle=swiftshader`), served over HTTP. Tested at 1280×720, 860×560, 640×480 and 600×800, plus `?nogl` at 860×560.
- **0 console or page errors.**
- **Screenshots** are in `shots/`: every scene, every transition held at mid-progress (`t-*.png`), focus mode, like burst, live comments and toasts. Each was reviewed with a vision model and the issues it found were fixed: tile-morph pairing, the light leak clipping to white, liquid moiré, the on-this-day balance, and focus-panel truncation.
- **Remaining known nits:**
  - At 640×480 the comment list shows about 1–2 comments, and the quick-reply chips become one scrolling row with a fade. Older people may not find that row.
  - Headless Chromium has no colour-emoji font, so 😍/😂 render monochrome in the screenshots.

## What is simulated / not real

- **Photo data:**
  - All data comes from `../assets/fixture.js`. «Today» is 2026-12-14. Photos 0–4 are marked *new today from Marit*.
  - Owners, likes and comments are generated deterministically.
  - There is no Immich API. A real build would use asset `exifInfo.dateTimeOriginal` and album activity (likes and comments are native Immich album activities).
- **Focal points:** these are faked: centre-high for photos with people, otherwise random. The real build should drive Ken Burns and cover-crop centres from Immich **face bounding boxes** (`/faces?id=`). With centre-high, the grandmother's head in the baking photo is still cropped tightly in wide tiles.
- **Activity:** the activity feed is a timer, and comments sent from the panel are not persisted.
- **Curation:** curation (which photos pair, which go big) is a hand-written playlist. The real scene planner should pick from orientation, people/faces, recency and "on this day".
- **Off-topic fixture photos:** some fixture «on this day» photos are unrelated stock (for example a Thai tuk-tuk next to Christmas baking). That is a fixture artefact, not a design choice.
