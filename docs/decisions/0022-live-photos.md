# 0022 — Live photos

**Decision.** A live photo («levande bilete») plays its motion clip **once, muted**, when it appears, then
settles on the still.

- **Setting.** `settings.livePhotos` (on/off) per frame, with a device override (0019). New frames start with
  it on; a frame stored before it existed stays off until its owner turns it on (no migration:
  `upgradeSettings` reads a missing value as off).
- **On the wall.** One clip at a time. In a scene with several live photos the largest plays first, the others
  follow while the scene still holds. A clip that is not ready, or fails, is skipped: the still is always a
  complete picture. The clip never changes the dwell. It pauses with the slideshow.
- **Motion is a separate choice.** «Ingen» turns off animations, for old or fan-quiet devices; the clips play all the
  same, with a short fade. Whoever wants no clips turns «Levande bilete» off, also per device.
  (Changed 2026-12-28; at first «ingen» stopped autoplay.)
- **Focus mode** has a selector below the photo: «Levande» (once, again on a new tap), «Boomerang» (back and forth
  until the photo closes) or «Stillbilete». The choice is remembered on that display (`localStorage`), for opened
  photos only. A browser cannot play a video backwards, so the clip's frames (at most 90, ≤ 800 px) are kept in memory
  while it plays the first time.
- **Sound** is one switch per display, in the control bar and beside the selector. Off at start and never stored; on, it
  goes off by itself after 15 minutes, on reload, when the screen goes off or the page is hidden, and when evening
  begins. It is heard only from a photo someone has opened, in «Levande»: never from the wall, never in boomerang.
  If the browser refuses sound, the clip goes on muted and the switch goes off.
- **Immich owns the conversion.** The server passes on `/assets/{id}/video/playback` only when it is Immich's own
  encoded MP4. If Immich has not converted a clip it offers the original, the endpoint answers 503, and the still
  stays. The display asks again after some hours. We neither convert nor cache clips.
  Originals are never passed on, as for photos (they carry the place). So clips recorded as H.264 in QuickTime, which
  Immich sees no need to convert, stay still too.
- **Kino** draws photos in WebGL; it plays clips in focus mode only, for now.

**Why.** iPhone clips are HEVC in QuickTime, which Firefox on the wall Surfaces is not expected to play, so a
converted clip is needed. Immich already makes one (H.264, 720p by default) with its own queue, settings and storage;
doing it again here cost an ffmpeg in the image, more memory and a second cache. The price is that a clip Immich has
not converted does not move. See [immich-api](../immich-api.md) for when that happens and how to fix it in Immich.
