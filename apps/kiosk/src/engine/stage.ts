import type { Chapter, FramePhoto, KioskConfig, Scheme } from "@frame/shared";
import { themeScheme } from "@frame/shared";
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
import { bestMatch, MatchLimiter } from "./affinity.js";
import { thumbHashDataUrl } from "./thumbhash.js";
import { LRU, timeout } from "./util.js";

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
  openOverview?: (section?: "nytt" | "album" | "likt" | "varsel" | "skjulte") => void;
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
/**
 * The theme's CSS plus the evening dim rule for its photos and light paper (decision 0019): only the
 * manifest's `paper` elements get darker, never the wall.
 */
export function themeCss(id: string, css: string | undefined, paper: string | undefined): string {
  const sel = (paper ?? "img").trim() || "img";
  const dim = `.k-root[data-dimmed] [data-theme="${id}"] :is(${sel}) { filter: brightness(var(--k-photo-dim, 1)); }`;
  return `${css ?? ""}\n${dim}\n`;
}
function injectCss(id: string, css: string | undefined, paper: string | undefined) {
  if (injectedCss.has(id)) return;
  injectedCss.add(id);
  const style = document.createElement("style");
  style.dataset.theme = id;
  style.textContent = themeCss(id, css, paper);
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
  /** The appearance this device asks for (decision 0019); each theme shows it if it has it. */
  scheme?: () => Scheme;
  /** Called when the scheme shown changes (theme mount or appearance change). */
  onScheme?: (s: Scheme) => void;
  /** Another theme was mounted. */
  onTheme?(): void;
  /** GL backend (created lazily unless `create` is false; null without WebGL). */
  gl?: (create?: boolean) => GLHost | null;
  fallbackId?: string;
  /** Clock for the content-match rate limit (default: Date.now). */
  now?: () => number;
}

/** Owns theme activation, CSS injection, chrome variables and the theme root (implements ThemeHost). */
export class ThemeRuntime implements ThemeHost {
  currentId: string | null = null;
  instance: ThemeInstance | null = null;
  /** Appearance the active theme shows (decision 0019). */
  scheme: Scheme = "light";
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

  private matches = new MatchLimiter();

  private wanted(): Scheme {
    return this.o.scheme?.() ?? "light";
  }

  /** The scheme theme `id` shows for the device's wanted appearance. */
  schemeFor(id: string | null): Scheme {
    const m = this.manifest(id);
    return m ? themeScheme(m.schemes, m.tone, this.wanted()) : this.wanted();
  }

  private setScheme(s: Scheme): boolean {
    const changed = s !== this.scheme;
    this.scheme = s;
    this.o.settings.scheme = s;
    this.o.stage.root.dataset.scheme = s;
    // the stage background behind the theme follows the scheme shown (dark stage under a dark variant)
    this.o.stage.root.dataset.tone = s;
    return changed;
  }

  /** Re-resolve the active theme's scheme (appearance source changed). Returns true when it changed. */
  applyScheme(): boolean {
    const s = this.schemeFor(this.currentId);
    if (s === this.scheme && this.o.stage.root.dataset.scheme === s) return false;
    this.setScheme(s);
    this.applyChromeVars();
    return true;
  }

  /**
   * Theme for a chapter: album override → HA theme command → content match → evening theme → main theme.
   * While the device wants a dark appearance (or an evening theme plays) only a match that can be dark
   * takes over (decisions 0005, 0019; see `affinity.ts`).
   */
  select(chapter: Chapter): string {
    const cfg = this.o.config();
    const fixed = [chapter.themeOverride, chapter.info.album ? cfg.albumThemes[chapter.info.album.id] : null, this.o.forcedTheme()];
    for (const c of fixed) if (this.has(c)) return c;
    const evening = this.o.eveningTheme();
    const base = [evening, cfg.settings.themeId, this.o.fallbackId ?? "galleriveggen"].find((c) => this.has(c)) ?? Object.keys(this.o.modules)[0]!;
    if (cfg.settings.matchContent) {
      const manifests = Object.values(this.o.modules).map((m) => m.manifest);
      const match = bestMatch(manifests, chapter, base, { darkOnly: this.has(evening) || this.wanted() === "dark" });
      if (match && this.has(match) && this.matches.allow(match, (this.o.now ?? Date.now)(), this.currentId)) return match;
    }
    this.matches.release();
    return base;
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
    injectCss(id, mod.css, mod.manifest.paper);
    // GL backend: the shared canvas moves under the theme layer while a gl theme is active
    const gl = mod.manifest.backend === "gl" ? (this.o.gl?.() ?? null) : null;
    if (gl) gl.activate();
    else this.o.gl?.(false)?.deactivate();
    this.o.stage.root.dataset.backend = gl ? "gl" : "dom";
    const root = document.createElement("div");
    root.className = "k-theme";
    root.dataset.theme = id;
    this.o.stage.themes.appendChild(root);
    const schemeChanged = this.setScheme(themeScheme(mod.manifest.schemes, mod.manifest.tone, this.wanted()));
    // lets a theme skin engine chrome beyond the --chrome-* vars: `.k-chrome[data-chrome-theme="<id>"] …`
    this.o.stage.chrome.dataset.chromeTheme = id;
    this.root = root;
    this.currentId = id;
    // e.g. the evening dim split depends on the wall's scheme: a dark-only theme mounting under a light wish
    if (schemeChanged) this.o.onScheme?.(this.scheme);
    this.instance = mod.create({
      root,
      viewport: this.o.stage.viewport(),
      settings: this.o.settings,
      engine: this.o.services,
    });
    this.applyChromeVars();
    this.o.onTheme?.();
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
