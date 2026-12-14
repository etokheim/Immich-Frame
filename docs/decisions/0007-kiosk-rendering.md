# 0007 — Kiosk rendering architecture

**Decision.**
- The kiosk is **vanilla TypeScript** (no React) for control over frames and memory. The admin UI is a
  separate React app.
- The engine owns a **Stage**. Themes describe scenes as **tiles**: photo plus rect, rotation, z,
  material and caption slots. Layout and tile motion (FLIP-style moves between scenes) are
  backend-agnostic.
- Two render backends:
  - **DOM backend** (first): tiles are positioned elements animated with WAAPI on transform and opacity.
    It has an optional WebGL **effect overlay** for shader effects that do not need snapshots of the DOM
    (ink and paper wash, light sweep, grain). Used by Galleriveggen and Kjøkkenbordet.
  - **GL backend** (Kino phase): tiles are textured quads, so transitions can composite whole frames in
    shaders (light leak, liquid glass, zoom-through).
- A theme declares its backend. UI chrome (captions, focus panel, toasts) is always DOM.

**Why.** Sketches A and C are natural in DOM and CSS 3D; B needs full-frame shader composition. DOM content
cannot be snapshotted to a texture cheaply. Shipping one backend at a time keeps the engine honest.
