# 0010 — Evening mode and Home Assistant control

- The owner's HA dashboard switches between light and dark by time of day. The frame follows with
  **evening mode**: a schedule per frame (default 20:00–07:00) that switches to the evening theme (Kino)
  and can dim.
- HA can also drive the frame explicitly. There is an authenticated control endpoint and, later, MQTT:
  `pause`, `resume`, `next`, `show_new`, `evening on/off`, `theme`, `dim`. Commands reach kiosks over
  Server-Sent Events. The frame reports its status (last seen, viewport, current assets, theme) for HA
  and the admin UI.
- A cross-origin iframe cannot read HA's theme, so HA must tell us; no detection is attempted.
