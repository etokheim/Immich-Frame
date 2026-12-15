# C · Kjøkkenbordet: the living scrapbook

**Run it:** serve `sketches/` over HTTP (for example `cd sketches && python3 -m http.server 8765`), then open
`http://127.0.0.1:8765/C-kjokkenbordet/index.html`.
It is one self-contained file: inline CSS and JS, Google Fonts (Caveat + Figtree), and photos from `../assets/fixture.js`.

| Key / URL | Effect |
|---|---|
| `→` / `n`, `←` | next / previous scene (also the ‹ › buttons in the dev pill, bottom-right; the pill fades after 3.5 s idle) |
| `space` | pause or resume the cycle |
| `h` | hide or show the dev pill |
| `Esc` | close focus mode |
| `?scene=hero\|post\|pair\|album\|fan\|stack` | start on a given scene |
| `?speed=2` | run the cycle twice as fast (`0.01` effectively freezes it, which the tests use) |
| `?notes=0` | turn off the simulated activity notes |
| `?dev=0` | hide the dev pill |

## Design stance

The frame is the **kitchen table at the cabin**. Photos are physical prints: polaroids, 10×15 prints with a white margin, and
borderless glossies with an orange camera date stamp. They lie on oiled wood, held with washi tape and paper clips, and captions
are written in blue ballpoint. New photos *arrive*: they are dropped, dealt, posted or turned over. They never fade in.
Older prints are pushed aside, picked up, or tidied into a pile and slid away. One print is sometimes left peeking from the
corner, so the table feels lived on rather than reset. The goal is warm and a little playful, but grown-up. The UI chrome is a
clean sans-serif, and handwriting is used only where a person would write by hand.

## Scenes (6) and their choreography

| # | Scene | Composition | Entrance | Exit used *into* it |
|---|---|---|---|---|
| 1 | **Eitt stort og tre små** | One big taped print. One glossy peeks from under it, and two polaroids sit on the right (portrait: big on top, two below). | **Drop**: each print falls from "hand height" (scale 1.26 → 1, large lift shadow → contact shadow) and settles with a spring. Staggered. | sweep (pushed off-table sideways) |
| 2 | **Nye bilete frå Marit** | A kraft envelope with a crosshatch liner and the handwritten line "Nye bilete / frå Marit ♥ / 5 nye bilete i dag" (4 below 760 px width), with 5 new polaroids spread out beside it. | **Post**: the envelope slides in and settles. The flap (two-sided: kraft + heart seal outside, liner inside) folds open in 3D. Each polaroid rises out of the pocket, sandwiched between liner and front, then re-parents to the table mid-flight and flies to its spot. | sweep |
| 3 | **Portrettpar** | Two portrait polaroids side by side. | **Turn over**: they slide in *face down* (paper back with a pencil note such as "Snø på hytta / jan. 2025"), then flip over with a lift and a spring. | lift (prints picked up and carried off the top) |
| 4 | **Ein dag som i dag** | A cloth-bound album spread on cream pages with photo corners. The title page says "Ein dag som i dag · 14. desember ♥", followed by pages captioned "For eitt år sidan · 2025", "For 5 år sidan · 2021", "For 8 år sidan · 2018" and "For 9 år sidan · 2017". Portrait view shows a single page. | The album slides in, and after ~2.3 s **a page turns** (3D leaf around the spine, with shading on both faces and a cast shadow on the page below). | gather (prints tidied into a pile, then the pile slides off) |
| 5 | **Vifte** | 5 mixed prints fanned in an arc; the centre one is on top and taped. Portrait uses a zig-zag cascade. | **Deal**: dealt from the bottom edge one by one with a bouncy spring. | lift |
| 6 | **Bunken** | A pile of 3 prints with a big one on top, plus two small ones. | The pile slides in from the left and the small ones drop. Then the top print **lifts and flips over, revealing the next photo on its back**. | sweep, leaving one print as a leftover in the corner (landscape ≥ 700 px only) |

There are 6 scenes and 6 transition styles (drop, post, flip-over, page turn, deal, flip-reveal), plus 3 exit styles (sweep,
lift, gather) and the leftover print. The cycle runs about 7–10 s per scene: a dwell of 3.6–5.2 s after each entrance.

Scenes choose photos by orientation. The pair always gets portraits, the big print in the hero and stack scenes is always
landscape, and pools avoid repeating the last ~18 photos.

## Interaction

* **Tap any print** (including photos in the album, or the activity note) to enter **focus mode**. The print lifts off the table
  (its spot on the table becomes empty), grows with a spring into a large print, and the table dims. A note-card panel slides in
  on the right (landscape) or at the bottom (portrait). The slideshow pauses. The panel contains:
  * who shared the photo, "Teke 14. desember 2021", and a "Ny i dag" pill when relevant, with the handwritten title or "For N år sidan"
  * a **Lik** button (52 px). Pressing it pops the heart, bursts small hearts, and stamps a large heart over the photo. It updates
    to "Du, Marit og Ola likar dette". Double-tapping the photo also likes it.
  * existing comments from Marit and Ola (avatars, times such as "i går" and "for 2 timar sidan")
  * 48 px quick-reply chips: `❤️ Så fint!` `😍 Nydeleg!` `😂` `Kva tid var dette?`. One tap sends the reply.
  * a "Skriv ein kommentar …" field with **Send**, which shows "Sendt til familien ✓". About 3 s later, a simulated
    "♥ Marit likte dette" appears on your comment.
  * **Lukk** (✕), tapping outside, or `Esc` puts the print back on the table exactly where it came from, and the cycle resumes 3.5 s later.
* **Live activity** is a yellow sticky note taped to the top-right, dropping in every ~15 s: "**Marit** likte eit bilete" or
  "**Ola** skreiv: «Så fint å sjå dette att!»", with a thumbnail. A like also pops a small ♥ badge onto that print on the
  table. Tapping the note opens that photo. Notes are suppressed while focus mode is open.
* Context labels: dates are handwritten on every bordered print (for example "14. desember 2021"), glossies carry a camera date
  stamp, and the 5 newest family photos carry a round coral **"Ny i dag"** sticker. In the envelope scene the envelope itself
  says "5 nye bilete i dag" instead of stickering everything.

## What is simulated

All of it except the photos. Likes, comments, uploader names, the "new today" set (the first 5 `family-*` photos), the
activity notes and the "Marit likte kommentaren din" reply are hard-coded or timer-driven and live in memory only, so a reload
resets them. "Today" is fixed to 14 December 2026. No Immich or Home Assistant calls are made.

## Performance notes (Surface Pro 2 / HD 4400)

* **Only `transform` and `opacity` are animated**, all through the Web Animations API, so they run on the compositor. No
  box-shadow, filter or layout properties are animated. Spring easing is precomputed into CSS `linear()` from a damped-spring
  solution, with a cubic-bezier fallback if `linear()` is unsupported.
* **Shadows are static layers.** Each print has a contact shadow (`.sh`) and a pre-rendered lift shadow (`.lift`, opacity 0).
  "Lifting" a print cross-fades their opacities, so the shadow appears to grow without re-rasterising.
* The **table is painted once** into a 1600×1000 canvas at boot (planks, cathedral figure, pores and grain-direction noise),
  stored as a JPEG data URL, and kept on its own layer (`will-change: transform`). It costs about 100–200 ms once at load on a
  slow CPU and nothing afterwards. Paper fibre is a tiny static SVG-noise tile.
* **Few elements move at once.** Typically 4–6 prints in a transition, staggered by 70–380 ms. The page turn and envelope
  flap are single 3D-transformed elements. The heaviest moment is a sweep exit overlapping a 5-print entrance, about 10 layers.
* Images are the fixture JPEGs (≤ 1400 px), pre-decoded with `img.decode()` before a scene enters so decoding never lands mid-animation.
* There is no `backdrop-filter`, and blur is never used at runtime. The focus scrim is a flat gradient.
* Risks on real hardware: (1) the focus-mode enlargement is a FLIP scale-up of a freshly laid-out big print, which costs one
  raster of a ~1400 px image when it opens. (2) Several polaroids with box-shadows overlapping can raise overdraw on the
  HD 4400. If needed, swap the box-shadows for a single 9-slice shadow PNG. (3) The SVG fibre noise is rasterised per print
  layer, so drop it if raster time shows up in traces.
* Resizing the iframe rebuilds the current scene instantly at the new size (no animation) and keeps focus mode open.

## Trade-offs

* **Strong at:** emotional warmth and "something is happening" without being busy; every transition carries meaning (post =
  new, album = memory, flip = discovery); it suits mixed orientations and small iframes, because overlapping prints
  tolerate tight boxes.
* **Weak at:** photos are never truly full-bleed. Borders, rotation and overlap cost 15–30 % of the pixels compared with a
  plain slideshow, and small prints in a 640×480 card are small. The skeuomorphic style also commits the product to one strong aesthetic, which
  is hard to theme. The procedural wood is good but not photographic; a real scanned texture (≤ 200 KB JPEG) would lift it.
* The leftover print at the corner and the deliberately overlapping layouts mean some captions on lower prints are partly
  covered. That is intentional, but anything important (date, "Ny i dag") is always on the top-most prints.

## Verified in headless Chromium

See the parent report and `shots/`. Viewports tested: 1280×720, 860×560, 640×480 and 600×800.
