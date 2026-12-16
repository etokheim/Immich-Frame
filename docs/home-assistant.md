# Home Assistant

Immich Family Frame works with Home Assistant's built-in Webpage card, REST commands and REST sensors. There is no custom integration yet; MQTT discovery is future work.

## Put the frame on a dashboard

Copy the **display URL** from the frame's admin page. It contains the display token, not the separate control token. Anyone with the display URL can use the display, so don't put it in a public dashboard or a shared blueprint.

For a dedicated dashboard view, add a panel to your dashboard's raw YAML (`views:` is a list; append the view if one already exists):

```yaml
views:
  - title: Family photos
    path: family-photos
    type: panel
    cards:
      - type: iframe
        url: "https://frame.example.org/f/YOUR_DISPLAY_TOKEN"
        aspect_ratio: "16:9"
```

To put the frame alongside other cards, paste this into a card's code editor:

```yaml
type: grid
columns: 1
square: false
cards:
  - type: iframe
    url: "https://frame.example.org/f/YOUR_DISPLAY_TOKEN"
    aspect_ratio: "4:3"
```

Set `HA_ORIGIN=https://ha.example.org` on the **frame server**, or set `FRAME_ANCESTORS="'self' https://ha.example.org"`. An explicit `FRAME_ANCESTORS` takes precedence. Include the exact scheme, host and port the browser uses for HA (no path); include both internal and external origins if needed. Restart the frame server. If a reverse proxy injects `X-Frame-Options: SAMEORIGIN` or a stricter CSP on the frame, remove that conflicting policy for the display route. The standard Webpage card can keep its default sandbox; if embedding manually, allow scripts and same-origin access so the kiosk's API calls work.

An HTTPS HA dashboard cannot embed an HTTP frame (mixed content). Serve both over HTTPS with certificates trusted by the kiosk browser and by HA. The **browser** must reach the display URL; the **HA server** must reach the REST URLs. See [deployment](deployment.md) for proxy and SSE settings.

## Install the REST commands and sensors

The easiest route is to copy the generated YAML from the frame's **Home Assistant** section. It has the right URLs and a unique command/secret prefix for the frame. Alternatively, use the manual example below: replace `FRAME_ID` with the frame's UUID (from `/frames/<uuid>` in the admin UI) and use your server's origin. `FRAME_ID` is not a token. Use one prefix per frame, and use the same prefix in your automations.

In `secrets.yaml` next to `configuration.yaml`, replace `YOUR_CONTROL_TOKEN` with the **control token** shown in the frame's Home Assistant section. Include the `Bearer ` prefix in the secret value because `!secret` substitutes the entire header value. With the generated snippet, use the secret key named in its first comment instead of `family_frame_living_room_authorization`.

```yaml
family_frame_living_room_authorization: "Bearer YOUR_CONTROL_TOKEN"
```

In `configuration.yaml`, merge the entries below into your existing `rest_command:`, `rest:` and `template:` keys; don't declare a top-level key twice. Check the configuration in **Developer tools → YAML**, then restart Home Assistant. Test a command from **Developer tools → Actions**, for example `rest_command.family_frame_living_room_next`.

```yaml
# In secrets.yaml, replace YOUR_CONTROL_TOKEN with the control token shown above:
# family_frame_living_room_authorization: "Bearer YOUR_CONTROL_TOKEN"
# In configuration.yaml, merge into any existing rest_command, rest and template sections.
rest_command:
  family_frame_living_room_pause:
    url: "https://frame.example.org/api/control/FRAME_ID"
    method: post
    headers:
      Authorization: !secret family_frame_living_room_authorization
    content_type: application/json
    payload: '{"cmd":"pause"}'
  family_frame_living_room_resume:
    url: "https://frame.example.org/api/control/FRAME_ID"
    method: post
    headers:
      Authorization: !secret family_frame_living_room_authorization
    content_type: application/json
    payload: '{"cmd":"resume"}'
  family_frame_living_room_next:
    url: "https://frame.example.org/api/control/FRAME_ID"
    method: post
    headers:
      Authorization: !secret family_frame_living_room_authorization
    content_type: application/json
    payload: '{"cmd":"next"}'
  family_frame_living_room_show_new:
    url: "https://frame.example.org/api/control/FRAME_ID"
    method: post
    headers:
      Authorization: !secret family_frame_living_room_authorization
    content_type: application/json
    payload: '{"cmd":"show_new"}'
  family_frame_living_room_evening_on:
    url: "https://frame.example.org/api/control/FRAME_ID"
    method: post
    headers:
      Authorization: !secret family_frame_living_room_authorization
    content_type: application/json
    payload: '{"cmd":"evening","value":true}'
  family_frame_living_room_evening_off:
    url: "https://frame.example.org/api/control/FRAME_ID"
    method: post
    headers:
      Authorization: !secret family_frame_living_room_authorization
    content_type: application/json
    payload: '{"cmd":"evening","value":false}'
  family_frame_living_room_evening_auto:
    url: "https://frame.example.org/api/control/FRAME_ID"
    method: post
    headers:
      Authorization: !secret family_frame_living_room_authorization
    content_type: application/json
    payload: '{"cmd":"evening","value":null}'
  family_frame_living_room_theme:
    url: "https://frame.example.org/api/control/FRAME_ID"
    method: post
    headers:
      Authorization: !secret family_frame_living_room_authorization
    content_type: application/json
    payload: '{"cmd":"theme","value":{{ theme_id | to_json }}}'
  family_frame_living_room_theme_auto:
    url: "https://frame.example.org/api/control/FRAME_ID"
    method: post
    headers:
      Authorization: !secret family_frame_living_room_authorization
    content_type: application/json
    payload: '{"cmd":"theme","value":null}'
  family_frame_living_room_dim:
    url: "https://frame.example.org/api/control/FRAME_ID"
    method: post
    headers:
      Authorization: !secret family_frame_living_room_authorization
    content_type: application/json
    payload: '{"cmd":"dim","value":{{ level | to_json }}}'
  family_frame_living_room_reload:
    url: "https://frame.example.org/api/control/FRAME_ID"
    method: post
    headers:
      Authorization: !secret family_frame_living_room_authorization
    content_type: application/json
    payload: '{"cmd":"reload"}'

rest:
  - resource: "https://frame.example.org/api/control/FRAME_ID/state"
    scan_interval: 60
    headers:
      Authorization: !secret family_frame_living_room_authorization
    sensor:
      - name: "family_frame_living_room_state"
        unique_id: family_frame_living_room_state
        value_template: "{{ 'online' if value_json.online else 'offline' }}"
        json_attributes:
          - last_seen
          - theme
          - evening
          - paused
          - dim
          - chapter_kind
          - chapter_title
          - visible_photos
          - fps
          - viewport
          - photos_total
          - last_sync
          - last_sync_error
          - new_photos_24h

template:
  - binary_sensor:
      - name: "family_frame_living_room_online"
        unique_id: family_frame_living_room_online
        device_class: connectivity
        state: "{{ is_state('sensor.family_frame_living_room_state', 'online') }}"
      - name: "family_frame_living_room_evening"
        unique_id: family_frame_living_room_evening
        availability: "{{ is_state('sensor.family_frame_living_room_state', 'online') }}"
        state: "{{ state_attr('sensor.family_frame_living_room_state', 'evening') == true }}"
```

If HA assigned a different entity ID to the REST sensor (e.g. it added `_2`), update the template references. The evening binary sensor is unavailable when the display is offline; the online sensor is off if either the display or the REST sensor is unavailable.

Call a parameterized action with data:

```yaml
action: rest_command.family_frame_living_room_theme
data:
  theme_id: galleriveggen
```

```yaml
action: rest_command.family_frame_living_room_dim
data:
  level: 0.65
```

Use a theme ID offered by the frame server and a dim level between `0` and `1` (include both endpoints). `1` requests full brightness; dimming affects the rendered photos and light paper (mats, cards), never a dark wall, and not the physical backlight (decision 0019). A `dim` command sets an explicit level for every device of the frame, overriding the evening brightness. `evening_auto` clears the evening override and `theme_auto` clears the forced theme; neither clears the dim level. `reload` does not reset overrides. Rotate a leaked control token in the frame admin UI, replace the value in `secrets.yaml` and reload or restart HA; the generated snippet itself does not change.

## Example automations

Paste the entries into `automations.yaml` (or under `automation:` in `configuration.yaml`). If using the admin-generated snippet, replace `family_frame_living_room` with its prefix. The first example follows `sun.sun`; if a separate automation already switches your HA frontend theme, you can add the same `evening_on`/`evening_off` actions to it instead. A cross-origin iframe cannot detect HA's theme by itself. The presence automation assumes `zone.home` counts tracked people, and ignores startup while that sensor is unavailable.

```yaml
- id: family_frame_follow_sun
  alias: Family frame follows the sun
  triggers:
    - trigger: state
      entity_id: sun.sun
      to:
        - below_horizon
        - above_horizon
    - trigger: homeassistant
      event: start
  actions:
    - choose:
        - conditions: "{{ is_state('sun.sun', 'below_horizon') }}"
          sequence:
            - action: rest_command.family_frame_living_room_evening_on
        - conditions: "{{ is_state('sun.sun', 'above_horizon') }}"
          sequence:
            - action: rest_command.family_frame_living_room_evening_off

- id: family_frame_follow_presence
  alias: Pause family frame when nobody is home
  triggers:
    - trigger: state
      entity_id: zone.home
      to: null
    - trigger: homeassistant
      event: start
  actions:
    - choose:
        - conditions: "{{ states('zone.home') | int(-1) == 0 }}"
          sequence:
            - action: rest_command.family_frame_living_room_pause
        - conditions: "{{ states('zone.home') | int(-1) > 0 }}"
          sequence:
            - action: rest_command.family_frame_living_room_resume

- id: family_frame_show_new_on_notification
  alias: Show new photos on the family frame
  triggers:
    - trigger: persistent_notification
      notification_id: family_frame_new_photos
      update_type:
        - added
        - updated
  actions:
    - action: rest_command.family_frame_living_room_show_new
```

Test the last automation by calling `persistent_notification.create` with `notification_id: family_frame_new_photos` and `message: New photos are ready`. Use that ID in whichever HA automation creates the notification. `show_new` asks the kiosk to move to a new-photos chapter if one is available; it doesn't start an Immich sync.

## Follow Home Assistant's dark mode

Set the frame's **Utsjånad** (light/dark variant of the theme) and/or **Kveldsmodus** (dimmed photos, calmer tempo) to **Følg Home Assistant** in the admin UI, or per device on the frame's own settings page (decision 0019). The frame then shows the theme's dark variant and/or dims while HA is in dark mode. HA has to tell the frame, because a cross-origin iframe cannot read the dashboard's theme. Until it does, the frame follows its evening window. A persisted `evening` override from the control endpoint (`evening_on`/`evening_off`) still wins for evening mode until `evening_auto` clears it; it does not change the appearance.

The contract for a dashboard or card (for example the Heim dashboard strategy) has two parts:

1. **Initial value in the display URL.** Append `scheme=dark` or `scheme=light` to the display URL when rendering the iframe, e.g. `https://frame.example.org/f/YOUR_DISPLAY_TOKEN?scheme=dark`. Other query values are ignored. Derive it from `hass.themes.darkMode`.
2. **Live updates by `postMessage`.** When `hass.themes.darkMode` changes, post this to the iframe's window, targeting the frame's origin:

   ```js
   iframe.contentWindow.postMessage(
     { type: "immich-family-frame:scheme", scheme: hass.themes.darkMode ? "dark" : "light" },
     "https://frame.example.org",
   );
   ```

   The kiosk accepts the message only when `event.origin` is one of the HA origins in the frame server's frame-ancestors policy (`HA_ORIGIN`, or the `https://…` entries of `FRAME_ANCESTORS`). The server passes these to the kiosk as `KioskConfig.haOrigins`. Messages from other origins, with another `type`, or with a `scheme` other than `dark`/`light` are ignored. Changing the URL also works, but it reloads the frame.

A theme with both variants (Galleriveggen, Kjøkkenbordet, Stille) switches at once; a theme with only one keeps it. An evening theme (Kveldstema, optional) takes over at the next chapter boundary; dimming changes at once. The frame reports the evening state and the scheme it resolved in its status (`evening` in the state endpoint below; each device's report is listed under «Einingar» in the admin). **Følg eininga** works the same way without HA, using the display device's own dark-mode setting.

## Pause only an embedded display

An allowlisted Home Assistant parent can pause an individual iframe without changing the frame-wide override. After installing its listener, the kiosk sends `{type: "immich-family-frame:screen-pause-ready"}` to the configured HA origins. The parent should check that the message came from its iframe window and exact frame origin, then send its current pause state and update it only on changes:

```js
iframe.contentWindow.postMessage(
  { type: "immich-family-frame:screen-pause", paused: true },
  "https://frame.example.org",
);
```

Send `paused: false` when no local pause condition remains. Only the actual, allowlisted parent can issue this command. It pauses slideshow timing and animations in place, without navigating or replacing the iframe. It does not write the frame-wide pause flag or clear a separate manual pause, and it does not affect other displays or the admin preview.

## HTTP contract

Use `Authorization: Bearer <controlToken>` on both endpoints; the display URL token and the admin session cookie don't authorize either. `POST /api/control/{frameId}` accepts the JSON payloads shown above with `Content-Type: application/json`. A `204` means the server accepted the command and dispatched it to connected displays; it is not an acknowledgement from a display. Pause/resume, evening, theme and dim update persisted overrides even if no displays are connected. Next, show-new and reload are live-only and aren't queued. Expect `400` for invalid JSON or values, `401` for missing or wrong credentials, `403` for a rejected browser origin, and `429` with `Retry-After` when rate limited (30 command attempts per minute per authenticated frame, 120 combined requests per minute per IP).

`GET /api/control/{frameId}/state` returns this JSON object:

| Field | Meaning |
|---|---|
| `online` | Boolean; true if a real display reported status less than 3 minutes ago. An admin preview does not count. |
| `last_seen` | UTC ISO timestamp of the latest report from any display for this frame, or `null`. |
| `theme`, `evening` | Last reported active theme ID and evening flag. Before any report, theme is `null` and evening uses the override or schedule. |
| `paused`, `dim` | Persisted pause flag and requested brightness (explicit override or day/evening default). The pause button on the frame itself sets the same flag (decision 0012), so `paused` is true whether HA or someone at the frame paused it; a pause started at the frame resumes by itself after the owner's «Pause på ramma» time, an HA pause does not. Pause does not include local interactions like focusing a photo or browsing the overview. |
| `chapter_kind`, `chapter_title` | Last reported chapter, or `null` if unknown/no title. |
| `visible_photos` | Count in the last report (0 before the first report). |
| `fps`, `viewport` | Last reported FPS and `{width, height, dpr}`; `null` until reported/measured. |
| `photos_total` | Distinct eligible photos in the latest synced library, excluding disabled/hidden albums and removed photos. |
| `last_sync`, `last_sync_error` | UTC ISO timestamp of the last finished sync attempt and error text; `null` if not yet attempted or no error, respectively. |
| `new_photos_24h` | Eligible photos first seen in the past 24 hours, excluding the initial import. |

Reported fields are last-known values and may be stale when `online` is false. The endpoint does not return photo IDs, keys or URLs. In the kiosk API, `GET /api/f/{displayToken}/config` carries the persisted `overrides: {evening, theme, dim, paused}` (defaults `null, null, null, false`). On startup, a compatible kiosk applies these before its first scene. Older kiosks that handle live SSE commands but don't read `overrides` do not restore them after a page reload.
