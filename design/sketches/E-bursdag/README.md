# E · Bursdag: flagg og helsing

**Run it:** open `index.html` directly or serve `design/sketches/` over HTTP. Self-contained; fonts from
`themes/galleriveggen/fonts`, photos from `../assets/photos`. Dev pill: Helsing · Bord · Par · Konfetti ·
Fokus. URL: `?scene=helsing|bord|par`, `?focus=1`, `?dev=0`.

## Design stance
A Norwegian family birthday, grown-up: a paper wall with a muted pennant garland, instant prints pinned up
by hand, a few pieces of confetti, and a typographic greeting with the name large and the age as an outlined
numeral.

## Key choices
- Wall: warm paper white; garland of triangular pennants in dusty rose, ochre, sage, faded blue, flag red.
- Prints: white instant-print cards with a deeper bottom strip for the date; slight tilt.
- Type: Cormorant Garamond (name semibold, greeting italic), Inter for clock and dates.
- Motion: confetti falls once at a chapter start; within a chapter prints are swapped by hand.

## Review (vision) → carried into the implementation
- The outlined age numeral brushed the name → the name is sized to keep clear of the numeral column.
- «Gratulerer med dagen» as small caps was easy to miss → set as a large italic line.
- Rows of three left a deep empty band on wide frames → one large print beside a column of two.
- Isolated confetti flecks at the edges looked like dirt → confetti only near the composition, never on
  prints, texts or the masthead.
