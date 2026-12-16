# G · Lysbilete: a slide evening

**Run it:** open `design/sketches/G-lysbilete/index.html` (file:// works). `?scene=0…5` starts on a scene, `→` steps,
a tap on a slide opens the focus panel. Mockup only: the fixture photos are re-dated to 1978–1994 and the labels
are invented.

## Design stance
Old photos deserve the way they were first shown: the living room goes dark, the box of slides is laid out on a
**light table**, and then the projector **clicks** through them one by one. The slide is projected whole on a
warm dark wall with light spilling past its edges and a gentle lens falloff; the year is pencilled on each
cardboard mount. A content-matched chapter theme (`role: "chapter"`, affinity `vintage` and photos mostly older
than 2000), so it takes over old-photo chapters when «Tilpass tema til bileta» is on.

## Scenes
| Scene | Composition |
|---|---|
| `lysbord` | Light table with 2–4 square slide mounts (landscape or upright window, year on the mount). Opens a meaningful chapter under its name: kicker (year span / «Frå albumet»), serif title, «N lysbilete». One row when wide, a 2×2 grid otherwise (always full rows). |
| `projeksjon` | One projected slide, contained, with its beam; caption line «dato» (serif) · stad / delt av · «3 av 12». |

## Motion
* **klikk** (slide → slide) — the carousel pulls the slide out sideways, the bare lamp shows for a beat, the next
  slide drops in with a 3 px jolt and a short lamp flicker. Under «redusert»: no jolt or flicker.
* **karusell** (to/from the light table) — the tray advances: everything travels one step left, mounts staggered;
  the table stays lit between two tables.
* **krossfade** — motion «ingen».
Nothing moves while a slide is up (no idle flicker: decision 0006).

## Review (vision pass on the sketch, 4 sizes)
Kept: light table + mounts read as a slide evening; the lamp beat. Fixed for the implementation: clock/date
colliding with slides and the table (now a reserved top band), a portrait-window label running into the window
(a fixed label band on every mount), an empty grid slot on portrait frames (2 or 4 mounts there), the count
wrapping into the controls (one line, hidden when narrow), and a stronger beam around the projected slide.
