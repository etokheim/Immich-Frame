# Nyttår

**Nyttårsnatt.** Fireworks over a midnight fjord: a village along the shore, pearl prints held up by strips of glitter
tape, the coming year in gold glitter numerals, and a countdown under the clock. Louder than Jul on purpose.

- **Role:** main theme (dark) and the content-matched theme for `occasion: new_year` chapters (27 December – 3 January;
  decision 0004). From 23:00 to 02:00 on New Year's night it has the wall whatever the settings say (decision 0024).
- **Backend:** DOM only. Sky, bursts and glitter are painted once on 2D canvases; what moves is those canvases, by
  `transform`/`opacity`.
- **Type:** Limelight (OFL) for titles and numerals, Inter for the rest.

## Scenes
| kind | composition |
|---|---|
| `kort` | Opening card: one print beside (portrait: above) the greeting. New Year chapters get the year in glitter numerals and, from 30 December, a line about the day; other chapters get their title. |
| `vegg` | 2–5 prints in one or two justified rows, slightly tilted. |
| `ein` | One print with a label. |

The countdown («2 dagar til 2027», «5 t 12 min til 2027») shows in December, «Godt nytt år!» on 1–3 January.

## Motion
| name | when | what |
|---|---|---|
| `rakett` | chapter start | The old wall sinks while rockets climb; the shells open and the new prints land in front of them. |
| `glitter` | within a chapter (most) | A shower of foil flakes while the wall is re-hung. |
| `sprett` | within a chapter | Prints pop up with a small overshoot. |
| `krossfade` | `motion: ingen` | Plain crossfade. |
| `tenn` | first scene | Prints pop up on the empty sky. |

- While a scene holds, motion `full` adds a distant shell behind the prints every 2–3 s and twinkling glints on the
  numerals. The pause between shells is itself a WAAPI animation, so pausing stops it without timers or rAF.
- **Midnight:** a salvo over the photos at 00:00 on 1 January, then an hour of it: a shell about every 0.6 s, a volley over
  the photos now and then, and rockets at every scene change. Under `redusert` only a short salvo. Burnt-out shells are
  reused, so the hour does not pile up canvases.
- Motion `ingen` has none of this. The fireworks painted into the sky keep that wall festive.
