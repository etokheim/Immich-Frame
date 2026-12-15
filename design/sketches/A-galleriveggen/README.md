# A — Galleriveggen (calm editorial gallery wall)

`index.html` is a single self-contained file: inline CSS/JS, one Google Fonts `<link>` and no JS libraries. Serve the `sketches/` folder over HTTP and open `A-galleriveggen/index.html`. The fixture is loaded from `../assets/fixture.js`.

```
cd sketches && python3 -m http.server 8765
# http://127.0.0.1:8765/A-galleriveggen/index.html
```

## Design stance
Family photos are treated as **prints on a softly lit wall**, never as pixels in a slideshow. Each photo has a mat, a frame (or a float mount) and a pencilled date on the mat. Every scene is a curated *hang*, not a "next image". Motion is slow and physical: prints are lifted, carried and re-hung. Light passes over the wall, and the paper swallows one hang and releases the next. The tone is a quiet magazine page: Cormorant Garamond for the display type, Inter for UI, warm limestone and paper colours, one terracotta accent, and lots of air.

## Scenes (the programme cycles automatically, 7 s per scene and 2.3× for "Ein dag som i dag")
| # | Scene | What it is |
|---|-------|------------|
| 1 | **Nye bilete frå Marit** (intro) | Editorial text column ("Nye bilete *frå Marit*", avatar, "for 20 minutt sidan", tap hint). Beside it, the 5 new prints lie as a loose, slightly rotated pile, as if just delivered. |
| 2 | **Salong** (new photos) | The same 5 prints re-hung as a symmetric salon hang on a shared centre line. The hang has a large centre print and side stacks. The grouping is chosen by brute force over permutations for balance and size. In portrait it switches to rows. |
| 3 | **Diptyk** | Two portraits at equal height, each with a caption ("Endeleg snø!", "NY I DAG · 27. januar 2025 · Marit"). |
| 4 | **Hovudbilete** (hero) | One print with a slow Ken Burns move inside the mat, plus a caption column: "For eitt år sidan", title, date, "Delt av Marit", like and comment counts. |
| 5 | **Ein dag som i dag** | An exhibition wall of 9 photos taken on 14 December, grouped "For eitt år sidan / For 5 år sidan / For 7 / 8 / 9 år sidan" with year labels and hairlines. The camera **slowly walks along the wall** (horizontal pan). |
| 6–9 | Salon (album «Turar»/«Hytta») → hero → diptych («Hagen») → mixed salon | Same grammar with landscape photos. The second programme cycle uses different picks. |

Most scenes show 2–5 prints. The hero is the only single-photo scene and appears in 2 of 9 slots.

## Transitions (none is a plain crossfade)
- **Omheng (re-hang, FLIP).** Prints that exist in both scenes are lifted (a lift-shadow layer fades in) and glide, scale and un-rotate to their new places with an 80 ms stagger. Prints that leave are lifted up and off. New prints are "hung": they drop 22 px onto the wall while their shadow settles. Captions fade in last. Mat and frame are proportional to print size, so a uniform `scale()` maps one print exactly onto its new size. Only `transform` and `opacity` are animated.
- **Lyssveip (light sweep).** A soft band of warm gallery light crosses the wall diagonally. Old prints fade as the light reaches them. New prints arrive in its wake, and never before the old content underneath has gone, so there are no ghosted overlaps.
- **Blekk (ink/paper wash, WebGL).** One WebGL1 canvas at half resolution draws an fbm-noise threshold in the wall's own colours, with a faint darker tide-mark at the wet edge. The paper soaks over the old hang from the centre outwards, the scenes swap underneath, and the paper withdraws with a new seed. The canvas is `display:none` and draws nothing except during this ~2.3 s. Without WebGL it falls back to a paper-coloured fade.
- **Ken Burns** inside hero prints, as a CSS keyframe (scale 1→1.1 over 26 s).

## Interaction
- **Tap any print → focus mode.** The photo flies (FLIP) from its place on the wall to a large matted print on a clean paper page, and the slideshow, pan, Ken Burns and timer all pause. The side panel contains:
  - date and "for 5 år sidan", title, "Delt av Marit · «Familien» · Ny i dag"
  - **Lik** (52 px pill). It gives a heart pop, a particle burst and a large heart bloom over the photo. Double-tapping the photo also likes it.
  - "Du og Ola likar dette"
  - the comment list (Ola and Marit seed comments)
  - **quick-reply chips**: ❤️ Så fint! · 😍 Nydeleg! · 😂 · Kva tid var dette?
  - a text field ("Skriv ein kommentar …") and **Send**
  - **Lukk**. Tapping the paper, pressing Esc or pressing Lukk flies the print back and resumes.
- About 5 s after opening a photo, a **simulated reply arrives**: "Ola skriv …" with typing dots, then "Kjekt å sjå dette att! ❤️".
- **Live activity toast.** About every 13 s a card in the masthead (it briefly replaces the scene placard, so it never covers a print) says "Marit likte eit bilete", "Ola kommenterte «For ein fin dag!»" or "Marit la til 2 nye bilete i «Familien»", with a thumbnail. When the liked print is on the wall, a white heart blooms on it and its pencilled "♥ n" updates.
- **Context labels.** Every print carries its date pencilled on the mat, for example "14. desember 2021". The **Ny i dag** badge appears on new photos in mixed scenes and in captions. It is suppressed when the whole scene is "Nye bilete", where it would only repeat the headline.
- **Review controls** (a dev pill at top centre; hide it with `d` or `?dev=0`): ‹ ❚❚ › plus a "force transition" toggle (auto / omheng / lyssveip / blekk) and a scene label. Keys: → ←, space for pause, Esc.
- URL parameters: `?interval=7000`, `?s=4` (start scene), `?toast=ms` (first toast delay), `?dev=0`.
- All touch targets in focus mode are at least 48 px (Playwright confirmed none are under 44 px).

## Responsiveness
Everything is laid out in JS from the iframe's own box. One scale unit `--u = min(W/1280, H/720)`, clamped to 0.52–1.25, drives typography and spacing. The salon, intro and on-this-day layouts switch to row/stacked variants when `W/H < 0.95`. Focus mode uses a side panel in landscape and a bottom sheet in portrait. Below about 520 px of panel height it switches to compact mode: a single scrolling chip row with a fade hint and a smaller title. Resizing re-hangs the current scene in place.

## Performance notes (Surface Pro 2 / HD 4400)
- Animation is WAAPI on `transform` and `opacity` only. There are no animated filters, blurs or box-shadows: the lift shadow is a pre-rendered layer whose opacity is animated. There is no `backdrop-filter` and no `mix-blend-mode`.
- Wall grain and plaster mottling are static SVG-noise backgrounds, painted once.
- There is at most one WebGL canvas. It runs at 0.5× resolution, uses a fullscreen triangle and 5-octave value noise, and runs only during "blekk" transitions; otherwise it is hidden and idle.
- Images are the fixture JPEGs (≤ 1400 px). Each scene's images are `decode()`d before its transition starts, and the next scene is preloaded, so decoding never lands mid-animation.
- At most about 10 prints are on the wall (on this day), and they share a single panning layer.
- **Measured fps is indicative only.** It was taken in headless Chromium 1255 with SwiftShader software GL on a 2-core VM that was also running another designer's Chromium tests:
  - Full natural autoplay loop at 860×560 (`cycle.js`, 95 s): about **27 fps average during transitions** (p95 frame 83 ms) and about 46 fps idle.
  - At 640×480: 21–50 fps across transitions.
  - The 1280×720 runs were heavily load-affected (1–32 fps) and are not meaningful.
  - Real GPU compositing on the HD 4400 should do much better, but **this has not been verified on the real device**. That is the first thing to test.
- Possible hot spots if the Surface struggles:
  - the salon re-hang scaling 5 large shadowed layers at once (reduce `will-change` layers or shadow size)
  - the on-this-day pan over a wide layer
  - Ken Burns combined with the pan

## What's simulated
- Everything is fake and memory-only, and resets on reload:
  - "new from Marit" (fixture photos 0–4)
  - owners, albums and titles
  - likes and comments (from Ola and Marit)
  - the activity feed
  - the typing indicator
  - your own comments, posted as "Bestemor"
- There is no Immich or Home Assistant API.
- The date is fixed at **måndag 14. desember 2026**. The clock shows real local time.

## Known issues / trade-offs
- **Strong at:** a calm, premium, "a curator hung this" feel; multiple photos at once; the re-hang makes continuity between scenes legible.
- **Weak at:**
  - Small iframes (640×480, portrait) make side prints small, so faces become thumbnails.
  - Portrait diptych and on-this-day leave some empty wall.
  - The mat and frame cost about 15–20 % of the pixels that could have been photo.
- Fixture data quirk: `07-family-syttande-mai.jpg` is a 17 May scene but is dated 14 Dec 2025 in the fixture, so it appears under "Ein dag som i dag / For eitt år sidan".
- Fonts come from Google Fonts. Offline, the type falls back to Georgia and Segoe UI, and the look degrades noticeably. A real build should self-host Cormorant Garamond and Inter.
- The toast and the dev pill share the header band. At 640 px they have about 15 px of clearance.

## Verification done
Playwright (Chromium 1255, headless, served over HTTP) at 1280×720, 860×560, 640×480 and 600×800:
- all 9 scenes
- mid-frames of re-hang, sweep, ink cover and ink reveal
- focus, like animation, chip, typed comment and simulated reply
- Lukk → resume
- toast

Results: no console or page errors, no HTTP errors, no horizontal overflow, no focus-panel overflow, and no touch targets under 44 px. A 95 s natural autoplay run looped through all 9 scenes into cycle 2. Screenshots are in `shots/`.
