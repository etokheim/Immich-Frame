# Jul

**Julekveld.** A Christmas evening in a Norwegian living room: spruce-green painted boards, a candle's pool
of warm light low on the wall, and cream prints clipped with birch pegs to a red wool thread. A straw star
(halmstjerne) and four advent candles by the clock are the only ornaments; the photos carry the warmth.
Tasteful, not kitsch: no santas, no glitter, no animated snow on an idle wall.

- **Role:** main theme (dark) and the content-matched theme for `occasion: christmas` chapters
  (affinity score 1, decision 0005). Sketch: `design/sketches/D-jul/`.
- **Backend:** DOM only (no WebGL); everything that moves is `transform`/`opacity`, shadows are static.
  Nothing animates while a scene holds (decision 0006).

## Scenes
| kind | composition |
|---|---|
| `kort` | Opening card of a meaningful chapter: one print on a ribbon from a brass nail, and the greeting — straw star, kicker («Frå jula · 2015 – 2025»), «God jul» in large Cormorant italic, a gold rule, and a countdown («10 dagar att til julaftan», «I morgon er det julaftan», «Første juledag»…). Landscape frames put the greeting in a column on the right; portrait and square frames put it under the print. Prefers a landscape photo with people. |
| `snor` | 2–5 prints on one or two threads that run across the wall with a gentle sag; each print hangs from a peg at its centre with a small alternating tilt. Justified rows (one photo height per row; rows may differ), chosen to maximise photo area without a postage stamp under a banner. |
| `ein` | One print on a ribbon with a gallery label beside it (title from the Immich description, people or place; the second line names the place or album, as the strip already carries the date). Used for a single leftover photo, a portrait with people now and then, and to split a panorama from a tall portrait. |

Captions: the date (year only for the whole scene if any print is narrow) and «♥ n» when someone liked the
photo, in the mat's bottom strip. With captions off the strip disappears.

Masthead: chapter kicker and title on the left (none for mixes or on the card), clock and long date on the
right with `data-chrome-anchor="clock"` for the engine's badge and «Pausa» pill. Advent candles: one lit per
Advent Sunday that has come, all four from Christmas Eve to Epiphany, hidden otherwise.

## Transitions
| name | when | what |
|---|---|---|
| `glod` | chapter start | Candle light (a warm radial glow with the straw star) rises over the old wall; the new prints swing in in front of it and the light settles back into the boards. |
| `snofall` | within a chapter (about half) | 20–36 soft flakes drift down once while the old wall fades and the new prints swing onto the thread. |
| `sving` | within a chapter | Old wall fades; prints swing onto the thread from their pegs with a damped pendulum. |
| `krossfade` | `motion: ingen` | Plain crossfade. |
| `heng` | first scene | Prints swing in on an empty wall (no outgoing scene). |

All honour `ctx.signal` (finish to the end state) and the harness `hint` (`cut` or a name above).

## Chrome
Spruce focus panel and toasts with cream type and a gold accent, a soft red like, a dark control bar with a
gold pause button and a quiet dark badge (no red pill next to the clock).

## Performance notes
- One board texture tile (six boards with faint grain) is drawn once per activation into a data URL.
- Snow: ≤ 36 small divs, one linear WAAPI transform each, removed when the transition ends.
- Harness SwiftShader FPS during transitions ≈ 59–60 at all five viewports (indicative only); a real-device check on the
  Surface Pro 2 is still required.
