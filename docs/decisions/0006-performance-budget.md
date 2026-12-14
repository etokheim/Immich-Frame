# 0006 — Performance budget

The weakest supported device is a **Surface Pro 2**: Intel HD 4400, Chromium-based browser, 1920×1080,
inside an HA iframe.

- Test viewport sizes (CSS px): 1480×1040 at DPR 1, 990×690 at DPR 1.5, 860×560, 560×560 (minimum
  supported width) and 600×800 (portrait tablet).
- Target: 60 fps idle and ≥ 45 fps during transitions on the device. The headless SwiftShader numbers
  used in CI are indicative only. A real-device check is required before a theme is called done.
- Animate only `transform` and `opacity`. No animated `filter`, `box-shadow`, `backdrop-filter` or blur.
  Shadows are pre-rendered layers.
- At most one WebGL canvas. Backing store DPR ≤ 1.5 and ≤ 1.6 MP. Image textures ≤ 1440 px (Immich
  `preview`). Ambient blurs are precomputed once per scene.
- When nothing moves, no GPU work: stop rAF; pause when `document.hidden`.
- Images are decoded (`img.decode()`) before a transition starts. The next scene is preloaded.
- Memory: an LRU of decoded images and textures. The kiosk must run for weeks without growth (soak test
  in CI).
