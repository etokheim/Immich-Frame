# Galleriveggen

The default theme: family photos as matted, framed prints on a softly lit, warm gallery wall. Production
version of `design/sketches/A-galleriveggen`, with the design review's and the live review's fixes.

## Design stance
Every scene is a *hang*, not "the next image". Prints follow the approved mockup: a generous paper-white
mount (8.5 % of the print, weighted bottom strip) in a black frame for photos with people, and otherwise a
white float mount, light oak or black, per photo (stable, so a print keeps its frame when re-hung). Shadows
are the mockup's contact + soft drop shadow, with a static spot glow above each print. Cormorant Garamond for display type,
Inter for labels (both self-hosted, OFL, `fonts/`). Warm limestone wall, one terracotta accent. The wall
light is tinted gently by the colours of the photos on it (idea from sketch B): two pre-rendered gradient
layers whose opacity crossfades.

**Labelling.** As in the mockup, each print's date is pencilled on its mat's bottom strip, with a rose
«♥ n» when someone liked it (refreshed on live likes). This is all-or-nothing per scene and only when every
mat can hold ≥ 16 px text; otherwise a multi-print hang (`salong`, `par`) carries *one* museum-style wall
label centred under it (date span + «Delt av …»). Single-photo scenes keep their own caption block (hero
column, diptych captions, on-this-day year labels). Photo titles prefer the Immich description
(`FramePhoto.description`). The masthead shows a small uppercase kicker over the chapter's name («I DAG ·
FRÅ MARIT» / «Nye bilete», «FRÅ ALBUMET» / «Hytta»); scenes with their own big title or caption column
(`nye-bilete`, `hovud`, `ein-dag-som-i-dag`) and generic `mix` chapters leave it empty. Under the clock and
the uppercase date, a hairline **progress bar** fills over the scene's dwell (one linear `scaleX` WAAPI
animation in the theme layer: compositor-only, paused with the director, reset when a transition starts;
hidden under motion `ingen`).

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
- **blekk** (ink/paper wash, WebGL): at the start of a chapter that gets a title card (named, and not
  opening with its own title scene), and — without a card, as in the mockup — at the start of chapters that
  open with their own title scene (`nye-bilete`, `ein-dag-som-i-dag`). Three beats: (1) the paper soaks in from the edges while the old prints
  lift off — a darker, granulating pigment front with a tide line leaves clean fibred paper behind it;
  (2) the paper is held (`hold`) and the chapter title is printed on the clean field (z-index above the
  effect canvas); (3) the title leaves, then the paper withdraws from the centre and each print is hung
  the moment it is clear (`EffectSpec.onFrame`), with the scene's texts. The wash renders at 0.6 of the
  engine's resolution. **Adaptive guard:** the theme probes the wash once while the first wall is idle;
  if the probe or any run measures < 24 fps (`engine.effects.slow`), chapter starts use lyssveip for the
  rest of the session. Mix chapters change with lyssveip/omheng. Without WebGL or with motion `redusert`, chapter starts use lyssveip / a plain hang.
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
2. Legibility at ~2 m: nothing under 16 CSS px (uppercase eyebrows ≥ 15 px), `--label` = max(16,
   18.5 × scale) px; otherwise the mockup's proportions (kickers ≈ 0.8 × `--label`, ledes ≈ 19 px × scale).
3. Focus panel (engine chrome, skinned under `.k-chrome[data-chrome-theme="galleriveggen"]`): paper-white
   card, uppercase kicker, description title, round initial avatars (colour per Immich user id), flat
   comment rows under «KOMMENTARAR», full pills, 2 × 2 quick-reply grid, dark Send (beige when empty).
4. Ink wash restricted to chapter boundaries (see above).
5. On-this-day wall: tries to fit everything (prints shrink to 62 %), otherwise pans with a visible
   continuation cue; the cue fades when the pan reaches the end.
6. No dev controls in production (engine shows them only with `?dev`).

Parity with the mockup is reviewed side by side with `node tools/harness/src/parity.mjs` (see
`docs/galleriveggen-parity.md`).

## Performance notes
Only `transform`/`opacity` animate (WAAPI). Frame shadows are static; the lift shadow is a separate layer
whose opacity animates. Wall grain is static SVG noise painted once. The WebGL canvas exists only while
blekk runs (≈ 1.8 s), at ≤ 0.75 × DPR and ≤ 1.6 MP. Ken Burns (hero) and the on-this-day pan are the only
continuous animations, and they pause with the director. ≤ 9 prints on the wall. Interest costs one 16×16
`drawImage` + `getImageData` per photo, cached with the decoded image.
