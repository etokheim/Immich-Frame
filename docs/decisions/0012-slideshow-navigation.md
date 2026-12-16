# 0012 — Slideshow navigation and controls

- **Swipe.** A horizontal swipe on the wall moves one scene: right-to-left is *next*, left-to-right is
  *previous*. It works for touch and for a pointer drag (mouse/pen). A swipe needs either ≥ 64 px
  (or 9 % of the width, whichever is larger) or a quick flick (≥ 0.45 px/ms over ≥ 32 px), and the
  movement must be clearly horizontal (|dx| ≥ 1.4 × |dy|). The stage uses `touch-action: pan-y`, so a
  vertical gesture stays with the browser (the Home Assistant page can still scroll). The click that
  follows a swipe is swallowed, so a swipe that starts on a photo never opens focus mode. Arrow keys do
  the same; space toggles pause.
- **Controls.** Tapping empty wall (not a photo; a tap on a photo still opens focus mode), tapping the
  bottom edge band (8 % of the height, 48–96 px, where the bar appears; full-bleed scenes such as Kino's
  may have no bare wall), or moving a mouse, reveals one engine-owned control bar at the bottom: **‹ Førre · ❚❚ Pause / ▶ Spel av ·
  ⌂ Oversikt · Neste ›**. It hides after 4 s without interaction (a hovering mouse keeps it), on a second
  tap on the wall, and while focus mode or the overview is open. Targets are ≥ 56 px. The bar is skinned
  through chrome variables and can be restyled by a theme (see `docs/themes.md`).
- **Previous.** The director keeps a bounded history of the last 24 scenes it showed (plans, not DOM).
  *Previous* re-enters the last one with the theme's normal transition and puts the current scene back at
  the head of the queue, so *next* returns to where the viewer was. History crosses chapter and theme
  boundaries; a scene whose theme is no longer active switches theme first.
- **Pause is per display.** The pause button, the «Pausa» pill and space pause *this* browser only
  (director reason `user`, kept in memory). Nothing is sent to the server, so other displays of the frame
  keep playing and a reload (here or elsewhere) plays again. There is no frame-wide pause: Home Assistant
  has no `pause`/`resume` command and its state has no `paused` field. Owner: pausing one tablet must not
  pause the others. A server answers an old `pause`/`resume` command with `400 invalid_request` (the
  command schema rejects it; a silent 204 would hide a stale HA automation), the display route
  `POST /api/f/{token}/control` is gone (404), and a `paused` flag stored by an older version is dropped
  when overrides are read; no migration was needed because overrides are a JSON column.
- **Idle resume.** The pause resumes by itself after `settings.pauseMinutes` (default 10, 0 = never;
  owner setting) without any interaction, so a forgotten tap does not freeze the wall for days.
- **Screen pause is separate.** An allowlisted HA parent can pause the embedded display with
  `immich-family-frame:screen-pause` (reason `screen`, see `docs/home-assistant.md`). The two reasons are
  independent: a screen wake never clears a pause from the button, and the button never undoes a screen
  pause.
- While paused and the bar is hidden, a «Pausa» pill sits beside the theme's clock together with the
  unread badge (decision 0013), not over the bottom of the wall where it would cover photos for hours.
  Tapping it brings the bar back.
- *Next* and *previous* while paused move one scene and stay paused.
