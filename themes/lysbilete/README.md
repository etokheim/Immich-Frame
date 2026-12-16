# Lysbilete

A slide evening: dark, warm, and made for **old photos**. `role: "chapter"`, `tone: "dark"`, affinities
`vintage` (0.95) and «mostly taken before 2000» (0.8), so with «Tilpass tema til bileta» on it takes over
old-photo chapters from any main theme (see *Content matching* in `docs/themes.md`). It can also be chosen per
album, forced by Home Assistant, or used as the evening theme. Design reference:
[`design/sketches/G-lysbilete`](../../design/sketches/G-lysbilete/README.md).

## Scenes
| Kind | Composition |
|---|---|
| `lysbord` | A light table with 2–4 square cardboard slide mounts (a landscape, upright or square window; the year pencilled on the mount). A meaningful chapter opens here under its name (kicker = year span or «Frå albumet», serif title, «N lysbilete»). One row when wide, a 2×2 grid otherwise — always full rows. |
| `projeksjon` | One projected slide, contained, with light spilling past its edges, a warm cast and lens falloff (static layers); caption «dato» · stad/delt av · «3 av 12». |

Meaningful chapters: the table first, then every slide projected in order with a count. A generic mix (only when
Lysbilete is forced) has no title or count and lays a few slides on the table every sixth scene or so.

## Transitions
| Name | Use |
|---|---|
| `klikk` | slide → slide: the slide is pulled out sideways, the bare lamp shows for a beat, the next slide drops in with a 3 px jolt and a short lamp flicker. «Redusert»: no jolt/flicker. |
| `karusell` | to/from the light table: the tray advances one step left, mounts staggered; the table stays lit between two tables. |
| `krossfade` | motion «ingen». |

Nothing animates while a slide is up (no idle flicker), so no GPU work between transitions.

## Chrome
Warm dark panels and toasts with cream text and an amber accent, rounded-rectangle controls like slide mounts. The
clock sits in its own dark band at the top right (`data-chrome-anchor="clock"`), so the badge never covers a slide.
