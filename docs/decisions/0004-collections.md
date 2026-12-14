# 0004 — Content collections are computed by us

**Decision.** The server groups the frame's assets into **collections**. The scheduler builds a
programme of chapters from them; each chapter is one collection shown in a suitable theme.

| Collection | Source signal |
|---|---|
| `new` | First time *we* saw the asset in a frame album (first-seen; the initial sync seeds everything as old), grouped by uploader (`owner`). |
| `on_this_day` | `localDateTime` month and day equal today's in earlier years. |
| `birthday` | Birthdays are registered **in our admin** per frame (name + date; Immich `people` is not visible to a non-owner frame user, see `docs/immich-api.md`). From 3 days before until the day itself: photos taken on that person's birthday in earlier years, plus albums whose name mentions the person or «bursdag». If `people` ever arrives (frame user owns photos), use it as an extra signal. |
| `album_story` | One album shown as a story (name and description used as the title). |
| `occasion` | Christmas or 17 May by date, plus album-name keywords (`jul`, `bursdag`, `17. mai`, …). |
| `trip` | Assets clustered by time gap and place (city/GPS). |
| `vintage` | Year taken < 2000 (configurable). |
| `mix` | Everything else, weighted (recency, favourites, not recently shown). |

**Why.** Immich's own memories (on this day and birthdays) are generated per *owner* from that user's own
library only, so a frame user with shared albums gets none. This was verified in v3.4.2 source; see
`docs/immich-api.md`. Immich has no "added to album at" timestamp, hence our first-seen tracking.

**Repeat avoidance.** The kiosk reports which assets it has shown. The scheduler down-weights recently
shown assets per frame.