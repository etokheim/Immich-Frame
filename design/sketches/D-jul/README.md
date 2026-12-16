# D · Jul: julekveld

**Run it:** open `index.html` directly (file://) or serve `design/sketches/` over HTTP. Self-contained (inline
CSS/JS); fonts from `themes/galleriveggen/fonts`, photos from `../assets/photos`. Dev pill (bottom right):
Kort · Snor · Snor ×2 · Eitt bilete · Snøfall · Fokus. URL: `?scene=kort|snor|snor2|ein`, `?focus=1`, `?dev=0`.

## Design stance
A Christmas evening, not a Christmas card shop: spruce-painted boards, a candle's pool of light, cream prints
on a red wool thread with birch pegs, one straw star, and four advent candles by the clock. The photos are the
decoration.

## Key choices
- Wall: dark spruce green boards; warm radial light low left; soft vignette.
- Prints: cream paper mats, pegged to a thread that runs across the wall with a slight sag.
- Type: Cormorant Garamond italic for «God jul» and titles, Inter for clock, dates and kickers (gold caps).
- Motion: snow only as a short flurry during a transition (no idle GPU work); prints swing onto the thread.
- Focus: dark spruce panel, gold accent, red like.

## Review (vision, 1480×1040 / 860×560 / 600×800) → carried into the implementation
- Single prints looked like they hung from nothing → ribbon from a brass nail with eyelets (`kort`, `ein`).
- Rows sat high / were undersized → rows centred slightly above the middle and justified per row.
- Countdown and subtitle too small for across-room reading → larger line, grouped with the rule.
- Heart counts felt like a social feed → shown only when someone liked the photo; quiet dark badge.
