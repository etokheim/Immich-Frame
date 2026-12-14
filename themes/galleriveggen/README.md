# Galleriveggen

The default theme: family photos as matted prints on a softly lit, warm gallery wall. Production version
of `design/sketches/A-galleriveggen`, with the design review's fixes.

## Design stance
Every scene is a *hang*, not "the next image". Prints have a mat (pencilled date on the bottom mat) and a
float mount, oak or black frame, chosen per photo. Cormorant Garamond for display type, Inter for labels
(both self-hosted, OFL, `fonts/`). Warm limestone wall, one terracotta accent. The wall light is tinted
gently by the colours of the photos on it (idea from sketch B): two pre-rendered gradient layers whose
opacity crossfades.

## Scenes (`planScenes`)
| kind | when | what |
|---|---|---|
| `nye-bilete` | first scene of a `new` chapter | "Nye bilete *frå Marit*" text column + a loose pile of up to 5 prints |
| `salong` | 2–5 photos (most scenes) | balanced salon hang on a shared centre line; brute-forces centre piece and arrangement; rows in portrait frames |
| `diptyk` | 2 photos with a portrait | equal-height pair (stacked when clearly bigger) with captions |
| `hovud` | 1-photo chapters; ~40 % "echo" of a print from the previous wall, max once per chapter | hero print with slow Ken Burns + caption column (years ago, title, date, "Delt av", ♥/comment counts) |
| `ein-dag-som-i-dag` | `on_this_day` with ≥ 3 photos (≤ 9 per wall) | exhibition wall grouped by "For N år sidan" + year; pans slowly when wider than the frame, with a "Fleire minne →" cue and edge fade |

Hangs are chunked 3–5 (never stranding a single photo); more than 75 % of scenes show several prints
(unit-tested).

## Transitions
- **omheng** (re-hang, FLIP): shared prints are lifted (pre-rendered lift shadow) and carried to their new
  places; leaving prints lift off; new prints are hung. Chosen whenever scenes share photos.
- **lyssveip** (light sweep): a soft band of gallery light crosses the wall; old prints fade as it reaches
  them, new ones arrive in its wake, never on top of something still leaving.
- **blekk** (ink/paper wash, WebGL, chapter boundaries only): the old hang is lifted off *first*, so the
  wash only ever covers bare wall (fixes "the wash looks like a fault when it half-covers faces"). The wash
  soaks in from the edges in paper colours tinted by the next chapter, the chapter title is printed on the
  wet paper (z-index above the effect canvas), the wash withdraws from the centre, then the new prints are
  hung. Without WebGL or with motion `redusert`, chapter starts use lyssveip / a plain hang.
- **krossfade**: a dip through the bare wall (no double exposure) — used for motion `ingen`.
- `cut` (harness/dev hint): no animation.

## Review fixes vs. the sketch
1. Focus panel at 860×560: the engine's panel keeps Lukk, Lik, all four quick replies (wrapping, never
   masked), the field and Send fully visible; the thread is the only flexible, scrolling area and always
   starts on a whole comment.
2. Legibility at ~2 m: minimum caption size 16 CSS px (≈ 3 mm on the Surface at DPR 1.5), `--label`
   = max(16, 21 × scale) px; mat dates in Inter (Cormorant's small x-height read too small) and only when the
   mat can carry them at ≥ 16 px; reaction counts and diptych/hero captions at `--label` or larger.
3. Ink wash restricted to chapter boundaries and to bare wall (see above).
4. On-this-day wall: tries to fit everything (prints shrink to 62 %), otherwise pans with a visible
   continuation cue; the cue fades when the pan reaches the end.
5. No dev controls in production (engine shows them only with `?dev`).

## Performance notes
Only `transform`/`opacity` animate (WAAPI). Frame shadows are static; the lift shadow is a separate layer
whose opacity animates. Wall grain is static SVG noise painted once. The WebGL canvas exists only while
blekk runs (≈ 1.8 s), at ≤ 0.75 × DPR and ≤ 1.6 MP. Ken Burns (hero) and the on-this-day pan are the only
continuous animations, and they pause with the director. ≤ 9 prints on the wall.
