# 0017 — Hiding photos from a frame

**Decision.**
- A photo can be hidden from one frame. The flag lives in this app (`hidden_assets`, migration 8); Immich
  and other frames are untouched. Reasons stay private: no comment or reason is stored.
- A hidden photo is excluded at once from the programme, overview, notifications, the display photo
  proxy, counts and the HA state; connected displays get a `photos_hidden` SSE event and drop it from
  the current scene and playback history.
- Hiding: from the admin API (`POST /api/frames/{id}/hidden`) and from the display
  (`POST /api/f/{token}/photo/{assetId}/hide`, display-token scoped, 20 per minute per frame and
  120 per minute per IP). In the focus panel, «Skjul frå ramma» lives in the ⋯ («Fleire val») menu.
  It requires confirmation and does nothing in the admin preview.
  The display URL already allows reacting as the frame user (0003), and hiding is reversible.
- Showing again: from the admin (`DELETE /api/frames/{id}/hidden/{assetId}`, a folded list at the end of
  the frame page) and, since 0020, from the frame's overview «Skjulte» tab
  (`DELETE /api/f/{token}/hidden/{assetId}`). Both list thumbnails through routes that serve only hidden
  photos (the display proxy refuses them). The admin's «På skjermen no» block was removed (0020).
- Hidden flags are dropped when the frame's Immich identity changes (another Immich user or server).

**Why.** Families want to remove an unflattering or private photo from grandma's wall without deleting
it from Immich or asking the uploader.
