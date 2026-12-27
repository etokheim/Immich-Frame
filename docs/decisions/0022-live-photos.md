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
- **Sound.** None, by construction: the server removes the audio track.
- **The server converts every clip** with ffmpeg to H.264 MP4 (yuv420p, short side ≤ 720 px, no audio, first
  5 s) and keeps the result in a bounded disk cache of its own. Without ffmpeg, or when a clip cannot be
  converted, the endpoint answers 503 and the still stays.
- **Kino** draws photos in WebGL; it plays clips in focus mode only, for now.

**Why convert ourselves.** iPhone clips are HEVC in QuickTime, which Firefox on the wall Surfaces does not
play. Immich (v4.0.1) serves the original from `/assets/{id}/video/playback` unless it has an encoded version,
and in practice it had converted almost none of the hidden motion clips in the library we checked. Depending
on it would make the feature work by luck. A uniform small clip also bounds decoding on the Surface Pro 2.
