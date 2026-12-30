# 0004 — Content collections are computed by us

**Decision.** The server builds each frame's programme from synced photos in visible, non-excluded
albums. Collections use every eligible album membership, not just the album picked for likes and
comments. Active windows use the frame's `timeZone`; capture dates use Immich's photographer-local
`localDateTime`, without converting them into the frame's timezone.

| Collection | Eligibility and chapter metadata |
|---|---|
| `new` | First seen by the frame less than 24 hours ago, grouped by uploader. The initial import is seeded as old. |
| `birthday` | A birthday registered for the frame from three local calendar days before its anniversary through the day itself. 29 February is observed on 28 February in non-leap years. Include photos within one day either side of anniversaries in earlier years, including year-boundary neighbours, and photos from albums whose name or description mentions the person's name or contains `bursdag`/`fødselsdag`. Name matches use whole words, ignoring case and diacritics. A matching name in owner-visible Immich people is an extra signal, not required. The chapter has occasion `birthday`, the registered ID and name, and a Nynorsk title that includes the turning age when available. |
| `occasion` | **Christmas:** 1–26 December inclusive; photos taken 20–31 December in earlier years, or album names containing `jul`, `julaftan`, or `julaften` as whole words. **New Year:** 27 December – 3 January inclusive; photos taken 31 December or 1 January of any year (so the night just celebrated comes in as it is shared), or album names containing `nyttår`, `nyttårsaftan`, `nyttårsaften`, `nyttårsfest` or `nyttårskveld` as whole words. In the season, `new` chapters split New Year photos from the rest and carry the occasion, as does `on_this_day` on the two days themselves, so the theme follows. New Year's night: decision 0024. **Constitution Day:** 14–17 May inclusive; photos taken 17 May, or album names containing `17. mai`, `syttande`, or `nasjonaldag` (words, ignoring punctuation, case and diacritics). The occasion key is `christmas`, `new_year` or `constitution_day`. |
| `on_this_day` | Capture month/day equals the frame's current local month/day in an earlier year. `yearsAgo` contains the distinct offsets of the selected photos; a single offset is also shown as the subtitle. |
| `album_story` | One album with at least four available photos. Skip the sole included album if it supplies the entire library. Title = album name; subtitle = trimmed first line of the description, otherwise the album's capture year or year span (or a generic album label if undated). Show 4–12 members in capture-date order (undated last), sampling evenly by chronological rank and including both available ends. Start with the most recently created or updated eligible album (including its last asset modification), then rotate in that order, skipping unavailable albums. |
| `trip` | Group dated photos chronologically by EXIF place: city plus country if available, otherwise a 0.1° GPS cell, otherwise country. The most frequent city is home; its known GPS cells and country-only matches also count as home. A change of place, a gap over 36 h, or a span over 21 days starts a new cluster; photos without usable location do not participate in geographic clusters. A geographic trip requires a known home and at least six photos away from it. A named album also qualifies without a home or location if all its dated photos form one temporal cluster with at least six photos. Identical member sets prefer the named album. The title is the album name or the place and first capture month/year in Nynorsk (with a generic label for GPS-only trips). Show 6–12 chronologically sampled photos. |
| `vintage` | Captures before `VINTAGE_BEFORE_YEAR` (default `2000`); show only vintage photos, chronologically sampled, with `yearRange` from the earliest and latest photos actually selected. |
| `mix` | Any photo; prefer newer captures and favourites. Group by theme override when possible. No title or subtitle. |

**Scheduling.** Prioritize due `new` → `birthday` → `occasion` → `on_this_day` chapters. New starts a
fresh programme when eligible and recurs after at least 45 estimated playback minutes **and** six
intervening chapters. Birthday and on-this-day recur every six estimated hours, occasion every three;
these three feature cooldowns start fresh on a new local day. Timing is estimated at nine seconds per
photo, independent of playback speed and theme. When no feature is due, rotate `album_story`, `trip`,
and `vintage`, reserving two `mix` chapters after each specialty (about two-thirds mix when enough
specialties are eligible, more otherwise). The same album can tell a story only once per three
estimated programme hours; at least four other chapters separate any two stories. These limits
carry across known cursors, including at local midnight. Do not repeat a kind back-to-back unless
it is `mix`. A fresh programme starts a new rotation. Only `mix` may pad with other photos.

Exclude up to 24 unique recently shown/queued assets, shrinking the window on small frames so at
least three photos (or the full library if smaller) remain playable. Ignore shown reports more than
seven days old. When due, `new` may reuse recently shown photos if no fresh new photos remain.

**Why.** Immich's own memories are generated per owner, from that user's own library; a viewer with
shared albums gets none. Immich also exposes no asset-added-to-album timestamp, so the frame tracks
first-seen itself. See [Immich API](../immich-api.md).
