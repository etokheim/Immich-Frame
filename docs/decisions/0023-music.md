# 0023 — Music

**Decision.** A display can play quiet instrumental music that follows the theme, from its own button in the control
bar beside the sound switch.

- **Off until someone taps.** Off at start and never stored. On, it goes off by itself after 60 minutes, on reload,
  and when the screen goes off or the page is hidden. Unlike the sound switch (0022) it goes on when evening begins:
  the evening theme has its own music. If the browser refuses, the switch goes off.
- **Follows the theme.** Each theme has its own tracks, played in turn. Another theme fades out and in (1.2 s each).
  Pausing the slideshow does not pause the music.
- **Makes room.** While an opened live photo plays with sound, the music drops to a murmur.
- **Bundled files.** `apps/kiosk/src/music/<theme id>-<n>.mp3`; adding a file is all it takes, and a theme without files
  is silent. Same origin, no streaming service. The offline worker does not store them (tens of MB).
- **Format.** 128 kbit/s MP3, 48 kHz stereo, −20 LUFS, no metadata, silence trimmed, fade in 1.2 s and out 4 s.

**Where the tracks come from.** All are made for this project, without vocals, and none is a recording of an existing work.

| Tracks | Made with |
|---|---|
| `bursdag-1`, `galleriveggen-1`, `jul-1`, `jul-2`, `kino-1`, `kjokkenbordet-1`, `kjokkenbordet-2`, `lysbilete-1`, `stille-1` | Stable Audio 2.5 (fal.ai) |
| `bursdag-2`, `galleriveggen-2`, `kino-2`, `lysbilete-2`, `nyttar-1`, `nyttar-2` | Lyria 4 (Google, through OpenRouter) |
| `stille-2` | Composed as MIDI by the agent, played with FluidSynth and the FluidR3 GM SoundFont (MIT) |

**Why one audio element.** Browsers that allow sound only after a tap may allow it per element. So one element is
reused, and themes fade out and in rather than overlap.
