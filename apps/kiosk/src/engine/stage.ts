import type { Chapter, FramePhoto, KioskConfig } from "@frame/shared";
import { formatTakenDate, t, yearsAgoLabel } from "@frame/shared/i18n";
import type {
  ActivitySummary,
  EngineServices,
  NotificationState,
  SceneHandle,
  ThemeInstance,
  ThemeModule,
  ThemeSettings,
  Viewport,
} from "@frame/theme-api";
import type { ThemeHost } from "./director.js";
import type { EffectHost } from "./effects.js";
import type { GLHost } from "./gl.js";
import type { ImageCache } from "./images.js";
import type { Motion } from "./motion.js";
import { thumbHashDataUrl } from "./thumbhash.js";
import { LRU, timeout } from "./util.js";
import { MATCH_MIN_GAP_MS, matchTheme } from "./match.js";

export interface Stage {
  root: HTMLElement;
  themes: HTMLElement;
  fx: HTMLCanvasElement;
  chrome: HTMLElement;
  dim: HTMLElement;
  viewport(): Viewport;
  /**
   * The stage's single WebGL context (decision 0006: at most one canvas), shared by the DOM backend's effect
   * overlay and the GL backend. WebGL2 when available, else WebGL1; null without WebGL.
   */
  context(): WebGLRenderingContext | null;
}

/** Builds the engine's DOM layers (bottom → top): themes, effect canvas, chrome, dim. */
export function createStage(host: HTMLElement): Stage {
  host.classList.add("k-root");
  host.innerHTML = `<div class="k-themes"></div><canvas class="k-fx" aria-hidden="true"></canvas><div class="k-chrome"></div><div class="k-dim" aria-hidden="true"></div>`;
  const q = <T extends Element>(s: string) => host.querySelector(s) as T;
  const fx = q<HTMLCanvasElement>(".k-fx");
  let ctx: WebGLRenderingContext | null | undefined;
  return {
    root: host,
    themes: q<HTMLElement>(".k-themes"),
    fx,
    chrome: q<HTMLElement>(".k-chrome"),
    dim: q<HTMLElement>(".k-dim"),
    viewport: () => ({
      width: host.clientWidth || window.innerWidth,
      height: host.clientHeight || window.innerHeight,
      dpr: window.devicePixelRatio || 1,
    }),
    context() {
      if (ctx !== undefined) return ctx;
      const attrs: WebGLContextAttributes = {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false,
        powerPreference: "low-power",
      };
      try {
        ctx = (fx.getContext("webgl2", attrs) as WebGLRenderingContext | null) ?? fx.getContext("webgl", attrs);
      } catch {
        ctx = null;
      }
      return ctx;
    },
  };
}

export interface ServicesDeps {
  images: ImageCache;
  motion: Motion;
  effects: () => EffectHost | null;
  gl: () => GLHost | null;
  random: () => number;
  now: () => Date;
  activity: (photo: FramePhoto) => Promise<ActivitySummary | null>;
  notifications?: () => NotificationState;
  openOverview?: (section?: "varsel") => void;
}

export function createServices(d: ServicesDeps): EngineServices {
  const placeholders = new LRU<string, string | null>(64);
  return {
    image: (photo) => d.images.get(photo),
    animate: (el, kf, o) => d.motion.animate(el, kf, o),
    flip: (el, from, o) => d.motion.flip(el, from, o),
    get effects() {
      return d.motion.level() === "full" ? d.effects() : null;
    },
    get gl() {
      const g = d.gl();
      return g && g.available ? g : null;
    },
    colorOf: (photo) => d.images.color(photo),
    interestOf: (photo) => d.images.interest(photo),
    placeholder: (photo) => {
      if (!photo.thumbhash) return null;
      if (placeholders.has(photo.id)) return placeholders.get(photo.id) ?? null;
      const url = thumbHashDataUrl(photo.thumbhash);
      placeholders.set(photo.id, url);
      return url;
    },
    activity: (photo) => d.activity(photo),
    get notifications() {
      return d.notifications?.() ?? { unread: 0, latest: null };
    },
    openOverview: (section) => d.openOverview?.(section),
    random: d.random,
    now: d.now,
    t: (key, params) => t(key, params),
    formatTakenDate: (iso, opts) => formatTakenDate(iso, opts),
    yearsAgoLabel: (n) => yearsAgoLabel(n),
  };
}

const injectedCss = new Set<string>();
function injectCss(id: string, css: string | undefined) {
  if (!css || injectedCss.has(id)) return;
  injectedCss.add(id);
  const style = document.createElement("style");
  style.dataset.theme = id;
  style.textContent = css;
  document.head.appendChild(style);
}

export interface ThemeRuntimeOptions {
  stage: Stage;
  modules: Record<string, ThemeModule>;
  services: EngineServices;
  settings: ThemeSettings;
  images: ImageCache;
  config: () => KioskConfig;
  /** Override from HA (`theme` command); null = settings. */
  forcedTheme: () => string | null;
  eveningTheme: () => string | null;
  /** GL backend (created lazily unless `create` is false; null without WebGL). */
  gl?: (create?: boolean) => GLHost | null;
  fallbackId?: string;
}

/** Owns theme activation, CSS injection, chrome variables and the theme root (implements ThemeHost). */
export class ThemeRuntime implements ThemeHost {
  currentId: string | null = null;
  instance: ThemeInstance | null = null;
  private root: HTMLElement | null = null;
  constructor(private o: ThemeRuntimeOptions) {}

  /** Manifest of the active theme (or of `id`). */
  manifest(id: string | null = this.currentId) {
    return id ? this.o.modules[id]?.manifest ?? null : null;
  }

  get animationRoot(): Element | null {
    return this.root;
  }

  has(id: string | null | undefined): id is string {
    return !!id && id in this.o.modules;
  }

  select(chapter: Chapter): string {
    const cfg = this.o.config();
    const overrides = [
      chapter.themeOverride,
      chapter.info.album ? cfg.albumThemes[chapter.info.album.id] : null,
      this.o.forcedTheme(),
    ];
    for (const id of overrides) if (this.has(id)) return id;

    const evening = this.o.eveningTheme();
    const matched = cfg.settings.matchContent ? this.matched(chapter, this.has(evening)) : null;
    const defaults = [matched, evening, cfg.settings.themeId, this.o.fallbackId ?? "galleriveggen"];
    for (const id of defaults) if (this.has(id)) return id;
    return Object.keys(this.o.modules)[0]!;
  }

  private lastMatch: { at: number; chapterId: string } | null = null;

  /** Content-matched chapter theme (decision 0005), at most one new match every few minutes. */
  private matched(chapter: Chapter, evening: boolean): string | null {
    const id = matchTheme(chapter, this.o.modules, { dark: evening });
    if (!id) return null;
    const now = this.o.services.now?.().getTime() ?? Date.now();
    const last = this.lastMatch;
    if (last?.chapterId === chapter.id) return id;
    if (last && now - last.at < MATCH_MIN_GAP_MS) return null;
    this.lastMatch = { at: now, chapterId: chapter.id };
    return id;
  }

  async switchTo(id: string, scene: SceneHandle | null, signal: AbortSignal): Promise<ThemeInstance> {
    const prev = this.instance;
    if (prev) {
      if (scene && prev.exit) {
        try {
          await prev.exit(scene, signal);
        } catch (err) {
          console.error(err);
        }
      }
      scene?.destroy();
      try {
        prev.dispose();
      } catch (err) {
        console.error(err);
      }
      this.root?.remove();
    }
    const mod = this.o.modules[id]!;
    injectCss(id, mod.css);
    // GL backend: the shared canvas moves under the theme layer while a gl theme is active
    const gl = mod.manifest.backend === "gl" ? (this.o.gl?.() ?? null) : null;
    if (gl) gl.activate();
    else this.o.gl?.(false)?.deactivate();
    this.o.stage.root.dataset.backend = gl ? "gl" : "dom";
    const root = document.createElement("div");
    root.className = "k-theme";
    root.dataset.theme = id;
    this.o.stage.themes.appendChild(root);
    this.o.stage.root.dataset.tone = mod.manifest.tone;
    // lets a theme skin engine chrome beyond the --chrome-* vars: `.k-chrome[data-chrome-theme="<id>"] …`
    this.o.stage.chrome.dataset.chromeTheme = id;
    this.root = root;
    this.currentId = id;
    this.instance = mod.create({
      root,
      viewport: this.o.stage.viewport(),
      settings: this.o.settings,
      engine: this.o.services,
    });
    this.applyChromeVars();
    return this.instance;
  }

  applyChromeVars(): void {
    const vars = this.instance?.chromeVars() ?? {};
    const chrome = this.o.stage.chrome;
    chrome.removeAttribute("style");
    for (const [k, v] of Object.entries(vars)) chrome.style.setProperty(k, v);
  }

  async preload(photos: FramePhoto[], budgetMs = 10000): Promise<void> {
    await timeout(Promise.all(photos.map((p) => this.o.images.preload(p))), budgetMs, []);
    // GL backend: upload textures while the previous scene holds, never during a transition
    const gl = this.o.stage.root.dataset.backend === "gl" ? this.o.gl?.() : null;
    if (gl?.available) await timeout(gl.prepare(photos), 4000, undefined);
  }
}
