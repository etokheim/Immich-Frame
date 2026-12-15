# Galleriveggen

The default theme: family photos as matted, framed prints on a softly lit, warm gallery wall. Production
version of `design/sketches/A-galleriveggen`, with the design review's and the live review's fixes.

## Design stance
Every scene is a *hang*, not "the next image". Prints are framed (light oak, walnut or black, one finish
per chapter) with a cut mount; shadows are short contact shadows. Cormorant Garamond for display type,
Inter for labels (both self-hosted, OFL, `fonts/`). Warm limestone wall, one terracotta accent. The wall
light is tinted gently by the colours of the photos on it (idea from sketch B): two pre-rendered gradient
layers whose opacity crossfades.

**Labelling — one system.** No text on the mats. Every multi-print hang (`salong`, `par`) carries *one*
museum-style wall label centred under the hang: the date span in the display face ("14. desember 2019",
"Juni – august 2019", "2014 – 2023") and a credit line ("Delt av Marit og Ola", or the place). Scenes
that are about single photos keep their own caption block (hero column, diptych captions, on-this-day year
labels). The masthead (top left) shows only the chapter's *name* (album, occasion); generic `mix` chapters
show nothing there and get no title card.

## Scenes (`planScenes`)
| kind | when | what |
|---|---|---|
| `nye-bilete` | first scene of a `new` chapter | "Nye bilete *frå Marit*" text column + a loose pile of up to 5 prints |
| `salong` | 3–4 photos (5 only on frames ≥ 1300×900) | balanced salon hang on a shared centre line; brute-forces centre piece and arrangement, scoring the photo that gets the biggest slot by *interest*; rows in portrait frames; small hangs keep more wall around them |
| `par` | 2 photos, not both portrait | asymmetric pair: the stronger photo leads, the companion gets ~45 % of its area, top- or bottom-aligned, with generous wall between; stacked on tall frames |
| `diptyk` | 2 portraits (and on-this-day pairs) | equal-height pair (stacked when clearly bigger) with captions |
| `hovud` | 1-photo chapters; ~45 % "echo" after a wall of ≥ 3 (≤ 2 per chapter, never twice running) | the *most interesting* print of the previous wall, slow Ken Burns + caption column (years ago, title, date, "Delt av", ♥/comment counts) sized for a two-line title |
| `ein-dag-som-i-dag` | `on_this_day` with ≥ 3 photos (≤ 9 per wall) | exhibition wall grouped by "For N år sidan" + year; pans slowly when wider than the frame, with a "Fleire minne →" cue and edge fade |

Hang sizes mix 2, 3 and 4 (never stranding a single photo, avoiding the same size twice running); more
than 75 % of scenes show several prints (unit-tested).

**Interest.** `strength(photo) = 0.78 × engine.interestOf(photo) + 0.2 if it has people + 0.08 if new`.
`interestOf` is the engine's cached 16×16 measurement (luma contrast, Hasler–Süsstrunk colourfulness,
mean gradient, damped for very dark/bright frames), computed once per decoded image together with the
average colour — microseconds, no extra decode.

## Transitions
The wall is never left bare: a bare wall with only the clock reads as a failed load.
- **omheng** (re-hang, FLIP): shared prints are lifted (pre-rendered lift shadow) and carried to their new
  places; leaving prints lift off while the new ones are already being hung. Chosen whenever scenes share
  photos.
- **lyssveip** (light sweep): a soft band of gallery light crosses the wall; old prints fade as it reaches
  them, new ones arrive in its wake, never on top of something still leaving.
- **blekk** (ink/paper wash, WebGL): only at the start of a chapter that gets a title card (named, and not
  opening with its own title scene). Three beats: (1) the paper soaks in from the edges while the old prints
  lift off — a darker, granulating pigment front with a tide line leaves clean fibred paper behind it;
  (2) the paper is held (`hold`) and the chapter title is printed on the clean field (z-index above the
  effect canvas); (3) the title leaves, then the paper withdraws from the centre and each print is hung
  the moment it is clear (`EffectSpec.onFrame`), with the scene's texts. The wash renders at 0.6 of the
  engine's resolution. **Adaptive guard:** the theme probes the wash once while the first wall is idle;
  if the probe or any run measures < 24 fps (`engine.effects.slow`), chapter starts use lyssveip for the
  rest of the session. Mix chapters and `nye-bilete`/`ein-dag-som-i-dag` openings change with
  lyssveip/omheng. Without WebGL or with motion `redusert`, chapter starts use lyssveip / a plain hang.
- **krossfade** (motion `ingen`): the new hang fades in over the old one, which stays at full strength
  until the new one is mostly there; the old words go first and the new ones arrive last, so no label
  ever sits over a leaving print and the wall is never two half-faded hangs.
- `cut` (harness/dev hint): no animation.

**First scene.** When every photo of the first scene has a `thumbhash`, the engine waits at most ~350 ms
for previews; the theme hangs `engine.placeholder(photo)` images and fades each preview in over its
placeholder as it decodes. The loading screen fades out as the first hang starts, and its words only
appear if loading takes longer than ~0.8 s.

## Review fixes vs. the sketch
1. Focus panel at 860×560: the engine's panel keeps Lukk, Lik, all four quick replies (wrapping, never
   masked), the field and Send fully visible; the thread is the only flexible, scrolling area and always
   starts on a whole comment.
2. Legibility at ~2 m: minimum caption size 16 CSS px (≈ 3 mm on the Surface at DPR 1.5), `--label`
   = max(16, 21 × scale) px; eyebrows ≥ 18 px; wall labels at 1.35 × / 1 × `--label`; hero meta at
   1.1 × `--label`.
3. Ink wash restricted to named chapter boundaries (see above).
4. On-this-day wall: tries to fit everything (prints shrink to 62 %), otherwise pans with a visible
   continuation cue; the cue fades when the pan reaches the end.
5. No dev controls in production (engine shows them only with `?dev`).

## Performance notes
Only `transform`/`opacity` animate (WAAPI). Frame shadows are static; the lift shadow is a separate layer
whose opacity animates. Wall grain is static SVG noise painted once. The WebGL canvas exists only while
blekk runs (≈ 1.8 s), at ≤ 0.75 × DPR and ≤ 1.6 MP. Ken Burns (hero) and the on-this-day pan are the only
continuous animations, and they pause with the director. ≤ 9 prints on the wall. Interest costs one 16×16
`drawImage` + `getImageData` per photo, cached with the decoded image.
