# 0010 — Evening mode and Home Assistant control

- The owner's HA dashboard switches between light and dark by time of day. The frame follows with
  **evening mode** (kveldsmodus) and, since decision 0019, a separate **appearance** (light/dark theme
  variant) with the same kinds of source. Evening mode dims photos and light paper and calms the tempo; an
  optional evening theme (Kveldstema, e.g. Kino) may take over. Each frame (and each device, 0019) chooses
  how evening mode is decided (`settings.evening.mode`):
  - `schedule` (Tidsplan, default): a daily window, default 20:00–07:00, in the frame's time zone;
  - `system` (Følg eininga): the display device's `prefers-color-scheme: dark`;
  - `home_assistant` (Følg Home Assistant): HA's dark mode, passed in by the dashboard — the display
    URL's `?scheme=dark|light` and later `postMessage` updates from an allowed HA origin (see
    [Home Assistant](../home-assistant.md#follow-home-assistants-dark-mode));
  - `always` / `never`.
  `system` and `home_assistant` fall back to the schedule window while the signal is unknown.
- Precedence: a persisted HA `evening` override (control endpoint) wins over every mode until set back to
  `null`; then the device's mode (its override, else the frame's); then the schedule fallback. HA's
  `evening` and `dim` commands stay frame-wide and do not change the appearance. The admin preview may force day/evening for itself
  only. Theme switches still happen at chapter boundaries.
- HA can also drive the frame explicitly. There is an authenticated control endpoint and, later, MQTT:
  `next`, `show_new`, `evening on/off`, `theme`, `dim`, `reload`. The control API has no pause command;
  pause belongs to an individual display ([0012](0012-slideshow-navigation.md)). Commands reach kiosks over
  Server-Sent Events. The frame reports its status (last seen, viewport, current assets, theme, the
  evening state it actually resolved) for HA and the admin UI.
- A cross-origin iframe cannot read HA's theme, so HA must tell us; the kiosk accepts scheme messages
  only from origins in the server's frame-ancestors policy (`HA_ORIGIN` / `FRAME_ANCESTORS`), sent to it
  as `KioskConfig.haOrigins`.
- Settings stored before modes existed (`evening.enabled`) were migrated (migration 9): `true` →
  `schedule`, `false` → `never`. The settings API still accepts `enabled` from older clients.
