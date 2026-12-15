/**
 * Theme API v1. Contract between the kiosk engine and themes. Documented in docs/themes.md.
 * Changing this file is an API change: bump THEME_API_VERSION when you break compatibility and update
 * docs/themes.md and every built-in theme in the same PR.
 */
import type { Chapter, CollectionKind, FramePhoto, FrameActivity, MotionLevel, Occasion, Tempo } from "@frame/shared";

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
  /** Background luminance; the engine uses it for toasts/fallbacks and HA day/evening pairing. */
  tone: "light" | "dark";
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
  /** CSS custom properties applied to engine chrome (focus panel, toasts). See docs/themes.md. */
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
