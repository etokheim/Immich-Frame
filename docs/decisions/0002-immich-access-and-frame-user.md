# 0002 — Immich access and the frame user

**Decision.**
- Each frame is backed by a **dedicated Immich user** (e.g. "Marit & Ola sin bileteramme"). Family
  members share albums with that user.
- By default the frame shows **every album the frame user can see**, whether shared with it or owned by
  it, minus exclusions; an explicit selection is the alternative (0013). An album can also get a theme
  override (0005).
- The app gets Immich access **only by an API key** pasted by an admin (saved once and reusable across
  frames, 0012). The admin UI deep-links to
  `{immich}/user-settings?isOpen=api-keys` and lists the permissions to grant. We never ask for Immich
  usernames or passwords. Immich is not an OAuth provider for third-party apps.
- Likes and comments are created through the Immich Activity API *as the frame user*, against an album
  that actually contains the asset and has `isActivityEnabled`.
- Minimum key permissions: `user.read`, `album.read`, `asset.read`, `asset.view`, `activity.read`,
  `activity.create`, `activity.delete`, `person.read`. CI verifies this list against a real server
  (see `docs/immich-api.md`).

**Why.** Sharing several albums with one frame user gives richer context (album names, descriptions,
uploaders) than one ever-growing album, and gives a stable identity for comments. API keys keep
passwords out of the app.
