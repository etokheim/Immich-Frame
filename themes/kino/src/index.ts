/// <reference types="vite/client" />
import type { FrameActivity, FramePhoto } from "@frame/shared";
import {
  defineTheme,
  type GLAmbient,
  type GLFrame,
  type GLStage,
  type GLTile,
  type SceneHandle,
  type ScenePlan,
  type ThemeContext,
  type ThemeInstance,
  type TransitionContext,
  type Viewport,
} from "@frame/theme-api";
import css from "./styles.css?inline";
import serifUrl from "../fonts/cormorant-garamond-latin.woff2?url";
import serifItalicUrl from "../fonts/cormorant-garamond-italic-latin.woff2?url";
import sansUrl from "../fonts/inter-latin.woff2?url";
import { badgeSpot, layoutScene, metrics, type Metrics, type Rect, type SceneLayout } from "./layout.js";
import { planChapter, SCENE_KINDS, TITLE_KINDS, type PlanData } from "./plan.js";
import { CROSSFADE, LEAK, LIQUID, ZOOM } from "./shaders.js";

const UNICODE = "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";
const fontFaces = `
@font-face{font-family:"Cormorant Garamond";font-style:normal;font-weight:500 600;font-display:block;src:url(${serifUrl}) format("woff2");unicode-range:${UNICODE}}
@font-face{font-family:"Cormorant Garamond";font-style:italic;font-weight:400 500;font-display:block;src:url(${serifItalicUrl}) format("woff2");unicode-range:${UNICODE}}
@font-face{font-family:"Inter";font-style:normal;font-weight:400 600;font-display:block;src:url(${sansUrl}) format("woff2");unicode-range:${UNICODE}}
`;

export const TRANSITIONS = ["lyslekkasje", "flytande", "zoom", "morf", "krossfade"] as const;
type TrName = (typeof TRANSITIONS)[number] | "cut" | "inn";

/** The dark around the photos: a warm near-black. */
const BG: [number, number, number] = [0.028, 0.025, 0.03];
const AMBIENT = 0.62;
const DUR: Record<TrName, number> = { lyslekkasje: 2600, flytande: 2200, zoom: 1900, morf: 1700, krossfade: 1200, inn: 1500, cut: 0 };

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const sstep = (t: number) => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};
const ease = (t: number) => {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};

interface KnTile {
  photo: FramePhoto;
  rect: Rect;
  el: HTMLElement;
  /** Ken Burns: +1 slowly in toward the subject, -1 slowly out of it. */
  dir: 1 | -1;
  zMax: number;
}

interface FrameOpts {
  /** 0..1 overall presence (fade from/to black). */
  fade?: number;
}

function focusOf(p: FramePhoto) {
  if (p.focus) return { x: clamp(p.focus.x, 0, 1), y: clamp(p.focus.y, 0, 1) };
  return { x: 0.5, y: p.people.length ? 0.42 : 0.5 };
}

/** One composed frame on screen: DOM (hit boxes, text, DOM-fallback images) + its GL description. */
class KnScene implements SceneHandle {
  tiles: KnTile[] = [];
  layout!: SceneLayout;
  amb: GLAmbient | null = null;
  /** Ken Burns clock of this scene (ms); every frame() call records it. */
  kb = 0;
  span = 12000;
  quietTimer: ReturnType<typeof setTimeout> | null = null;
  textEls: HTMLElement[] = [];
  destroyed = false;
  constructor(
    public plan: ScenePlan,
    public el: HTMLElement,
    public motion: () => string,
  ) {}

  photoElements() {
    return this.tiles.map((t) => ({ photo: t.photo, el: t.el }));
  }

  frame(gl: GLStage, ms: number, o: FrameOpts = {}): GLFrame {
    this.kb = ms;
    const fade = o.fade ?? 1;
    const s = clamp(ms / this.span, 0, 1);
    const e = sstep(s) * 0.6 + s * 0.4;
    const reduced = this.motion() === "redusert";
    const tiles: GLTile[] = this.tiles.map((t) => {
      const zMax = reduced ? 1 + (t.zMax - 1) * 0.5 : t.zMax;
      const k = t.dir > 0 ? e : 1 - e;
      const f1 = focusOf(t.photo);
      const f = { x: lerp(lerp(0.5, f1.x, 0.3), f1.x, k), y: lerp(lerp(0.5, f1.y, 0.3), f1.y, k) };
      return {
        photo: t.photo,
        rect: t.rect,
        uv: gl.cover(t.photo, t.rect.w, t.rect.h, lerp(1.02, zMax, k), f),
        radius: this.layout.radius,
        shadow: this.layout.fullBleed ? 0 : 0.6,
        inner: this.layout.fullBleed ? 0.16 : 0.26,
        opacity: fade,
      };
    });
    return { clear: BG, ambient: this.amb, ambientOpacity: AMBIENT * fade, tiles, grain: 0.035, vignette: 0.45, grade: 1 };
  }

  setTextOpacity(v: number) {
    for (const el of this.textEls) el.style.opacity = v >= 0.999 ? "" : v.toFixed(3);
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.quietTimer) clearTimeout(this.quietTimer);
    this.el.remove();
    this.amb?.dispose();
    this.amb = null;
  }
}

/** Line boxes of the words a scene shows (title, captions), in stage px: what the badge must not cover. */
function glyphBoxes(s: KnScene): Rect[] {
  const base = s.el.closest(".k-themes")?.getBoundingClientRect() ?? s.el.getBoundingClientRect();
  const out: Rect[] = [];
  for (const el of s.textEls) {
    if (el.hidden || !el.isConnected) continue;
    const range = document.createRange();
    range.selectNodeContents(el);
    for (const r of range.getClientRects()) if (r.width > 1 && r.height > 1) out.push({ x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height });
  }
  return out;
}

function create(ctx: ThemeContext): ThemeInstance {
  const { root, engine, settings } = ctx;
  let vp: Viewport = ctx.viewport;
  let m: Metrics = metrics(vp.width, vp.height, settings.captions);
  let current: KnScene | null = null;
  let lastTr: TrName | null = null;
  let probed = false;
  let disposed = false;
  let rot = 0;

  root.innerHTML = `<div class="kn-scenes"></div>`;
  const scenesEl = root.querySelector<HTMLElement>(".kn-scenes")!;
  const applyVars = () => {
    root.style.setProperty("--u", `${m.u.toFixed(3)}px`);
    root.style.setProperty("--m", `${m.m}px`);
  };
  applyVars();

  // tap on the dark (not on a photo) brings the captions back
  root.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest(".kn-tile")) return;
    if (current) showCaptions(current);
  });

  function showCaptions(s: KnScene) {
    s.el.classList.remove("kn-quiet");
    if (s.quietTimer) clearTimeout(s.quietTimer);
    if (s.layout.caption) s.quietTimer = setTimeout(() => s.el.classList.add("kn-quiet"), 7000);
  }

  const px = (r: Rect) => `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px`;

  /** Lay out a scene's DOM (tiles, text) for the current metrics. */
  function place(s: KnScene) {
    s.layout = layoutScene(s.plan.kind, s.plan.photos, m);
    s.el.toggleAttribute("data-overlap", s.layout.overlap);
    s.tiles.forEach((t, i) => {
      t.rect = s.layout.tiles[i] ?? t.rect;
      t.el.style.cssText = px(t.rect);
      const f = focusOf(t.photo);
      const img = t.el.querySelector("img");
      if (img) img.style.objectPosition = `${(f.x * 100).toFixed(1)}% ${(f.y * 100).toFixed(1)}%`;
    });
    const data = (s.plan.data ?? {}) as PlanData;
    const title = s.el.querySelector<HTMLElement>(".kn-title");
    if (title && s.layout.text) {
      title.style.cssText = px(s.layout.text);
      const disp = title.querySelector<HTMLElement>(".kn-display")!;
      const len = data.text?.title.length ?? 10;
      const fs = clamp(Math.min(m.u * 8.4, (s.layout.text.w * 2.3) / Math.max(7, len * 0.5)), 32, 96);
      disp.style.fontSize = `${fs.toFixed(1)}px`;
    }
    const cap = s.el.querySelector<HTMLElement>(".kn-cap");
    if (cap) {
      if (s.layout.caption && settings.captions) {
        cap.hidden = false;
        cap.style.cssText = `left:${s.layout.caption.x}px;top:${s.layout.caption.y}px;max-width:${s.layout.caption.w}px`;
        cap.classList.toggle("kn-over", s.layout.captionOver);
      } else cap.hidden = true;
    }
    s.el.querySelector<HTMLElement>(".kn-scrim")?.toggleAttribute("hidden", !(s.layout.captionOver && settings.captions && cap && !cap.hidden));
  }

  async function build(plan: ScenePlan, dwellMs: number): Promise<KnScene> {
    const el = document.createElement("div");
    el.className = `kn-scene kn-k-${plan.kind}`;
    const s = new KnScene(plan, el, () => settings.motion);
    s.span = dwellMs + 4200;
    const data = (plan.data ?? {}) as PlanData;
    let html = "";
    plan.photos.forEach((p, i) => {
      html += `<div class="kn-tile" data-id="${p.id}" data-i="${i}"></div>`;
    });
    html += `<div class="kn-scrim" hidden></div>`;
    if (data.text) html += `<div class="kn-txt kn-title"><div class="kn-kicker"></div><div class="kn-display"></div><div class="kn-sub"></div></div>`;
    if (data.caption) html += `<div class="kn-txt kn-cap" hidden><div class="kn-cap-date"></div><div class="kn-cap-meta"></div></div>`;
    el.innerHTML = html;
    if (data.text) {
      el.querySelector(".kn-kicker")!.textContent = data.text.kicker;
      el.querySelector(".kn-display")!.textContent = data.text.title;
      el.querySelector(".kn-sub")!.textContent = data.text.sub;
    }
    if (data.caption) {
      el.querySelector(".kn-cap-date")!.textContent = data.caption.date;
      el.querySelector(".kn-cap-meta")!.textContent = data.caption.meta;
    }
    const tileEls = [...el.querySelectorAll<HTMLElement>(".kn-tile")];
    const hero = plan.kind === "heilskjerm";
    s.tiles = plan.photos.map((photo, i) => ({
      photo,
      rect: { x: 0, y: 0, w: 1, h: 1 },
      el: tileEls[i]!,
      dir: engine.random() < 0.6 ? 1 : -1,
      zMax: hero ? 1.13 : 1.07 + engine.random() * 0.03,
    }));
    s.textEls = [...el.querySelectorAll<HTMLElement>(".kn-txt, .kn-scrim")];
    place(s);
    // DOM images: the fallback renderer (no WebGL / lost context) and the focus-mode source rect
    await Promise.all(
      s.tiles.map(async (t) => {
        const ph = engine.placeholder(t.photo);
        let img: HTMLImageElement;
        if (ph) {
          img = new Image();
          img.src = ph;
          engine.image(t.photo).then(
            (full) => {
              img.src = full.src;
            },
            () => {},
          );
        } else {
          img = await engine.image(t.photo).catch(() => new Image());
        }
        img.alt = "";
        img.draggable = false;
        const f = focusOf(t.photo);
        img.style.objectPosition = `${(f.x * 100).toFixed(1)}% ${(f.y * 100).toFixed(1)}%`;
        t.el.appendChild(img);
      }),
    );
    return s;
  }

  /** Ambient light: the scene's own photos where they sit, tiny, blurred, darkened (made once per scene). */
  function ambient(s: KnScene, gl: GLStage): GLAmbient | null {
    try {
      const w = 160;
      const h = Math.max(40, Math.round((w * m.H) / m.W));
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const x = c.getContext("2d")!;
      x.fillStyle = "#000";
      x.fillRect(0, 0, w, h);
      const k = w / m.W;
      for (const t of s.tiles) {
        const img = t.el.querySelector("img");
        if (!img || !img.complete || !img.naturalWidth) continue;
        const grow = 0.16;
        const r = t.rect;
        x.drawImage(img, (r.x - r.w * grow) * k, (r.y - r.h * grow) * k, r.w * (1 + 2 * grow) * k, r.h * (1 + 2 * grow) * k);
      }
      const out = document.createElement("canvas");
      out.width = w;
      out.height = h;
      const o = out.getContext("2d")!;
      if (typeof (o as { filter?: unknown }).filter === "string") {
        o.filter = "blur(9px) saturate(1.25)";
        o.drawImage(c, 0, 0);
      } else {
        // no canvas filter: a tiny downsample stretched back up is blur enough
        const tiny = document.createElement("canvas");
        tiny.width = 16;
        tiny.height = Math.max(4, Math.round((16 * h) / w));
        tiny.getContext("2d")!.drawImage(c, 0, 0, tiny.width, tiny.height);
        o.imageSmoothingEnabled = true;
        o.drawImage(tiny, 0, 0, w, h);
      }
      // darken: the photos are the light, the room stays dark
      o.filter = "none";
      o.globalCompositeOperation = "multiply";
      o.fillStyle = "rgb(120,112,110)";
      o.fillRect(0, 0, w, h);
      return gl.ambient(out);
    } catch {
      return null;
    }
  }

  function choose(c: TransitionContext, from: KnScene | null, to: KnScene, gl: GLStage | null): TrName {
    if (c.hint === "cut") return "cut";
    if (!from) return "inn";
    if (!gl) return "krossfade";
    if (c.hint && (TRANSITIONS as readonly string[]).includes(c.hint)) return c.hint as TrName;
    if (settings.motion !== "full") return "krossfade";
    // adaptive guard (Galleriveggen pattern): one quick probe the first time a shader transition would run,
    // and the engine's per-run measurement; below ~24 fps the session keeps to the cheap crossfade
    if (!probed) {
      probed = true;
      void gl.probe(LIQUID);
    }
    if (gl.slow) return "krossfade";
    if (c.chapterStart) return "lyslekkasje";
    const options: TrName[] = ["flytande", "morf", "zoom"];
    const dominant = (s: KnScene) => s.tiles.length <= 2 || s.plan.kind === "heilskjerm";
    let pick = options[rot++ % options.length]!;
    if (pick === "zoom" && !(dominant(from) || dominant(to))) pick = "flytande";
    if (pick === "morf" && Math.abs(from.tiles.length - to.tiles.length) > 2) pick = "flytande";
    if (pick === lastTr) pick = pick === "flytande" ? "morf" : "flytande";
    return pick;
  }

  /** Tile morph between two layouts (no offscreen targets): nearest-centre pairs fly and cross-dissolve. */
  function morph(gl: GLStage, A: KnScene, B: KnScene, fromBase: number) {
    const cx = (r: Rect) => [r.x + r.w / 2, r.y + r.h / 2] as const;
    const used = new Set<number>();
    const pairs = B.tiles.map((b) => {
      let best = -1;
      let bd = Infinity;
      A.tiles.forEach((a, i) => {
        if (used.has(i)) return;
        const [ax, ay] = cx(a.rect);
        const [bx, by] = cx(b.rect);
        const d = (ax - bx) ** 2 + (ay - by) ** 2;
        if (d < bd) (bd = d), (best = i);
      });
      if (best >= 0) used.add(best);
      return best;
    });
    const orphans = A.tiles.filter((_, i) => !used.has(i));
    return (t: number, msB: number): GLFrame => {
      const fa = A.frame(gl, fromBase + msB);
      const fb = B.frame(gl, msB);
      const n = B.tiles.length;
      const tiles: GLTile[] = [];
      orphans.forEach((o) => {
        const ft = fa.tiles[A.tiles.indexOf(o)]!;
        tiles.push({ ...ft, opacity: 1 - sstep(t * 1.8) });
      });
      B.tiles.forEach((b, i) => {
        const ai = pairs[i]!;
        const target = fb.tiles[i]!;
        const delay = n > 1 ? (i / (n - 1)) * 0.18 : 0;
        const tt = clamp((t - delay) / (1 - 0.18), 0, 1);
        if (ai < 0) {
          tiles.push({ ...target, opacity: sstep((t - 0.35) / 0.65) });
          return;
        }
        const a = A.tiles[ai]!;
        const k = ease(tt);
        const lift = Math.sin(Math.PI * tt);
        const sc = 1 - 0.045 * lift;
        let r = { x: lerp(a.rect.x, b.rect.x, k), y: lerp(a.rect.y, b.rect.y, k), w: lerp(a.rect.w, b.rect.w, k), h: lerp(a.rect.h, b.rect.h, k) };
        r = { x: r.x + (r.w * (1 - sc)) / 2, y: r.y + (r.h * (1 - sc)) / 2, w: r.w * sc, h: r.h * sc };
        const fA = focusOf(a.photo);
        const fB = focusOf(b.photo);
        tiles.push({
          photo: a.photo,
          rect: r,
          uv: gl.cover(a.photo, r.w, r.h, 1.04, fA),
          mix: { photo: b.photo, uv: gl.cover(b.photo, r.w, r.h, 1.04, fB), amount: sstep((tt - 0.2) / 0.6) },
          radius: lerp(A.layout.radius, B.layout.radius, k) + lift * 6,
          shadow: 0.45 + 0.45 * lift,
          inner: 0.24,
        });
      });
      const amb = t < 0.5 ? { ambient: A.amb, ambientOpacity: AMBIENT * (1 - 2 * t) } : { ambient: B.amb, ambientOpacity: AMBIENT * (2 * t - 1) };
      A.setTextOpacity(1 - sstep(t / 0.35));
      B.setTextOpacity(sstep((t - 0.6) / 0.4));
      return { ...fb, ...amb, tiles };
    };
  }

  function mainCentre(s: KnScene): [number, number] {
    const big = s.tiles.slice().sort((a, b) => b.rect.w * b.rect.h - a.rect.w * a.rect.h)[0];
    if (!big) return [0.5, 0.5];
    return [(big.rect.x + big.rect.w / 2) / m.W, (big.rect.y + big.rect.h / 2) / m.H];
  }

  /** Keep the scene's Ken Burns running until the next transition (no rAF under motion "ingen"). */
  function hold(gl: GLStage, s: KnScene) {
    const base = s.kb;
    gl.play((ms) => s.frame(gl, base + ms), { fps: 30 });
  }

  async function enterGL(gl: GLStage, to: KnScene, from: KnScene | null, tr: TrName, c: TransitionContext) {
    await gl.prepare(to.plan.photos);
    to.amb = ambient(to, gl);
    const fromBase = from?.kb ?? 0;
    const follow = (t: number) => {
      from?.setTextOpacity(1 - sstep(t / 0.35));
      to.setTextOpacity(sstep((t - 0.58) / 0.42));
    };
    to.setTextOpacity(0);
    try {
      if (tr === "cut") gl.draw(to.frame(gl, 0));
      else if (tr === "inn") {
        await gl.animate(
          (t) => {
            to.setTextOpacity(sstep((t - 0.45) / 0.55));
            return to.frame(gl, t * DUR.inn, { fade: sstep(t) });
          },
          DUR.inn,
          c.signal,
        );
      } else if (tr === "morf" && from) {
        const f = morph(gl, from, to, fromBase);
        await gl.animate((t) => f(t, t * DUR.morf), DUR.morf, c.signal);
      } else if (from) {
        const fragment = tr === "lyslekkasje" ? LEAK : tr === "flytande" ? LIQUID : tr === "zoom" ? ZOOM : CROSSFADE;
        const [ax, ay] = mainCentre(from);
        const [bx, by] = mainCentre(to);
        await gl.transition(
          {
            fragment,
            durationMs: settings.motion === "redusert" ? 1100 : DUR[tr],
            from: (ms) => from.frame(gl, fromBase + ms),
            to: (ms) => to.frame(gl, ms),
            seed: engine.random(),
            p0: [ax, ay, bx, by],
            onFrame: follow,
          },
          c.signal,
        );
      }
    } finally {
      to.setTextOpacity(1);
      from?.destroy();
    }
    if (!disposed && current === to) hold(gl, to);
  }

  async function enterDOM(to: KnScene, from: KnScene | null, tr: TrName, c: TransitionContext) {
    root.classList.add("kn-dom");
    const kb = () => {
      if (settings.motion !== "full") return;
      for (const t of to.tiles) {
        const img = t.el.querySelector("img");
        if (!img) continue;
        const z0 = t.dir > 0 ? 1.0 : 1.06;
        const z1 = t.dir > 0 ? 1.06 : 1.0;
        img.animate([{ transform: `scale(${z0})` }, { transform: `scale(${z1})` }], { duration: to.span, fill: "forwards", easing: "linear" });
      }
    };
    kb();
    try {
      if (tr !== "cut") await engine.animate(to.el, [{ opacity: 0 }, { opacity: 1 }], { duration: tr === "inn" ? 1200 : 1100, easing: "ease-in-out", fill: "backwards", essential: true });
    } finally {
      to.el.style.opacity = "";
      from?.destroy();
    }
    void c;
  }

  return {
    planScenes(chapter) {
      return planChapter(chapter, {
        random: engine.random,
        t: (k, p) => engine.t(k as Parameters<typeof engine.t>[0], p),
        yearsAgoLabel: engine.yearsAgoLabel,
        formatTakenDate: engine.formatTakenDate,
        now: engine.now,
      });
    },

    async enter(plan, c) {
      const from = (c.from as KnScene | null) ?? null;
      const gl = engine.gl;
      root.classList.toggle("kn-gl", !!gl);
      root.classList.toggle("kn-dom", !gl);
      const to = await build(plan, c.dwellMs);
      to.el.classList.toggle("kn-first", c.chapterStart);
      scenesEl.appendChild(to.el);
      current = to;
      const tr = choose(c, from, to, gl);
      lastTr = tr;
      root.dataset.tr = tr;
      if (gl) await enterGL(gl, to, from, tr, c);
      else await enterDOM(to, from, tr, c);
      delete root.dataset.tr;
      showCaptions(to);
      return to;
    },

    async exit(scene, signal) {
      const s = scene as KnScene;
      const gl = engine.gl;
      if (gl && !s.destroyed) {
        const base = s.kb;
        await gl.animate(
          (t) => {
            s.setTextOpacity(1 - sstep(t * 1.6));
            return s.frame(gl, base + t * 1000, { fade: 1 - sstep(t) });
          },
          1100,
          signal,
        );
        gl.stop();
      } else await engine.animate(s.el, [{ opacity: 1 }, { opacity: 0 }], { duration: 900, fill: "forwards", essential: true });
    },

    resize(viewport, scene) {
      vp = viewport;
      m = metrics(vp.width, vp.height, settings.captions);
      applyVars();
      const s = scene as KnScene | null;
      if (!s || s.destroyed) return;
      place(s);
      // also called by the engine when the WebGL context is lost or restored
      const gl = engine.gl;
      root.classList.toggle("kn-gl", !!gl);
      root.classList.toggle("kn-dom", !gl);
      if (gl) {
        s.amb?.dispose();
        s.amb = ambient(s, gl);
        hold(gl, s);
        void gl.prepare(s.plan.photos).then(() => {
          if (!disposed && current === s && engine.gl === gl) hold(gl, s);
        });
      }
    },

    onActivity(a: FrameActivity, scene) {
      const s = scene as KnScene | null;
      const t = s?.tiles.find((x) => x.photo.id === a.assetId);
      if (!t || a.type !== "like") return;
      const h = document.createElement("div");
      h.className = "kn-heart";
      h.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7.5-4.6-9.6-9.2C.9 8.4 3 4.5 6.6 4.5c2.1 0 3.6 1.2 4.4 2.6.8-1.4 2.3-2.6 4.4-2.6 3.6 0 5.7 3.9 4.2 7.3C19.5 16.4 12 21 12 21z"/></svg>`;
      t.el.appendChild(h);
      void engine.animate(h, [{ opacity: 0, transform: "scale(.6)" }, { opacity: 1, transform: "scale(1.1)", offset: 0.3 }, { opacity: 0, transform: "scale(1.25)" }], { duration: 2200, easing: "ease-out" }).then(() => h.remove());
    },

    chromeVars() {
      const badgeVars = (): Record<string, string> => {
        const s = current && !current.destroyed ? current : null;
        const b = s ? badgeSpot(s.layout.tiles, glyphBoxes(s), s.layout.fullBleed, m) : { top: Math.max(2, Math.round((m.m - 25) / 2)), right: Math.round(m.m * 0.6), height: 25, where: "gutter" as const };
        return {
          "--chrome-badge-top": `${b.top}px`,
          "--chrome-badge-right": `${b.right}px`,
          "--chrome-badge-height": `${b.height}px`,
          // the 56 px touch target grows into the dark gutter, not down over the photo below it
          "--chrome-badge-hit-extra": `${Math.max(12, 56 - b.height)}px`,
          "--chrome-badge-hit-top": b.where === "gutter" ? `${-Math.min(b.top, Math.max(6, 56 - b.height))}px` : `${-Math.round(Math.max(12, 56 - b.height) / 2)}px`,
        };
      };
      return {
        "--chrome-bg": "#151316",
        "--chrome-panel-bg": "linear-gradient(180deg, rgba(27,24,28,.97), rgba(17,15,18,.98))",
        "--chrome-toast-bg": "rgba(24,21,25,.95)",
        "--chrome-fg": "#f2ece4",
        "--chrome-muted": "#b9afa5",
        "--chrome-accent": "#e3a86b",
        "--chrome-on-accent": "#151316",
        "--chrome-like": "#ff6f61",
        "--chrome-radius": "12px",
        "--chrome-control-radius": "999px",
        "--chrome-font": "Inter, 'Segoe UI', system-ui, sans-serif",
        "--chrome-font-display": "'Cormorant Garamond', Georgia, serif",
        "--chrome-shadow": "0 1px 0 rgba(255,255,255,.05) inset, 0 30px 70px -20px rgba(0,0,0,.85)",
        "--chrome-scrim": "radial-gradient(120% 100% at 40% 30%, rgba(26,22,24,.94), rgba(6,5,7,.97))",
        "--chrome-line": "rgba(255,240,225,.12)",
        "--chrome-field": "#221f23",
        "--chrome-chip": "#2b272c",
        // no clock: the status cluster takes the scene's top-right corner where it is dark wall, else sits
        // wholly on the top-right photo (re-read after every scene, see badgeSpot)
        ...badgeVars(),
        "--chrome-badge-icon": "16px",
        "--chrome-toast-top": `${Math.max(12, Math.round(m.m * 0.5))}px`,
        "--chrome-toast-left": `${Math.round(m.m * 0.7)}px`,
      };
    },

    dispose() {
      disposed = true;
      engine.gl?.stop();
      current?.destroy();
      current = null;
      root.innerHTML = "";
    },
  };
}

export default defineTheme({
  manifest: {
    id: "kino",
    name: "Kino",
    description: "Mørkt og filmatisk: bileta er lyset i rommet, med rolege Ken Burns-rørsler og filmovergangar. Også kveldstemaet.",
    version: "1.0.0",
    apiVersion: 1,
    backend: "gl",
    role: "main",
    affinities: [
      { collection: "on_this_day", score: 0.7 },
      { collection: "trip", score: 0.6 },
    ],
    tone: "dark",
    schemes: ["dark"],
    // evening dims photos and light paper only (decision 0019)
    paper: ".kn-tile",
    verified: true,
    scenes: [...SCENE_KINDS],
    transitions: [...TRANSITIONS],
  },
  css: fontFaces + css,
  create,
});

export { TITLE_KINDS };
