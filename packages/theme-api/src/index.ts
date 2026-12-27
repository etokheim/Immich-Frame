/**
 * Theme API v1. Contract between the kiosk engine and themes. Documented in docs/themes.md.
 * Changing this file is an API change: bump THEME_API_VERSION when you break compatibility and update
 * docs/themes.md and every built-in theme in the same PR.
 */
import type { Chapter, CollectionKind, FramePhoto, FrameActivity, FrameNotification, MotionLevel, Occasion, Scheme, Tempo } from "@frame/shared";

export const THEME_API_VERSION = 1 as const;

export interface Affinity {
  /** Collection kinds this theme is good at; score 0..1 (1 = made for it). */
  collection?: CollectionKind;
  occasion?: Occasion;
  /** Matches chapters whose photos are mostly older than this year. */
  takenBefore?: number;
  score: number;
}

export interface ThemeManifest {
  id: string;
  /** Display name in Nynorsk. */
  name: string;
  description: string;
  version: string;
  apiVersion: typeof THEME_API_VERSION;
  backend: "dom" | "gl";
  /** Main themes appear in the theme picker; "chapter" themes are only used via content matching / overrides. */
  role: "main" | "chapter";
  affinities: Affinity[];
  /** Default background luminance (the first scheme); the stage background behind the theme follows the shown scheme. */
  tone: "light" | "dark";
  /**
   * Appearances (decision 0019) the theme can show, e.g. `["light", "dark"]`. Default: `[tone]`. The engine
   * sets `settings.scheme` and `data-scheme` on the stage root to the one in use; a theme with one keeps it.
   * Style the dark variant with `.k-root[data-scheme="dark"] [data-theme="<id>"] …` and return matching
   * chrome vars from `chromeVars()` (re-read when the scheme changes).
   */
  schemes?: Array<"light" | "dark">;
  /**
   * CSS selector (inside the theme root) for the elements evening mode dims: photos and light «paper»
   * (white mats, polaroid borders, light cards), never the wall. Default `img`. The engine applies
   * `filter: brightness(var(--k-photo-dim))` to them; do not match an element and its own descendant.
   * GL tiles are dimmed by the engine.
   */
  paper?: string;
  verified: boolean;
  /** Scene kinds planScenes can produce (harness enumerates them). */
  scenes?: string[];
  /** Named transitions the theme understands as `TransitionContext.hint` (harness forces each one). */
  transitions?: string[];
}

export interface Viewport {
  width: number;
  height: number;
  dpr: number;
}

export interface ThemeSettings {
  tempo: Tempo;
  motion: MotionLevel;
  captions: boolean;
  /** Appearance in use (one of the manifest's `schemes`). Live: changes at any time, not only between scenes. */
  scheme: Scheme;
}

/** A scene = one composition on screen. The theme decides how a chapter is split into scenes. */
export interface ScenePlan {
  /** Theme-defined composition id, e.g. "salong", "diptyk", "hovud", "ein-dag-som-i-dag". */
  kind: string;
  photos: FramePhoto[];
  /** Relative dwell weight (1 = normal). The engine multiplies with tempo. */
  dwell: number;
  /** Arbitrary theme data computed at plan time (layout seed, caption choice, ...). */
  data?: unknown;
}

/** Returned by enter(); lets the engine hit-test and coordinate focus mode / live events. */
export interface SceneHandle {
  plan: ScenePlan;
  /** Elements that display a photo, for tap -> focus mode and live "liked" effects. */
  photoElements(): Array<{ photo: FramePhoto; el: HTMLElement }>;
  /**
   * Optional: when the scene next moves, turns or covers its prints by itself during the hold (a page turn, a
   * pile turned over), and for how long, in ms of scene time (which stands still while paused). While it
   * moves `inMs` is negative (it began that long ago); null when nothing more will move. Live photo clips (decision 0022) end before that, and the
   * engine looks at `photoElements()` again afterwards. A slow pan that carries whole prints along is no move.
   */
  nextMove?(): { inMs: number; lastsMs: number } | null;
  /** Called when the scene is replaced by a scene of another theme or removed. Must clean up. */
  destroy(): void;
}

export interface TransitionContext {
  /** Previous scene from the SAME theme instance, or null (first scene / coming from another theme). */
  from: SceneHandle | null;
  /** True when the chapter changed between from and this scene. */
  chapterStart: boolean;
  chapter: Chapter;
  /** Resolves/aborts when the engine needs to cut the transition short (e.g. user tapped). */
  signal: AbortSignal;
  /** Planned hold after the transition (plan.dwell × tempo), so ambient motion (pans) can be timed. */
  dwellMs: number;
  /**
   * Requested transition name from the harness or dev tools (one of manifest.transitions, or "cut" for
   * no animation). Themes should honour it when they know it and otherwise ignore it.
   */
  hint?: string;
}

/** Cheap per-photo reaction counts (cached by the engine, refreshed on live activity). */
export interface ActivitySummary {
  likes: number;
  comments: number;
  likedByMe: boolean;
}

/**
 * Unread likes/comments by other family members (decision 0013). The engine renders a default badge beside
 * the theme's clock (`data-chrome-anchor="clock"`) unless the theme renders its own (see
 * `ThemeInstance.notifications`).
 */
export interface NotificationState {
  unread: number;
  /** Newest notification (read or unread), or null when there is none yet. */
  latest: FrameNotification | null;
}

export interface AnimateOptions extends KeyframeAnimationOptions {
  /** Under motion="redusert" the engine shortens/softens; under "ingen" it finishes instantly. */
  essential?: boolean;
}

export interface EngineServices {
  /** Resolves with a decoded image (shared LRU cache). */
  image(photo: FramePhoto): Promise<HTMLImageElement>;
  /** WAAPI wrapper that respects the motion setting. Resolves when finished. */
  animate(el: Element, keyframes: Keyframe[], options: AnimateOptions): Promise<void>;
  /** FLIP helper: moves `el` from `from` rect to its current layout rect. */
  flip(el: HTMLElement, from: DOMRect, options: AnimateOptions): Promise<void>;
  /**
   * Optional WebGL effect overlay (DOM backend). Null when WebGL is unavailable or motion != "full".
   * It is a getter: read it when you need it, because the motion setting can change at runtime.
   */
  readonly effects: EffectOverlay | null;
  /**
   * GL render backend (decision 0007): one engine-owned WebGL canvas *under* the theme layer that draws
   * photo tiles as textured quads and composites whole frames in transition shaders. Null when WebGL is
   * unavailable or the context is lost and not yet restored: a `backend: "gl"` theme must then render
   * with plain DOM. It is a getter; read it when you need it. Available to every theme, but only a theme
   * whose manifest says `backend: "gl"` gets the canvas placed under its layer.
   */
  readonly gl: GLStage | null;
  /** Average colour of a photo as sRGB 0..1 (tiny downsample, cached). Null if unavailable. */
  colorOf(photo: FramePhoto): Promise<[number, number, number] | null>;
  /**
   * Visual interest 0..1 of the decoded photo (contrast, colourfulness and detail from the same tiny
   * downsample as colorOf; cached). Use it to give the largest slot to the strongest photo. Null if unavailable.
   */
  interestOf(photo: FramePhoto): Promise<number | null>;
  /**
   * Instant placeholder (data URL decoded from `photo.thumbhash`, cached), or null. On the first scene the
   * engine does not wait long for previews when every photo has one: hang the placeholder and swap in
   * `image(photo)` when it resolves.
   */
  placeholder(photo: FramePhoto): string | null;
  /** Like/comment counts for a photo; null when activity is disabled or unavailable. Cached by the engine. */
  activity(photo: FramePhoto): Promise<ActivitySummary | null>;
  /** Seeded RNG (deterministic in the harness). */
  random(): number;
  /** Time source (the harness controls it). */
  now(): Date;
  /** Current unread state (a getter; changes are pushed through `ThemeInstance.notifications`). */
  readonly notifications: NotificationState;
  /**
   * Open the engine's overview ("Oversikt"), optionally scrolled to the notification list. For a theme that
   * renders its own notification indicator or navigation affordance.
   */
  openOverview(section?: "varsel"): void;
  t(key: import("@frame/shared/i18n").MessageKey, params?: Record<string, string | number>): string;
  formatTakenDate(iso: string, opts?: { withYear?: boolean }): string;
  yearsAgoLabel(years: number): string;
}

export interface EffectOverlay {
  /** Runs a full-screen effect pass; the theme supplies a fragment shader with the engine's uniforms. */
  run(effect: EffectSpec, signal?: AbortSignal): Promise<void>;
  /**
   * Sticky for the session: a run (or the probe) measured fewer than ~24 frames per second. Themes should
   * pick a DOM-only transition from then on instead of their WebGL effect.
   */
  readonly slow?: boolean;
  /** Frames per second measured over the last completed run (null before the first run). */
  readonly lastFps?: number | null;
  /**
   * Time `fragment` once on a small backing store (call it while the wall is idle; it blocks briefly) and
   * extrapolate to the resolution a run would use. Resolves with the estimated frames per second (shader
   * cost only) and marks the overlay `slow` when it is too slow.
   */
  probe?(fragment: string, resolution?: number): Promise<number | null>;
  /** Hide a canvas kept on screen by `hold` (no-op while a run is in progress). */
  release?(): void;
}

export interface EffectSpec {
  /**
   * GLSL ES 1.0 fragment shader body. The engine prepends a header declaring
   * `precision mediump float; varying vec2 v_uv;` and the uniforms `u_t` (0..1, linear over durationMs; ease it in the shader),
   * `u_res` (vec2, backing pixels), `u_seed`, `u_color0..u_color2` (vec3). Write `void main(){...}` only.
   * Output premultiplied alpha.
   */
  fragment: string;
  durationMs: number;
  /** Value for `u_seed` (take it from engine.random() for determinism). Default: random. */
  seed?: number;
  colors?: [number, number, number][];
  /** Called at u_t == midpoint so the theme can swap DOM under the effect. */
  onMidpoint?: () => void;
  /** Called after every drawn frame with u_t, so DOM can follow the effect's real progress. */
  onFrame?: (t: number) => void;
  midpoint?: number;
  /** Backing-store scale relative to the engine default (≤ 1; a soft wash looks the same at 0.5). */
  resolution?: number;
  /**
   * Keep the final frame on screen after a complete run (e.g. paper that stays while a card shows) until
   * the next run starts or release() is called. Aborted runs are always cleared.
   */
  hold?: boolean;
}

// ------------------------------------------------------------------ GL backend (additive in v1)

/** Rectangle in CSS px (stage coordinates) or, for `uv`, in image coordinates 0..1 (top-left origin). */
export interface GLRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One photo quad. Textures come from the engine (uploaded from the decoded-image LRU, ≤ 1440 px). */
export interface GLTile {
  photo: FramePhoto;
  rect: GLRect;
  /** Source rectangle of the image (0..1). Default: `GLStage.cover(photo, rect)`. */
  uv?: GLRect;
  /** A second photo cross-dissolved into the same quad (tile morph). */
  mix?: { photo: FramePhoto; uv?: GLRect; amount: number };
  /** 0..1 (default 1). */
  opacity?: number;
  /** Corner radius in CSS px. */
  radius?: number;
  /** Soft drop shadow strength 0..1 (SDF, drawn under the tile). */
  shadow?: number;
  /** Brightness multiplier (default 1), e.g. to sink a photo under a title. */
  brightness?: number;
  /** Soft darkening towards the tile's own edges 0..1 (a lens falloff; 0.3 is gentle). */
  inner?: number;
}

/** A complete composed frame. */
export interface GLFrame {
  /** Background colour, sRGB 0..1. */
  clear: [number, number, number];
  /** Pre-blurred ambient backdrop (see `GLStage.ambient`), stretched over the stage under the tiles. */
  ambient?: GLAmbient | null;
  /** 0..1 (default 1). */
  ambientOpacity?: number;
  tiles: GLTile[];
  /** Film grain 0..1 (animated by the engine, ~0.04 is subtle). */
  grain?: number;
  /** Edge vignette 0..1 applied to everything. */
  vignette?: number;
  /** Filmic grade 0..1 (gentle S-curve and warm lift) applied to tiles and background. */
  grade?: number;
}

/** A small texture made once per scene from a 2D canvas (e.g. a blurred downsample of the scene's photos). */
export interface GLAmbient {
  dispose(): void;
}

export interface GLTransitionSpec {
  /**
   * GLSL ES 1.0 fragment body defining `vec3 transition(vec2 uv)` (uv 0..1, top-left origin). The engine
   * prepends precision, the uniforms `u_t` (0..1 linear; ease it yourself), `u_res` (backing px), `u_seed`,
   * `u_p0`/`u_p1` (vec4 theme parameters), `sampler2D u_noise` (256² tileable fBm, r/g/b = three octave
   * mixes) and the helpers `vec3 fromColor(vec2 uv)`, `vec3 toColor(vec2 uv)`, `float hash12(vec2 p)`.
   * The result is written opaque.
   */
  fragment: string;
  durationMs: number;
  /** Outgoing frame at `elapsedMs` since the transition started (ambient motion may continue). */
  from(elapsedMs: number): GLFrame;
  /** Incoming frame at `elapsedMs`. */
  to(elapsedMs: number): GLFrame;
  seed?: number;
  p0?: [number, number, number, number];
  p1?: [number, number, number, number];
  /** Called after each drawn frame with the real progress, so DOM (captions) can follow slow GPUs. */
  onFrame?(t: number): void;
}

export interface GLPlayOptions {
  /** Target frame rate for ambient motion (default 30; slow drifts do not need 60). */
  fps?: number;
  signal?: AbortSignal;
}

export interface GLStage {
  /** True when the context is WebGL2 (themes can still write GLSL ES 1.0 only). */
  readonly webgl2: boolean;
  /** Draw a static frame once (no rAF afterwards). Replaces any running `play()`. */
  draw(frame: GLFrame): void;
  /**
   * Keep drawing `scene(elapsedMs)` (e.g. Ken Burns) until `stop()`, the next draw/play/transition, or the
   * signal aborts. `elapsedMs` excludes time while the director is paused, the page is hidden or the
   * harness froze time; no rAF runs then. Under motion "ingen" the scene is drawn once at elapsed 0.
   */
  play(scene: (elapsedMs: number) => GLFrame, opts?: GLPlayOptions): void;
  stop(): void;
  /**
   * Full-frame transition: both frames are rendered into offscreen targets each frame and composited by
   * the theme's shader. Under motion "ingen" (or when the shader fails) the engine crossfades for 400 ms
   * instead. Resolves when done or aborted (the incoming frame is then on screen).
   */
  transition(spec: GLTransitionSpec, signal?: AbortSignal): Promise<void>;
  /** Animate frames directly through the tile pass (no offscreen targets), e.g. a tile morph; t is 0..1 linear. */
  animate(frame: (t: number) => GLFrame, durationMs: number, signal?: AbortSignal): Promise<void>;
  /** Upload textures for these photos now (the engine also does this when it preloads a scene). */
  prepare(photos: FramePhoto[]): Promise<void>;
  /** Make an ambient texture from a small canvas/image (keep it ≤ 256 px). */
  ambient(source: TexImageSource): GLAmbient;
  /**
   * Cover-crop UVs for `photo` in a `w`×`h` box, zoomed by `zoom` (≥ 1) around `focus` (0..1; default
   * `photo.focus`, else centre-weighted slightly above the middle for photos with people). Never leaves the image.
   */
  cover(photo: FramePhoto, w: number, h: number, zoom?: number, focus?: { x: number; y: number } | null): GLRect;
  /**
   * Sticky for the session: a transition measured fewer than ~24 frames per second. Pick a cheap transition
   * (`crossfade` or `animate`) from then on.
   */
  readonly slow: boolean;
  /** Frames per second of the last completed transition/animate (null before the first). */
  readonly lastFps: number | null;
  /**
   * Time one composite pass of `fragment` on 1/16 of the pixels (blocks briefly; call it while the scene is
   * idle, the first time the transition would be used) and extrapolate. Resolves with the estimated fps
   * (shader cost only) and sets `slow` when it is below ~24 fps with headroom.
   */
  probe(fragment: string): Promise<number | null>;
}

export interface ThemeContext {
  /** Container the theme owns exclusively. Sized to the stage; position: absolute; inset: 0. */
  root: HTMLElement;
  /** Viewport at creation time; later changes arrive through resize(). */
  viewport: Viewport;
  /** Live object: the engine updates it in place when settings change. Read it at render time. */
  settings: ThemeSettings;
  engine: EngineServices;
}

export interface ThemeInstance {
  /** Split a chapter into scenes. Pure; may use ctx.engine.random(). */
  planScenes(chapter: Chapter): ScenePlan[];
  /** Preload hook: return the photos needed so the engine can decode them before enter(). Default: plan.photos. */
  preload?(plan: ScenePlan): FramePhoto[];
  /** Render the scene and animate it in, animating `from` out. Resolve when the transition is done. */
  enter(plan: ScenePlan, ctx: TransitionContext): Promise<SceneHandle>;
  /** Animate the current scene out completely (before switching to another theme). */
  exit?(scene: SceneHandle, signal: AbortSignal): Promise<void>;
  /** Viewport changed; re-layout the current scene without a transition. */
  resize(viewport: Viewport, scene: SceneHandle | null): void;
  /** A like/comment by someone else arrived; theme may decorate the photo if it is on screen. */
  onActivity?(activity: FrameActivity, scene: SceneHandle | null): void;
  /**
   * Unread state changed (also called once after create()). Return true when the theme shows the
   * indicator itself (the engine then hides its default badge); return false or omit to keep the default.
   */
  notifications?(state: NotificationState): boolean;
  /** CSS custom properties applied to engine chrome (focus panel, toasts, controls, overview). See docs/themes.md. */
  chromeVars(): Record<string, string>;
  dispose(): void;
}

export interface ThemeModule {
  manifest: ThemeManifest;
  /** CSS injected once when the theme is first used (scoped by the theme under [data-theme="<id>"]). */
  css?: string;
  create(ctx: ThemeContext): ThemeInstance;
}

export function defineTheme(mod: ThemeModule): ThemeModule {
  return mod;
}
