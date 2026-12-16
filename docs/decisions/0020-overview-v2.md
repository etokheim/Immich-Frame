# 0020 — Overview v2: tabs, albums, likes, history and hidden photos

Extends 0014 (the overview) and amends 0017 (hidden photos).

**Decision.**
- **Tabs.** The overview is one full-screen dialog with a tab bar: **Nytt · Album · Likt · Varsel ·
  Skjulte**. The bar sits between the title and the tools on wide screens (≥ 1180 px) and on its own row
  below them otherwise; tabs are ≥ 46–50 px high, text ≥ 17 px, and all five fit at 560 px. Each tab keeps
  its scroll position while the overview is open and refetches when shown again after a minute or after a
  change (a hide, an unhide, a like made in focus mode). Opening the overview starts on «Nytt»; the unread
  badge opens it on «Varsel». Arrow keys move between tabs.
  - **Nytt** — 0014's «Nyleg delt» strip followed by «Alle bilete» (the year/month timeline).
  - **Album** — the frame's included albums with at least one eligible photo, by name: cover (newest taken
    photo, thumbnail proxy), name, photo count, «Nytt» when something was shared into it in the last 7
    days. Tapping an album lists its photos (newest taken first, paged); «‹ Alle album» or a second tap on
    the tab goes back. The director has no way to play a single album, so there is no «play this album»
    action yet.
  - **Likt** — photos liked on the frame's albums, with a heart count. Filter chips: **Alle**, **Mine**
    (likes made from this frame, i.e. by the frame's Immich user) and one chip per person who liked
    something; sort **Nyast** (newest matching like) or **Mest likt** (distinct likers). «Liked» means
    Immich *activity* likes on shared albums (what focus mode creates), not Immich favourites:
    `isFavorite` is per owner and always false for a frame user (docs/immich-api.md).
  - **Varsel** — a history of likes and comments by others (0013's notifications table) merged with
    **new shares**: photos one person shared that the same sync picked up form one row («Marit delte 5 nye
    bilete i Familien») with a small stack of thumbnails. Rows open the photo in focus mode. Showing this
    tab (not the overview as such) marks notifications seen; the tab carries the unread count.
  - **Skjulte** — the frame's hidden photos, **veiled until asked**: rows show the date, album, who hid it
    (on the frame / in the setup) and a thumbhash placeholder; «Sjå bileta» loads the real thumbnails for
    this viewing only, and «Slør bileta igjen» veils them again. «Vis på ramma» shows a photo again.
- **Settings.** The overview header's gear calls `OverviewDeps.openSettings` to open the per-device
  settings page ([decision 0019](0019-devices-appearance-and-evening.md)). The gear is hidden if a host
  does not provide that handler.
- **Server.** New display-token routes, read-only and computed from the local library cache (assets,
  album memberships, notifications, and the like mirror below) — no request goes to Immich:
  `GET overview/albums`, `GET overview/albums/{albumId}?cursor&limit≤120`,
  `GET overview/liked?who=all|mine|{userId}&sort=newest|most&cursor&limit≤60` (the first page carries the
  people for the chips), `GET overview/history?cursor&limit≤50` (looks back over the newest 500
  notifications and 200 share batches). Same security as 0014: token auth (404), no Immich URLs or keys,
  eligible photos only, the 240/min per-frame overview limit, opaque keyset cursors.
- **Likes mirror (migration 11).** `likes(frame_id, album_id, id, asset_id, user_id, user_name,
  created_at)` holds asset likes by everyone, the frame user included. The activity poller already fetches
  each activity-enabled album's full list; it now also replaces that album's rows, so no extra upstream
  calls. The album's first baseline fills it at sync, a like/unlike from the kiosk updates it at once, and
  rows of excluded or activity-disabled albums are dropped at sync (and filtered on read). It is bounded
  by what exists in Immich; nothing else is persisted (the history needs no new table).
- **Hidden photos (amends 0017).** The admin's «Skjulte bilete» is no longer a setup step: it is an
  optional, folded section at the very end of the frame page (summary «N skjulte bilete»), without the
  «På skjermen no» block, which could only show one of several displays. Hiding happens on the frame (focus
  mode, with confirmation). The display may now also list and unhide:
  `GET /api/f/{token}/hidden` (≤ 200, thumbnails via `GET /api/f/{token}/hidden/{assetId}/photo`, served
  only for photos hidden from that frame; 240/min per frame) and `DELETE /api/f/{token}/hidden/{assetId}`
  (same limits as hiding: 20/min per frame, 120/min per IP; same-origin; a no-op from the admin preview).
  Why the display may unhide: the display URL can already hide and react as the frame user (0003), and
  unhiding only restores the frame's normal set; it never touches Immich. Because a hidden photo was often
  hidden for a reason, the list is veiled by default.
- **Offline.** Each paged tab keeps the first page of its last good load: offline, it shows that page
  again under a bar «Utan samband – viser det som sist vart henta» with «Prøv igjen» at the top of the list.
  The kept page belongs to one query (filter and sort, or album): a different query offline shows an
  error with a retry, never another filter's photos. Album and hidden lists keep their
  last data the same way. Thumbnails come from the browser's HTTP cache where available.
- **Theming.** Selected tabs, chips and primary buttons use the accent fill with `--chrome-on-accent`
  text (default white; Kino, Jul and Lysbilete have light accents and set a dark ink).

**Why.** The overview was a single long page with one view of the library. Families asked to browse by
album, to see what others liked (and what is most liked), to look back at what happened on the frame, and
to manage hidden photos where the photos are — on the wall — instead of an admin list whose «on screen
now» was wrong with more than one display.
