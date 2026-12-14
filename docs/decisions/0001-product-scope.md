# 0001 — Product scope

**Decision.** Immich Family Frame is a self-hosted, always-on *family* photo frame. It is not a generic
Immich slideshow. These are what set it apart:

1. Several photos composed per scene (the frame shows one photo alone only occasionally), with premium,
   theme-specific motion.
2. Themes as complete looks. The theme can follow the content shown (see 0005).
3. Likes and comments written back to Immich (Activity API) from the screen.
4. Our own content collections: new today, on this day, birthdays, album stories, occasions, trips, old photos (see 0004).

**Targets.**
- Primary: a Home Assistant dashboard iframe card on a Microsoft Surface Pro 2. The display is 1920×1080
  at about 11 in; the card is almost full height and about 1480 device px wide (≈ screen − 410 px of HA
  controls − padding). Its width is user-adjustable, with a supported minimum of 560 CSS px.
- Also: tablets in a browser (full screen).
- Out of scope for now: TVs and native apps.

**Why.** Immich Kiosk and ImmichFrame already cover generic slideshows. The owner wants a frame that
feels alive and social, for grandparents.
