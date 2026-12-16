# Bursdag

**A birthday wall.** Warm paper, a pennant garland (flaggranke) in muted colours across the top, instant
prints pinned up by hand with round-headed pins, and a few pieces of paper confetti lying in the gaps.
The greeting is typographic: «Gratulerer med dagen», the name large in Cormorant, «fyller 7 år» and the
turning age as a big outlined numeral. Festive but grown-up: muted palette, no balloons, no bouncing.

- **Role:** main theme (light) and the content-matched theme for `birthday` chapters (affinities
  `occasion: birthday` and `collection: birthday`, score 1). Sketch: `design/sketches/E-bursdag/`.
- **Backend:** DOM only; `transform`/`opacity` animation, static shadows, nothing moves while a scene holds.

## Scenes
| kind | composition |
|---|---|
| `helsing` | Opening greeting of a meaningful chapter: one tilted print and the greeting. Birthday chapters show «Gratulerer med dagen» (italic), the person's name, «fyller N år» (age parsed from the server title «Ingrid fyller 7»; «har bursdag» when unknown) and, on landscape frames, the age as a large outlined numeral at the column's right edge (the name is sized to keep clear of it). Other chapters use their own kicker/title. |
| `bord` | 2–5 instant prints in justified rows with a casual tilt (≤ 2.2°) and a pin each; on wide frames three prints become one large print beside a column of two when that shows the photos larger. Static confetti is scattered in the free space (never on prints, texts or the masthead). |
| `ein` | One print with a gallery label beside or under it (as in Jul). |

Masthead under the garland: kicker («Bursdag · Ingrid») and title («Ingrid fyller 7») on the left, clock on
the right (`data-chrome-anchor="clock"`).

## Transitions
| name | when | what |
|---|---|---|
| `konfetti` | chapter start (and the first scene of a birthday) | A handful of paper confetti falls once while the old prints are gathered off to the left and the new ones are laid on the wall. |
| `kast` | within a chapter | Old prints are swept left; new prints come in from the right and settle with a small tilt. |
| `krossfade` | `motion: ingen` | Plain crossfade. |
| `legg` | first scene of other chapters | Prints are laid on an empty wall. |

## Chrome
Paper-white focus panel and toasts, rose-red accent, the toast sits under the garland.

## Performance notes
- The garland is one inline SVG (redrawn on resize), the paper grain one 200 px tile made once.
- Falling confetti: ≤ 34 small divs with one WAAPI transform each, removed when the transition ends.
- Harness SwiftShader FPS during transitions ≈ 59–60 at all five viewports (indicative only); a real-device
  check on the Surface Pro 2 is still required.
