# 0013 — Album selection and newly discovered albums

**Decision.**
- Each frame has an album mode:
  - `all` (default for new frames): every album the Immich frame user can see — owned and shared with
    it — except albums on the frame's exclusion list. Albums that appear later are included at the next
    sync, so sharing a new album with the frame user needs no admin visit.
  - `selected`: only albums explicitly chosen. Albums that appear later are listed (marked «Nytt») but
    not shown until chosen.
- Both lists are kept per album (`excluded`, `selected`), so switching modes is lossless. Switching to
  `selected` with nothing chosen seeds the selection with what the frame shows at that moment.
- Migration 6: existing frames already behaved like `all` with exclusions (decision 0002 before this
  round), so they keep mode `all` and their exclusions; nothing they show changes. Their explicit
  selection is seeded with the currently shown albums.
- **Newly discovered albums and «new».** The first sync of a frame seeds everything as old (0004).
  Later, a photo first seen through an album the frame has never synced while included (newly shared,
  newly created, newly selected or re-included) counts as *new* only if Immich's upload time
  (`createdAt`) is within the last 7 days; older photos join the library silently. A photo added to an
  album the frame already had is new regardless of its upload time (someone chose to share it now).
  This applies in both modes. `frame_albums.seeded_at` records when an album's photos were first synced
  while included; `discovered_at` drives the «Nytt» badge for 7 days (albums from the first sync count
  as known from the start).
- After an album or mode change the server syncs shortly (debounced), so the frame reflects the change
  without waiting for the 5-minute timer.

**Why.** A dedicated frame user usually gets every family album shared with it; «all» means no
reconfiguration when someone shares a new one. Sharing an old album (e.g. a 2015 cabin trip) must not
flood the «Nye bilete» chapter with hundreds of photos, while a freshly made album should still feel new.
