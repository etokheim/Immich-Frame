# 0013 — Like and comment notifications

- **What counts.** A like or comment by *another* Immich user on a photo in the frame's eligible set
  (visible, not excluded album; asset not gone). The frame user's own activity never notifies.
  Album-level comments (no asset) are ignored.
- **Model (server).** The activity poller (and each album's first activity baseline) records such
  activity in `notifications` with a monotonic `seq`. Activity that existed before an album's baseline
  is stored as history (`initial`): it is listed but never unread, so connecting a frame to an album
  with years of comments does not light up the badge. A like that is taken back (or a deleted comment)
  disappears from the list on the next poll.
- **Unread is per frame**, not per display: `frames.notifications_seen` is the highest `seq` that has
  been seen. Unread = non-initial rows with a higher `seq`. Opening the overview's notification list
  marks everything shown as seen (`POST /notifications/seen {upTo}`; clamped to the newest existing
  `seq`), and every display of the frame receives the new count over SSE (`notifications` event).
  The admin preview cannot mark anything seen.
- **Default rendering (engine).** A small badge with a heart and the unread count, always visible while
  unread > 0, placed beside the theme's clock (the element marked `data-chrome-anchor="clock"`) or in
  the top-right corner when the theme has no clock. Tapping it opens the overview at «Varsel». The list
  itself lives in the overview. The existing live toast still announces each new like/comment.
- **Themes may override.** The unread state is part of the Theme API (`engine.notifications`,
  `ThemeInstance.notifications?()`); a theme that returns `true` renders its own indicator and the engine
  hides the default badge. Placement/look of the default badge follows `--chrome-badge-*` variables.
