# 0022 — Live photos

**Decision.** A live photo («levande bilete») plays its motion clip **once, silently**, when it appears, then
settles on the still.

- **Setting.** `settings.livePhotos` (on/off) per frame, with a device override (0019). New frames start with
  it on; a frame stored before it existed stays off until its owner turns it on (no migration:
  `upgradeSettings` reads a missing value as off).
- **On the wall.** One clip at a time. In a scene with several live photos the largest plays first, the others
  follow while the scene still holds. A clip that is not ready, or fails, is skipped: the still is always a
  complete picture. The clip never changes the dwell. It pauses with the slideshow.
- **Motion «ingen»** never autoplays (fan-quiet walls). The live mark in focus mode plays it on a tap.
- **Focus mode** plays the clip once when the photo opens (not under «ingen») and offers a button to replay.
- **Sound.** Never played: the display mutes every clip. Immich's MP4 may contain an audio track.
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
