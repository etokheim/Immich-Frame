# 0005 — Themes

**Decision.**
- A **theme** is a complete look: materials, typography, scene compositions, motion, transitions,
  captions, and the like/comment panel skin. A user picks a **main theme** and only a handful of
  universal settings:
  - `tempo`: `roleg` | `normal` | `livleg`
  - `motion` (rørsle): `full` | `redusert` | `ingen` (`ingen` means crossfades only)
  - `appearance`: light/dark variant for themes that have both, and its source (0019)
  - `evening`: kveldsmodus — dimmed photos and paper, calmer tempo, an optional evening theme (0010, 0019)
  - `captions`: on/off
  - `matchContent`: «Tilpass tema til bileta»
- No fine-grained style settings and no theme editor. A different style is a different theme.
- **Content-matched themes.** Themes declare which collections they suit (affinities, e.g. `vintage`,
  `birthday`, `occasion:christmas`). When `matchContent` is on, the engine may hand a chapter to the
  best-matching theme. Switches happen only at chapter boundaries, with a chapter transition, and at
  most every few minutes. An admin can override the theme per album.
- Themes are **code modules** written against the typed Theme API (`docs/themes.md`). They may use their
  own JS and shaders and the engine's building blocks.
  - Built-in themes are "verified".
  - Third-party themes (future) are installed like HACS integrations, with an explicit trust warning:
    a theme runs in the kiosk page and could leak photos or the display token.
- Themes are expected to be **authored by AI models**. Investment goes into a clear typed API, a reference
  theme, and a **theme harness** that renders every scene and collection with fixture data at the target
  sizes and screenshots them. An MCP server may later sit on top of the harness.
- Each device may override the theme, appearance, evening source and level, tempo, motion and time zone;
  unset keys inherit the frame's settings (decision 0019).
- Planned themes, in order: **Galleriveggen** (default; sketch A), **Kino** (sketch B, also the evening
  theme), **Kjøkkenbordet** (sketch C), **Lysbildefremvisning** (vintage affinity), **Stille** (calm,
  one photo, minimal motion), and occasion themes (Bursdag, Jul, Nyttår).
