# F · Stille: one photo, a quiet wall

**Run it:** open `design/sketches/F-stille/index.html` (file:// works; photos come from `../assets/fixture.js`).
`?scene=0…7` starts on a scene; `→`/`←` step, the dev pill bottom-left shows the scene and transition, a tap on the
photo opens the focus panel (`Esc` closes it). Mockup only: titles, places and sharers are invented, nothing is stored.

## Design stance
The calmest possible frame: **one photo at a time**, shown whole (never cropped), on a stone-white wall that takes
a faint breath of the photo's colour. Words are few and quiet: an italic serif title when the photo has one, a
small sans line with the date and the place (or who shared it), and a light clock. It is meant to be the default
for households that set *rørsle: redusert*.

## Scenes
| Scene | When | Words |
|---|---|---|
| `bilete` | every plain photo | serif title (Immich description) + «dato · stad / Delt av …» |
| `kapittel` | first photo of a meaningful chapter | small kicker («Frå albumet»), the chapter title large, the year span |
| `nye-bilete` | first photo of a `new` chapter | «I dag», «Nye bilete frå Marit», the lede |
| `minne` | every on-this-day photo | «Minne · 14. desember», «For N år sidan», the date |

Layout: words in one foot under the photo with the clock at its right end; on wide frames an upright (or square)
photo gets a column beside it instead (clock on top, words at the bottom, both aligned to the photo's edges). On
narrow frames the clock moves to the top-right corner.

## Motion
* **tona** — a slow dissolve when the two photos have the same shape; otherwise *through the wall*: the old photo
  lets go, the new one settles in with 4 px of lift. The old words always leave first.
* **pust** — between chapters: the wall rests for a beat before the next chapter's first photo.
* **krossfade** — motion «ingen».
No ambient motion at all while a photo is up (no Ken Burns, no progress bar).

## Review (vision pass on the sketch, 4 sizes)
Kept: whole photos, the left-aligned stack, the clock away from the photo. Fixed for the implementation:
the clock grazing the photo's corner on square frames (now its own band or the foot), double exposures in
the crossfade between differently shaped photos (now *through the wall*), the comment thread being cut by the
composer in the portrait focus sheet (the engine's focus panel is used, with Stille's colours).
