# 0015 — Admin appearance, folded sections and live preview

**Decision.**
- **Dark mode.** The admin follows the browser's `prefers-color-scheme` by default. A top-bar switch
  (Som eininga / Lyst / Mørkt) stores a manual choice per browser (`localStorage`). Dark mode is «a
  gallery after hours»: warm charcoal walls, dark cards, parchment text, a lifted terracotta accent. Body
  text and controls meet WCAG AA (4.5:1) in both schemes; e2e audits visible text contrast.
- **Folded sections.** On a frame that is fully set up (connected, synced, a screen has reported), the
  sections people rarely revisit — Immich, Album, Home Assistant — start folded to a one-line summary
  («Tilkopla som Bileteramme · immich.example.no», «Alle album unnateke 2»). During setup nothing folds,
  and the fold is decided once per visit, so finishing a step never folds it away mid-flow. A section
  with a problem (key error, no albums shown, last sync failed) opens. Manual open/close lasts for the
  browser session (`sessionStorage`); following a step link opens its section.
- **Live preview.** The display section embeds the real kiosk with `?preview=1` (no status, shown or wake
  lock; the server ignores marked telemetry). It reflects unsaved «Tema og visning» changes via
  same-origin `postMessage` (`immich-family-frame:preview` with `settings` and an optional forced
  day/evening), and offers viewport sizes Surface 3:2 (1440×960), 16:9 (1280×720) and 3:4 portrait
  (768×1024). It never counts as the frame's screen. Likes and comments made in it are real.

**Why.** The admin is used in the evening on phones next to a dark HA dashboard; a configured frame page
should show state at a glance instead of a long setup form; and theme changes are easier to judge on
the real renderer at the real screen shape.
