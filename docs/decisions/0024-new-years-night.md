# 0024 — New Year's night

**Decision.** From 23:00 on 31 December to 02:00 on 1 January (frame time) a frame shows only New Year photos, in the
Nyttår theme, whatever its main theme, evening theme, album themes, content matching or Home Assistant theme command say.
A frame without New Year photos carries on as usual.

- **New Year photos** are those of the `new_year` occasion (decision 0004): taken 31 December or 1 January of any year,
  tonight's included, or in an album named for New Year.
- **The server decides.** `scheduler.ts` limits the programme and sets `themeOverride: "nyttar"` on every chapter.
- **On the hour.** Displays queue chapters ahead, so near an edge each programme page carries `until`. When it has passed,
  the display drops its queue at the next scene and asks from the start.
- **What still holds:** pause, screen-off, hidden photos, motion and evening dimming.
- **The show:** the theme fires shells for the hour from 00:00, in the display's own time, with motion `full` only.
