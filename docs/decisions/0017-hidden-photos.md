# 0017 — Hiding photos from a frame

**Decision.**
- A photo can be hidden from one frame. The flag lives in this app (`hidden_assets`, migration 8); Immich
  and other frames are untouched. Reasons stay private: no comment or reason is stored.
- A hidden photo is excluded at once from the programme, overview, notifications, the display photo
  proxy, counts and the HA state; connected displays get a `photos_hidden` SSE event and drop it from
  the current scene and playback history.
- Hiding: from the admin (`POST /api/frames/{id}/hidden`, including «På skjermen no» thumbnails of what
  a live screen shows) and from the display (`POST /api/f/{token}/photo/{assetId}/hide`, display-token
  scoped, 20 per minute per frame and 120 per minute per IP). The display endpoint is for the kiosk focus
  panel: «Skjul frå ramma» sits in the ⋯ («Fleire val») menu, not alongside Like as a competing action
  or down by the comment composer. It keeps its confirmation step and does nothing in the admin preview.
  The display URL already allows reacting as the frame user (0003), and hiding is reversible.
- Showing again: admin only (`DELETE /api/frames/{id}/hidden/{assetId}`), from a list with thumbnails
  served through an admin-session route (the display proxy refuses hidden photos).
- Hidden flags are dropped when the frame's Immich identity changes (another Immich user or server).

**Why.** Families want to remove an unflattering or private photo from grandma's wall without deleting
it from Immich or asking the uploader.
