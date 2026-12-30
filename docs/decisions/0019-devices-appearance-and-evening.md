# 0019 — Devices, appearance and evening mode

**Decision.**
- **Devices.** Every browser that shows a frame is a *device*. The display URL (and its token) is shared by
  several devices, so the kiosk generates its own id (`localStorage`, `immich-family-frame:device-id`) and
  sends it with `GET /api/f/{token}/config?device=<id>`. The server keeps a `devices` row per frame and id
  (migration 10): friendly name (default «Eining N», editable), created/updated/last seen, its last status
  report (viewport, user agent, theme, evening, scheme) and its **overrides**. A frame keeps at most 24
  devices (the least recently seen goes). The admin preview is never a device.
- **Overrides inherit.** Device settings are overrides of the frame's shared settings, never frame-wide
  writes: `themeId`, `appearance`, `evening` (mode), `dim`, `tempo`, `motion`, `timeZone`. A missing key
  inherits; `null` in a patch clears it. `effectiveSettings(frame, overrides)` (packages/shared) is the one
  resolution used by the kiosk, the admin labels and the tests. A device that picks its own theme does not
  get the frame's evening theme (Kveldstema). The frame's time zone is the default; a device time zone
  moves that device's schedules (appearance and evening). The programme (on-this-day, birthdays) still uses
  the frame's zone, and theme clocks show the device's system time as before.
- **Precedence** (highest first): album theme / HA `theme` command (frame-wide) → device override → frame
  default. HA's `evening` and `dim` commands stay frame-wide and win over every device's evening source.
- **Settings page.** A gear in the overview header (`OverviewDeps.openSettings`) opens «Innstillingar»
  (`apps/kiosk/src/engine/settings.ts`): touch-first rows of ≥ 50 px pills, «Standard · <inherited value>»
  first in each row, a status line («Utsjånad no: mørk», «Kveldsmodus er av»), and notes when Home
  Assistant overrides the frame or the theme has only one scheme. Every tap applies at once (no reload) and
  is saved with `PUT /api/f/{token}/devices/{id}`; the server echoes a `device` SSE event so a second tab of
  the same device follows. The record is cached in `localStorage`; changes made offline are kept as
  pending and sent with the next status report. The admin lists the same records under «Einingar»
  (`GET /api/frames/{frameId}/devices`; `PATCH` and `DELETE` at `/api/frames/{frameId}/devices/{id}`).
- **Appearance (Utsjånad) is a theme concern.** A theme manifest declares `schemes` (`["light","dark"]` or
  one). Sources, per frame with a device override: Følg eininga (`prefers-color-scheme`), Følg Home
  Assistant (the dashboard's `?scheme=`/postMessage), Tidsplan (dark inside the evening window), Alltid lys,
  Alltid mørk. `system` and `home_assistant` fall back to the window until they hear something. A theme
  with one scheme keeps it. The engine sets `settings.scheme`, `data-scheme` and `data-tone` on the stage
  root and re-reads `chromeVars()`; a two-scheme theme switches live, mid-scene. Galleriveggen (charcoal
  gallery after hours), Kjøkkenbordet (lamp-lit dark table; the focus card stays a paper note) and Stille
  (slate) have both; Kino, Jul, Nyttår and Lysbilete are dark; Bursdag is light. While a device wants dark, a
  content-matched theme only takes over if it can be dark.
- **Evening (Kveldsmodus) only dims and calms.** Same five sources as before (Tidsplan, Følg eininga, Følg
  Home Assistant, Alltid, Aldri). It never changes the theme's scheme and never dims a dark wall: the
  engine applies `filter: brightness()` to the manifest's `paper` elements (photos, white mats, polaroid
  borders, light cards; GL tiles via the shader) down to the evening level (default 80 %), and holds scenes
  25 % longer. On a **light** wall half of the dimming also darkens the whole stage (the old overlay) so a
  bright wall does not glare beside dimmed photos; the photo filter supplies the rest, so photos still end
  at the level. HA's `dim` command sets that level frame-wide (it dims photos and paper, not the screen).
- **Kveldstema stays, optional.** `evening.themeId` is now `string | null`; new frames default to `null`
  (keep the theme, use its dark variant). Migration 10 keeps the stored value of existing frames (Kino by
  default) and derives `appearance.mode` from their evening mode (`always` → `dark`, `never` → `light`,
  others the same), so a deployed frame looks the same at night until its owner chooses otherwise.
  Settings from older admin clients (no `appearance`, or `evening.enabled`) are upgraded on read and write.

**Why.** Light/dark is about the room and the theme's look; dimming is about not lighting up the room at
night. Splitting them lets a dark-themed wall stay dark without crushing it further, lets a light gallery
wall go dark with the house, and lets each display (the Surface on the wall, a phone, a second tablet) run a
lighter setup without changing the shared defaults for the others.
