# Galleriveggen ↔ mockup parity (living checklist)

The approved mockup `design/sketches/A-galleriveggen/index.html` is the visual spec for the production theme
`themes/galleriveggen`. This list is the result of a side-by-side audit at the decision 0006 viewports
(1480×1040, 990×690@1.5, 860×560, 560×560, 600×800) with `node tools/harness/src/parity.mjs`, which writes
mockup | implementation pairs to `tools/harness/out/galleriveggen/parity/<viewport>/`.
Delete this file once every item is done (superseded docs are deleted; git keeps the history).

Legend: ☐ open · ☑ done · ✗ deliberately not copied (reason given).

## Masthead
- ☑ **Next-transition progress bar** under the date (2 px hairline track, dark fill growing left → right
  over the scene's dwell). Transform-only (`scaleX`), one WAAPI animation per scene in the theme layer, so
  it pauses with the director (focus, pause command, hidden page) and resets when a transition starts.
- ☑ Placard = small uppercase tracked kicker («I DAG · FRÅ MARIT», «FRÅ ALBUMET») over an italic serif
  title, at the mockup's size (the build showed a 44 px title alone).
- ☑ Clock: medium-weight serif time at the mockup's size, date as an uppercase tracked kicker.

## Prints
- ☑ Paper-white mounts: mockup mat proportion (8.5 % of the unit, weighted bottom 1.45×) in `#fbf8f2`,
  with the 1 px white inner bevel; deeper mockup frame shadow and spot glow (0.62).
- ☑ Frame finishes as in the mockup: black for people photos, and white float mounts / light oak / black
  for the rest (per photo, stable across re-hangs). Walnut and the per-chapter single finish go.
- ☑ Pencilled date (italic serif) and rose «♥ n» on the mat's bottom strip, when every print in the scene
  is large enough for ≥ 16 px; otherwise the scene keeps its single wall label.
- ☑ Moved prints' spot glow fades up after an omheng (mockup `.glow` animation).
- ✗ Salon composition: the mockup centres a wide lead with two prints per side; production's
  `layoutSalon` picks the strongest photo for the centre slot by score, so the lead can be a portrait.
  Kept (it is content-driven); revisit only if the owner asks.

## Scenes
- ☑ Nye bilete: lede «… har lagt til **5 nye bilete** i dag.», kicker/lede/by-line at mockup sizes.
- ☑ Diptyk/par captions: italic title = photo description (else date / years ago), and an uppercase
  tracked kicker line «NY I DAG · 27. MARS 2015 · MARIT».
- ☑ Hovud caption: title = description when present; date as an uppercase kicker; «Delt av» with avatar
  and album on the second line; ♥ and comment counts always shown when activity is on (also 0).
- ☑ Ein dag som i dag: mat dates/hearts and the mockup's finishes (via the print items above).
- ☑ Photo descriptions: Immich `exifInfo.description` flows through `FramePhoto.description`
  (server + fake Immich + harness fixtures) and is the preferred title everywhere.

## Transitions
- ☑ Lyssveip band at the mockup's strength (0.38 / 0.72 peak instead of 0.24 / 0.46).
- ☑ Blekk wash in the wall's own paper with a faint tide mark (was a heavy pigment band).
- ☑ Blekk also opens `nye-bilete` and `ein-dag-som-i-dag` chapters (mockup), without a title card since
  those scenes carry their own title; the FPS guard (probe + `effects.slow`) still downgrades to lyssveip.
- ☑ Ken Burns at the mockup's 26 s / 1.1×.
- ✗ Ink covering faces mid-way and the paper reveal on an empty first wall: kept the review fixes (prints
  lift off before the wash; the first scene is hung, not revealed).

## Focus mode (comment panel) — top priority
- ☑ Near-white card (`#fdfbf7`, measured against the mockup render), 4 px radius, 480 px max width, soft warm shadow; print mat `#fbf9f5`; ~30 px padding.
- ☑ 32 px round initial avatars, deterministic colour per Immich user id, 12 px gap, flat rows (no
  dividers), «KOMMENTARAR» heading under a hairline.
- ☑ Full pills: «Lukk ×» and «Lik» white outlined pills, quick replies as a 2×2 grid of equal oatmeal
  (`#f3ede3`) pills, input and Send pills; Send dark ink when enabled, muted beige (`#d6cdbf`) when empty.
- ☑ Kicker: uppercase tracked sans (600), muted — not italic rust serif.
- ☑ Title: the Immich description when present; otherwise people / place / date, and never the album name
  twice (attribution stays «Delt av X · «Album»» once).
- ☑ Like line «Ola likte dette» in muted sans.
- ☑ Comments flow from the top of a flexible thread; chips and composer anchored to the panel bottom.

- ✗ Portrait/small bottom sheet: quick replies stay a 2 × 2 grid (the mockup fits one row at 600 px with
  smaller pills) and the «KOMMENTARAR» heading drops when the sheet is short; both keep text ≥ 15 px.

## Avatars
- ☑ Initial + deterministic colour per Immich user id (`avatarColor`, theme + engine palettes) in focus comments,
  toasts, hero credit and the Nye bilete by-line. Colours differ from the mockup's hand-picked ones by design.

## Toast
- ☑ Near-white card in the masthead band, no accent stripe, mockup proportions.

## Not in scope here
- Nav arrows, pause button, home/overview, notification badge: engine chrome owned by the parallel
  navigation branch.
