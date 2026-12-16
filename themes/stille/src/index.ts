/// <reference types="vite/client" />
import type { FrameActivity, FramePhoto } from "@frame/shared";
import { defineTheme, type SceneHandle, type ScenePlan, type ThemeContext, type ThemeInstance, type TransitionContext, type Viewport } from "@frame/theme-api";
import { formatDayLong } from "@frame/shared/i18n";
import css from "./styles.css?inline";
import serifUrl from "../fonts/cormorant-garamond-latin.woff2?url";
import serifItalicUrl from "../fonts/cormorant-garamond-italic-latin.woff2?url";
import sansUrl from "../fonts/inter-latin.woff2?url";
import { layout, metrics, type Metrics, type StLayout, type Words } from "./layout.js";
import { planChapter, SCENE_KINDS, type PlanData } from "./plan.js";

const UNICODE = "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";
const fontFaces = `
@font-face{font-family:"Cormorant Garamond";font-style:normal;font-weight:500 600;font-display:block;src:url(${serifUrl}) format("woff2");unicode-range:${UNICODE}}
@font-face{font-family:"Cormorant Garamond";font-style:italic;font-weight:400 500;font-display:block;src:url(${serifItalicUrl}) format("woff2");unicode-range:${UNICODE}}
@font-face{font-family:"Inter";font-style:normal;font-weight:300 600;font-display:block;src:url(${sansUrl}) format("woff2");unicode-range:${UNICODE}}
`;

export const TRANSITIONS = ["tona", "pust", "krossfade"] as const;
type TrName = (typeof TRANSITIONS)[number] | "inn" | "cut";

const HEART = "M12 21s-7.5-4.6-9.6-9.2C.9 8.4 3 4.5 6.6 4.5c2.1 0 3.6 1.2 4.4 2.6.8-1.4 2.3-2.6 4.4-2.6 3.6 0 5.7 3.9 4.2 7.3C19.5 16.4 12 21 12 21z";
const EASE = "cubic-bezier(.33,0,.25,1)";

/** One photo on the wall plus its words. */
class StScene implements SceneHandle {
  el: HTMLElement;
  photoEl!: HTMLElement;
  textEl: HTMLElement | null = null;
  L!: StLayout;
  destroyed = false;
  constructor(public plan: ScenePlan) {
    this.el = document.createElement("div");
    this.el.className = `st-scene st-k-${plan.kind}`;
  }
  get photo(): FramePhoto {
    return this.plan.photos[0]!;
  }
  photoElements() {
    return [{ photo: this.photo, el: this.photoEl }];
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const a of this.el.getAnimations({ subtree: true })) a.cancel();
    this.el.remove();
  }
}

const rgba = (c: [number, number, number], a: number) => `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${a})`;

function create(ctx: ThemeContext): ThemeInstance {
  const { root, engine, settings } = ctx;
  let vp: Viewport = ctx.viewport;
  let M: Metrics = metrics(vp.width, vp.height);
  let current: StScene | null = null;
  let disposed = false;
  let entered = 0;

  root.innerHTML = `
    <div class="st-wall"></div>
    <div class="st-tint" data-l="0"></div><div class="st-tint" data-l="1"></div>
    <div class="st-scenes"></div>
    <div class="st-clock" data-chrome-anchor="clock"><div class="st-time"></div><div class="st-day"></div></div>`;
  const scenesEl = root.querySelector<HTMLElement>(".st-scenes")!;
  const clock = root.querySelector<HTMLElement>(".st-clock")!;
  const tints = [...root.querySelectorAll<HTMLElement>(".st-tint")];
  let tintIdx = 0;

  const applyVars = () => {
    const f = M.fs;
    root.style.setProperty("--st-m", `${M.m}px`);
    root.style.setProperty("--st-meta", `${f.meta}px`);
    root.style.setProperty("--st-title", `${f.title}px`);
    root.style.setProperty("--st-kicker", `${f.kicker}px`);
    root.style.setProperty("--st-display", `${f.display}px`);
    root.style.setProperty("--st-time", `${f.time}px`);
    root.style.setProperty("--st-day", `${f.day}px`);
  };
  applyVars();

  // clock: one timeout per minute, no rAF
  let clockTimer: ReturnType<typeof setTimeout> | null = null;
  const tick = () => {
    const now = engine.now();
    clock.querySelector(".st-time")!.textContent = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    clock.querySelector(".st-day")!.textContent = formatDayLong(now);
    if (!disposed) clockTimer = setTimeout(tick, 60000 - (now.getSeconds() * 1000 + now.getMilliseconds()) + 50);
  };
  tick();

  const wordsOf = (plan: ScenePlan): Words => {
    const d = (plan.data ?? {}) as PlanData;
    if (d.words) return { kind: "words", titleLen: d.words.title.length, lineLen: d.words.sub.length, hasKicker: !!d.words.kicker, hasTitle: !!d.words.title };
    if (d.caption && settings.captions) return { kind: "caption", titleLen: d.caption.title?.length ?? 0, lineLen: d.caption.line.length, hasTitle: !!d.caption.title };
    return { kind: "none", titleLen: 0, lineLen: 0 };
  };

  const px = (r: { x: number; y: number; w: number; h: number }) => `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px`;

  /** The clock has one fixed place per viewport (bottom-right, or top-right on narrow frames). */
  function placeClock() {
    const c = M.clock;
    clock.dataset.corner = c.corner;
    clock.style.right = `${Math.round(M.W - (c.x + c.w))}px`;
    if (c.corner === "bottom") {
      clock.style.top = "";
      clock.style.bottom = `${Math.round(M.H - (c.y + c.h))}px`;
    } else {
      clock.style.bottom = "";
      clock.style.top = `${c.y}px`;
    }
  }
  placeClock();

  function place(s: StScene) {
    const p = s.photo;
    s.L = layout(p.width / Math.max(1, p.height), M, wordsOf(s.plan));
    s.photoEl.style.cssText = px(s.L.photo);
    s.el.dataset.side = s.L.side ? "1" : "0";
    if (s.textEl) {
      if (s.L.text) {
        s.textEl.hidden = false;
        // anchored at its bottom in the side column (resting on the clock), at its top under the photo
        s.textEl.style.cssText = s.L.side
          ? `left:${s.L.text.x}px;bottom:${M.H - (s.L.text.y + s.L.text.h)}px;width:${s.L.text.w}px`
          : `left:${s.L.text.x}px;top:${s.L.text.y}px;width:${s.L.text.w}px`;
        s.textEl.style.setProperty("--st-lines", String(Math.max(1, s.L.titleLines)));
      } else s.textEl.hidden = true;
    }
  }

  async function build(plan: ScenePlan, first: boolean): Promise<StScene> {
    const s = new StScene(plan);
    const d = (plan.data ?? {}) as PlanData;
    const p = s.photo;
    s.photoEl = document.createElement("div");
    s.photoEl.className = "st-photo";
    s.photoEl.dataset.id = p.id;
    s.photoEl.dataset.print = "";
    s.el.appendChild(s.photoEl);
    if (d.words || d.caption) {
      const t = document.createElement("div");
      t.className = `st-words${d.words ? " st-chapter" : ""}`;
      t.dataset.text = "";
      const add = (cls: string, text: string | null | undefined) => {
        if (!text) return;
        const e = document.createElement("div");
        e.className = cls;
        e.textContent = text;
        t.appendChild(e);
      };
      if (d.words) {
        add("st-kicker", d.words.kicker);
        add("st-display", d.words.title);
        add("st-meta", d.words.sub);
      } else if (d.caption) {
        add("st-title", d.caption.title);
        // «dato · stad»: in a side column each part gets its own line instead of wrapping mid-phrase
        const meta = document.createElement("div");
        meta.className = "st-meta st-parts";
        d.caption.line.split(" · ").forEach((part, i) => {
          if (i) meta.append(Object.assign(document.createElement("span"), { className: "st-sep", textContent: " · " }));
          meta.append(Object.assign(document.createElement("span"), { className: "st-part", textContent: part }));
        });
        if (d.caption.line) t.appendChild(meta);
      }
      s.textEl = t;
      s.el.appendChild(t);
    }
    place(s);
    // first scene with a thumbhash: hang the placeholder at once and swap in the preview when it arrives
    const ph = first ? engine.placeholder(p) : null;
    let img: HTMLImageElement;
    if (ph) {
      img = new Image();
      img.src = ph;
      engine.image(p).then(
        (full) => {
          img.src = full.src;
        },
        () => {},
      );
    } else img = await engine.image(p).catch(() => new Image());
    img.alt = "";
    img.draggable = false;
    s.photoEl.appendChild(img);
    return s;
  }

  /** The wall takes a breath of the photo's colour (two static layers, crossfaded). */
  async function tintFor(p: FramePhoto) {
    const c = await engine.colorOf(p).catch(() => null);
    if (!c || disposed) return;
    const avg = (c[0] + c[1] + c[2]) / 3;
    const sat = c.map((v) => Math.max(0, Math.min(1, avg + (v - avg) * 1.6))) as [number, number, number];
    const next = tints[1 - tintIdx]!;
    const cur = tints[tintIdx]!;
    next.style.background = `radial-gradient(90% 80% at 50% 42%, ${rgba(sat, 0.13)}, ${rgba(sat, 0.05)} 60%, ${rgba(sat, 0.02)})`;
    void engine.animate(next, [{ opacity: 0 }, { opacity: 1 }], { duration: 2400, easing: "ease-in-out", fill: "forwards" });
    void engine.animate(cur, [{ opacity: getComputedStyle(cur).opacity }, { opacity: 0 }], { duration: 2400, easing: "ease-in-out", fill: "forwards" });
    tintIdx = 1 - tintIdx;
  }

  function choose(c: TransitionContext, from: StScene | null): TrName {
    if (c.hint === "cut") return "cut";
    if (!from) return "inn";
    if (settings.motion === "ingen") return "krossfade";
    if (c.hint && (TRANSITIONS as readonly string[]).includes(c.hint)) return c.hint as TrName;
    return c.chapterStart ? "pust" : "tona";
  }

  const iou = (a: StLayout["photo"], b: StLayout["photo"]) => {
    const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
    const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    const i = ix * iy;
    return i / (a.w * a.h + b.w * b.h - i);
  };

  async function run(tr: TrName, from: StScene | null, to: StScene, signal: AbortSignal) {
    const A = (el: Element, kf: Keyframe[], o: KeyframeAnimationOptions & { essential?: boolean }) =>
      engine.animate(el, kf, signal.aborted ? { ...o, duration: 0, delay: 0 } : o);
    const words = to.textEl ? [to.textEl] : [];
    if (tr === "cut" || !from) {
      if (tr === "inn") {
        await Promise.all([
          A(to.photoEl, [{ opacity: 0 }, { opacity: 1 }], { duration: 1400, easing: EASE, fill: "backwards", essential: true }),
          ...words.map((w) => A(w, [{ opacity: 0 }, { opacity: 1 }], { duration: 900, delay: 700, easing: "ease-out", fill: "backwards", essential: true })),
          A(clock, [{ opacity: 0 }, { opacity: 1 }], { duration: 900, delay: 500, fill: "backwards", essential: true }),
        ]);
      }
      from?.destroy();
      return;
    }
    // the old words always leave first: words over words is the one double exposure that reads as a fault
    const out = from.textEl ? A(from.textEl, [{ opacity: 1 }, { opacity: 0 }], { duration: 380, easing: "ease-in", fill: "forwards", essential: true }) : Promise.resolve();
    if (tr === "krossfade") {
      to.el.style.zIndex = "1";
      await Promise.all([
        out,
        A(to.photoEl, [{ opacity: 0 }, { opacity: 1 }], { duration: 700, easing: "ease-out", fill: "backwards", essential: true }),
        A(from.photoEl, [{ opacity: 1 }, { opacity: 1, offset: 0.5 }, { opacity: 0 }], { duration: 800, fill: "forwards", essential: true }),
        ...words.map((w) => A(w, [{ opacity: 0 }, { opacity: 1 }], { duration: 400, delay: 400, fill: "backwards", essential: true })),
      ]);
      to.el.style.zIndex = "";
      return;
    }
    if (tr === "tona" && iou(from.L.photo, to.L.photo) > 0.72) {
      // same shape: a slow dissolve, the old photo holds until the new one is mostly there
      to.el.style.zIndex = "1";
      await Promise.all([
        out,
        A(to.photoEl, [{ opacity: 0 }, { opacity: 1 }], { duration: 1700, easing: "ease-in-out", fill: "backwards", essential: true }),
        A(from.photoEl, [{ opacity: 1 }, { opacity: 1, offset: 0.62 }, { opacity: 0 }], { duration: 1800, easing: "ease-in", fill: "forwards", essential: true }),
        ...words.map((w) => A(w, [{ opacity: 0 }, { opacity: 1 }], { duration: 900, delay: 1200, easing: "ease-out", fill: "backwards", essential: true })),
      ]);
      to.el.style.zIndex = "";
      return;
    }
    // different shapes (tona) or a new chapter (pust, slower): through the wall — the old photo lets go and
    // the new one settles in with a few px of lift
    // the new photo starts while the old one is mostly gone: never a bare wall, barely a double exposure
    const leave = tr === "pust" ? 1000 : 760;
    const arrive = Math.round(leave * 0.62);
    await Promise.all([
      out,
      A(from.photoEl, [{ opacity: 1 }, { opacity: 0 }], { duration: leave, easing: "ease-in", fill: "forwards", essential: true }),
      A(to.photoEl, [{ opacity: 0, transform: `translateY(${tr === "pust" ? 8 : 4}px)` }, { opacity: 1, transform: "none" }], {
        duration: tr === "pust" ? 1600 : 1300,
        delay: arrive,
        easing: EASE,
        fill: "backwards",
        essential: true,
      }),
      ...words.map((w) => A(w, [{ opacity: 0 }, { opacity: 1 }], { duration: 900, delay: arrive + 900, easing: "ease-out", fill: "backwards", essential: true })),
    ]);
  }

  return {
    planScenes(chapter) {
      return planChapter(chapter, {
        t: (k, p) => engine.t(k as Parameters<typeof engine.t>[0], p),
        yearsAgoLabel: engine.yearsAgoLabel,
        formatTakenDate: engine.formatTakenDate,
        now: engine.now,
      });
    },

    async enter(plan, c) {
      const from = (c.from as StScene | null) ?? null;
      const to = await build(plan, entered++ === 0);
      const tr = choose(c, from);
      root.dataset.tr = tr;
      scenesEl.appendChild(to.el);
      current = to;
      void tintFor(to.photo);
      const finish = () => {
        for (const a of root.getAnimations({ subtree: true })) {
          const end = a.effect?.getComputedTiming().endTime;
          if (end !== undefined && end !== Infinity) {
            try {
              a.finish();
            } catch {
              /* ignore */
            }
          }
        }
      };
      c.signal.addEventListener("abort", finish, { once: true });
      try {
        await run(tr, from, to, c.signal);
      } finally {
        c.signal.removeEventListener("abort", finish);
        // whatever happened above, the new scene ends up fully visible and the old one gone
        from?.destroy();
        for (const a of to.el.getAnimations({ subtree: true })) a.cancel();
        for (const a of clock.getAnimations()) a.cancel();
        delete root.dataset.tr;
      }
      return to;
    },

    async exit(scene, signal) {
      const s = scene as StScene;
      await Promise.all([
        engine.animate(s.el, [{ opacity: 1 }, { opacity: 0 }], { duration: signal.aborted ? 0 : 800, fill: "forwards", essential: true }),
        engine.animate(clock, [{ opacity: 1 }, { opacity: 0 }], { duration: signal.aborted ? 0 : 800, fill: "forwards", essential: true }),
      ]);
    },

    resize(viewport, scene) {
      vp = viewport;
      M = metrics(vp.width, vp.height);
      applyVars();
      placeClock();
      const s = (scene as StScene | null) ?? current;
      if (!s || s.destroyed) return;
      place(s);
    },

    onActivity(a: FrameActivity, scene) {
      const s = scene as StScene | null;
      if (!s || a.type !== "like" || s.photo.id !== a.assetId) return;
      const h = document.createElement("div");
      h.className = "st-heart";
      h.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${HEART}"/></svg>`;
      s.photoEl.appendChild(h);
      void engine
        .animate(h, [{ opacity: 0, transform: "scale(.7)" }, { opacity: 0.92, transform: "scale(1)", offset: 0.35 }, { opacity: 0, transform: "scale(1.06)" }], { duration: 2000, easing: "ease-out", essential: true })
        .then(() => h.remove());
    },

    chromeVars(): Record<string, string> {
      if (settings.scheme === "dark") {
        // dark appearance (decision 0019): slate stone, soft warm text
        return {
          "--chrome-bg": "#24231f",
          "--chrome-panel-bg": "#262521",
          "--chrome-panel-max": "480",
          "--chrome-sheet-inset": String(Math.round(Math.max(10, Math.min(18, vp.width * 0.025)))),
          "--chrome-toast-bg": "#262521",
          "--chrome-fg": "#ece8e1",
          "--chrome-muted": "#b5ada2",
          "--chrome-accent": "#7d9286",
          "--chrome-on-accent": "#121a16",
          "--chrome-like": "#d9776c",
          "--chrome-radius": "3px",
          "--chrome-control-radius": "999px",
          "--chrome-font": "Inter, 'Segoe UI', system-ui, sans-serif",
          "--chrome-font-display": "'Cormorant Garamond', Georgia, serif",
          "--chrome-shadow": "0 1px 2px rgba(0,0,0,.35), 0 22px 50px -30px rgba(0,0,0,.7)",
          "--chrome-scrim": "linear-gradient(180deg, #2a2925, #1f1e1b)",
          "--chrome-line": "rgba(236,232,225,.18)",
          "--chrome-field": "#33312c",
          "--chrome-chip": "#33312c",
          "--chrome-nav-bg": "rgba(38,37,33,.96)",
          "--chrome-nav-fg": "#ece8e1",
          "--chrome-nav-primary": "#ece8e1",
          "--chrome-nav-primary-fg": "#24231f",
          "--chrome-toast-top": `${Math.max(12, Math.round(M.m * 0.5))}px`,
          "--chrome-toast-left": `${Math.round(M.m)}px`,
        };
      }
      return {
        "--chrome-bg": "#f7f5f1",
        "--chrome-panel-bg": "#faf9f6",
        "--chrome-panel-max": "480",
        "--chrome-sheet-inset": String(Math.round(Math.max(10, Math.min(18, vp.width * 0.025)))),
        "--chrome-toast-bg": "#faf9f6",
        "--chrome-fg": "#2b2824",
        "--chrome-muted": "#6c665e",
        "--chrome-accent": "#56665d",
        "--chrome-like": "#b4473d",
        "--chrome-radius": "3px",
        "--chrome-control-radius": "999px",
        "--chrome-font": "Inter, 'Segoe UI', system-ui, sans-serif",
        "--chrome-font-display": "'Cormorant Garamond', Georgia, serif",
        "--chrome-shadow": "0 1px 2px rgba(40,34,28,.10), 0 22px 50px -30px rgba(40,34,28,.45)",
        "--chrome-scrim": "linear-gradient(180deg, #f0ede8, #e9e5de)",
        "--chrome-line": "rgba(43,40,36,.15)",
        "--chrome-field": "#ffffff",
        "--chrome-chip": "#f1eee9",
        "--chrome-nav-bg": "rgba(250,249,246,.96)",
        "--chrome-nav-fg": "#2b2824",
        "--chrome-nav-primary": "#2b2824",
        "--chrome-nav-primary-fg": "#faf9f6",
        "--chrome-toast-top": `${Math.max(12, Math.round(M.m * 0.5))}px`,
        "--chrome-toast-left": `${Math.round(M.m)}px`,
      };
    },

    dispose() {
      disposed = true;
      if (clockTimer) clearTimeout(clockTimer);
      current?.destroy();
      current = null;
      root.innerHTML = "";
    },
  };
}

export default defineTheme({
  manifest: {
    id: "stille",
    name: "Stille",
    description: "Eitt bilete om gongen på ein roleg, lys vegg. Lite rørsle og stille skrift – godt for heimar som vil ha redusert rørsle.",
    version: "1.0.0",
    apiVersion: 1,
    backend: "dom",
    role: "main",
    tone: "light",
    schemes: ["light", "dark"],
    // evening dims photos and light paper only (decision 0019)
    paper: ".st-photo",
    verified: true,
    affinities: [],
    scenes: [...SCENE_KINDS],
    transitions: [...TRANSITIONS],
  },
  css: fontFaces + css,
  create,
});
