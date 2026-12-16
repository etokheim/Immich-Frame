# Stille

Calm, light main theme: **one photo at a time**, shown whole on a stone-white wall, with quiet words and almost no
motion. A good default for households that set *rørsle: redusert*. Design reference:
[`design/sketches/F-stille`](../../design/sketches/F-stille/README.md).

## Scenes (one photo each, in the chapter's order)
| Kind | When | Words |
|---|---|---|
| `bilete` | every plain photo | serif title (Immich description, if any) + «dato · stad» (or «Delt av …») |
| `kapittel` | first photo of a meaningful chapter | kicker («Frå albumet»), chapter title, subtitle / year span |
| `nye-bilete` | first photo of a `new` chapter | «I dag», «Nye bilete frå Marit», the lede |
| `minne` | every on-this-day photo (nearest year first) | «Minne · 14. desember», «For N år sidan», date · place |

Generic mixes never get a title. Captions off hides the plain captions; chapter words stay.

Layout (`src/layout.ts`, pure and unit-tested at all decision 0006 sizes): the photo is contained (never cropped);
words sit in one foot under the photo with the clock at its right end (room is kept for the engine's badge and
«Pausa» pill beside the clock). On wide frames an upright or square photo gets a column beside it (clock on top,
words at the bottom). Frames narrower than 600 px of usable width keep the clock in the top-right corner.

## Transitions
| Name | Use |
|---|---|
| `tona` | default: a slow dissolve when both photos have about the same shape, otherwise *through the wall* (old photo lets go, new one settles in with 4 px of lift). Old words always leave first. |
| `pust` | chapter boundaries: the wall rests for a beat before the next chapter. |
| `krossfade` | motion «ingen» (≤ 400 ms through the engine). |

No ambient motion while a photo is up; the wall's faint photo tint is two static layers crossfaded per scene.

## Performance
Opacity/transform only; one photo element and one text block per scene, so at most two photos are composited
during a transition. Shadows are static. No WebGL.

## Chrome
Stone-white panel and toast, dark pill controls, sage accent, the «Kommentarar» heading shown in small caps.
The clock carries `data-chrome-anchor="clock"`.
