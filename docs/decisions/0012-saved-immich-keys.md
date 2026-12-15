# 0012 — Saved Immich API keys

**Decision.**
- Immich API keys are stored once per instance in `immich_credentials` and frames reference them by id
  (`frames.credential_id`). The same Immich URL plus the same secret is one credential: a keyed HMAC
  fingerprint (derived from `APP_SECRET`) finds duplicates without storing an unsalted hash. The secret is
  AES-256-GCM encrypted with the credential id as associated data (0003) and never leaves the server.
- Reuse: when creating a frame or replacing a frame's key, the admin UI offers saved keys as
  «Immich-brukar · vert · brukt av N rammer». The server re-validates the key (all permissions) before a
  frame uses it. Admins see all keys; other users see keys they saved and keys used by their own frames.
  Non-admins can only reuse a key for the frame's current Immich URL (the network-destination rule).
- A replaced key stays saved and is listed as unused. A key can only be deleted while no frame uses it
  (`409 key_in_use`). Deleting a frame never deletes a key another frame uses; `DELETE
  /api/frames/{id}?removeKey=1` removes the frame's key only when it was the last user, and the UI
  offers that checkbox only then.
- Migration 5 adds the table; at startup the server moves legacy per-frame `api_key_enc` values into
  credentials (de-duplicating identical keys) because re-encryption needs `APP_SECRET`. A legacy key that
  cannot be decrypted is left in place and keeps working until replaced.

**Why.** One Immich frame user often serves several screens (living room, cabin). Pasting the same
secret again is friction, and keys copied around are more likely to leak.
