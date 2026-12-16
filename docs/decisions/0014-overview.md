# 0014 — Overview ("Oversikt")

> Amended by 0020: the sections below are now tabs (Nytt = Nyleg delt + Alle bilete; Varsel became a
> history with new shares), plus Album, Likt and Skjulte. Notifications are marked seen when «Varsel» is
> shown, not when the overview opens.

- **Purpose.** A home screen for browsing, reached from the control bar (⌂ Oversikt) or the
  notification badge. Full screen, touch first, Nynorsk, engine-owned and skinned with chrome variables
  like focus mode.
- **Sections, top to bottom.**
  1. **Nyleg delt** — the latest shares, newest first, as a horizontal strip of larger prints. Photos
     added after the frame's first sync come first (by first-seen time, marked *Ny* while within the
     `new` window); the initial import follows by upload time and is never marked new (first-sync
     tracking, decision 0004).
  2. **Varsel** — likes and comments by others (decision 0013): avatar initials, who did what, the
     comment, relative time and a thumbnail. Unread items are marked; opening the list marks them seen.
  3. **Alle bilete** — a timeline grouped by year and month (newest first, undated last), loaded in pages
     of 60 as the viewer scrolls, with a year-jump row. Month groups use `content-visibility: auto`.
- **Images.** Grids use the small Immich `thumbnail` (≈ 250 px) through the existing photo proxy
  (`/photo/{id}?size=thumb`); focus mode uses the preview. Never originals. `loading="lazy"`,
  `decoding="async"`, no blur, no `backdrop-filter`, no animated shadows (Surface Pro 2, decision 0006).
- **Navigation.** Tapping a photo or a notification opens the existing focus view (like/comment) on top
  of the overview; closing it returns to the overview. «Tilbake til lysbilete» (or Esc) returns to the
  slideshow. The overview pauses the slideshow while open and returns to it by itself after 2 minutes
  without interaction.
- **Server.** Display-token scoped, read-only endpoints under `/api/f/{token}/`: `overview/recent`,
  `timeline`, `notifications`, `notifications/seen` (POST). Same security model as the other kiosk
  endpoints: token auth (404 for unknown tokens), no Immich URLs or keys in responses, only assets from
  the frame's eligible albums, same-origin POSTs, and a per-frame rate limit (240 requests/min).
