/// <reference types="vite/client" />
import type { FrameActivity, FramePhoto } from "@frame/shared";
import { defineTheme, type SceneHandle, type ScenePlan, type ThemeContext, type ThemeInstance, type TransitionContext, type Viewport } from "@frame/theme-api";
import { formatDayLong } from "@frame/shared/i18n";
import css from "./styles.css?inline";
import serifUrl from "../fonts/cormorant-garamond-latin.woff2?url";
import serifItalicUrl from "../fonts/cormorant-garamond-italic-latin.woff2?url";
import sansUrl from "../fonts/inter-latin.woff2?url";
import { metrics, projLayout, tableLayout, type Metrics, type ProjLayout, type TableLayout } from "./layout.js";
import { planChapter, SCENE_KINDS, type PlanData } from "./plan.js";

const UNICODE = "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";
const fontFaces = `
@font-face{font-family:"Cormorant Garamond";font-style:normal;font-weight:500 600;font-display:block;src:url(${serifUrl}) format("woff2");unicode-range:${UNICODE}}
@font-face{font-family:"Cormorant Garamond";font-style:italic;font-weight:400 500;font-display:block;src:url(${serifItalicUrl}) format("woff2");unicode-range:${UNICODE}}
@font-face{font-family:"Inter";font-style:normal;font-weight:300 600;font-display:block;src:url(${sansUrl}) format("woff2");unicode-range:${UNICODE}}
`;

export const TRANSITIONS = ["klikk", "karusell", "krossfade"] as const;
type TrName = (typeof TRANSITIONS)[number] | "inn" | "cut";

const HEART = "M12 21s-7.5-4.6-9.6-9.2C.9 8.4 3 4.5 6.6 4.5c2.1 0 3.6 1.2 4.4 2.6.8-1.4 2.3-2.6 4.4-2.6 3.6 0 5.7 3.9 4.2 7.3C19.5 16.4 12 21 12 21z";
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** One scene: a projected slide or the light table. */
class LbScene implements SceneHandle {
  el: HTMLElement;
  /** Photo elements (the projected slide, or the mounts), in plan order. */
  items: Array<{ photo: FramePhoto; el: HTMLElement }> = [];
  beam: HTMLElement | null = null;
  lamp: HTMLElement | null = null;
  table: HTMLElement | null = null;
  texts: HTMLElement[] = [];
  proj: ProjLayout | null = null;
  tab: TableLayout | null = null;
  destroyed = false;
  constructor(public plan: ScenePlan) {
    this.el = document.createElement("div");
    this.el.className = `lb-scene lb-k-${plan.kind}`;
  }
  get kind() {
    return this.plan.kind as "lysbord" | "projeksjon";
  }
  photoElements() {
    return this.items.slice();
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const a of this.el.getAnimations({ subtree: true })) a.cancel();
    this.el.remove();
  }
}

function create(ctx: ThemeContext): ThemeInstance {
  const { root, engine, settings } = ctx;
  let vp: Viewport = ctx.viewport;
  let M: Metrics = metrics(vp.width, vp.height);
  let current: LbScene | null = null;
  let disposed = false;
  let entered = 0;

  root.innerHTML = `
    <div class="lb-room"></div>
    <div class="lb-scenes"></div>
    <div class="lb-clock" data-chrome-anchor="clock"><div class="lb-time"></div><div class="lb-day"></div></div>`;
  const scenesEl = root.querySelector<HTMLElement>(".lb-scenes")!;
  const clock = root.querySelector<HTMLElement>(".lb-clock")!;

  const applyVars = () => {
    const f = M.fs;
    root.style.setProperty("--lb-m", `${M.m}px`);
    for (const [k, v] of Object.entries(f)) root.style.setProperty(`--lb-${k}`, `${v}px`);
  };
  applyVars();

  let clockTimer: ReturnType<typeof setTimeout> | null = null;
  const tick = () => {
    const now = engine.now();
    clock.querySelector(".lb-time")!.textContent = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    clock.querySelector(".lb-day")!.textContent = formatDayLong(now);
    if (!disposed) clockTimer = setTimeout(tick, 60000 - (now.getSeconds() * 1000 + now.getMilliseconds()) + 50);
  };
  tick();

  const px = (r: { x: number; y: number; w: number; h: number }) => `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px`;
  const aspectOf = (p: FramePhoto) => p.width / Math.max(1, p.height);

  /** Head lines for the table title at the current size (serif italic ≈ 0.45 em per character). */
  const headLines = (title: string) => clamp(Math.ceil((title.length * M.fs.title * 0.45) / Math.max(200, M.W - 4 * M.m)), 1, 2);

  function place(s: LbScene) {
    const d = (s.plan.data ?? {}) as PlanData;
    if (s.kind === "projeksjon") {
      const showCap = !!d.caption && settings.captions;
      const L = (s.proj = projLayout(aspectOf(s.plan.photos[0]!), M, showCap));
      s.items[0]!.el.style.cssText = px(L.photo);
      s.lamp!.style.cssText = px(L.photo);
      s.beam!.style.cssText = px(L.beam);
      const cap = s.el.querySelector<HTMLElement>(".lb-cap");
      if (cap) {
        cap.hidden = !L.caption;
        if (L.caption) cap.style.cssText = `left:${L.caption.x}px;top:${L.caption.y}px;width:${L.caption.w}px`;
        const count = cap.querySelector<HTMLElement>(".lb-count");
        if (count) count.hidden = !L.count;
      }
      return;
    }
    const head = d.head ? { lines: headLines(d.head.title) } : null;
    const L = (s.tab = tableLayout(s.plan.photos.map(aspectOf), M, head));
    s.table!.style.cssText = px(L.table);
    const h = s.el.querySelector<HTMLElement>(".lb-head");
    if (h && L.head) h.style.cssText = `left:${L.head.x}px;top:${L.head.y}px;width:${L.head.w}px;--lb-head-lines:${head!.lines}`;
    s.el.style.setProperty("--lb-label", `${L.labelFs}px`);
    s.items.forEach(({ el }, i) => {
      const mt = L.mounts[i]!;
      el.style.cssText = `${px(mt.rect)};--rot:${mt.rot}deg`;
      const win = el.querySelector<HTMLElement>(".lb-win")!;
      win.style.cssText = px(mt.win);
      const lab = el.querySelector<HTMLElement>(".lb-label");
      if (lab) {
        lab.style.cssText = px(mt.label);
        lab.hidden = !settings.captions;
      }
    });
  }

  async function imgFor(p: FramePhoto, quick: boolean): Promise<HTMLImageElement> {
    const ph = quick ? engine.placeholder(p) : null;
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
    return img;
  }

  async function build(plan: ScenePlan, first: boolean): Promise<LbScene> {
    const s = new LbScene(plan);
    const d = (plan.data ?? {}) as PlanData;
    const quick = first && plan.photos.every((p) => !!engine.placeholder(p));
    if (plan.kind === "projeksjon") {
      const p = plan.photos[0]!;
      s.el.innerHTML = `<div class="lb-beam"></div><div class="lb-lamp"></div><div class="lb-proj" data-print></div>`;
      s.beam = s.el.querySelector(".lb-beam");
      s.lamp = s.el.querySelector(".lb-lamp");
      const el = s.el.querySelector<HTMLElement>(".lb-proj")!;
      el.dataset.id = p.id;
      s.items.push({ photo: p, el });
      if (d.caption) {
        const cap = document.createElement("div");
        cap.className = "lb-cap";
        cap.dataset.text = "";
        const add = (cls: string, text: string) => {
          if (!text) return;
          const e = document.createElement("span");
          e.className = cls;
          e.textContent = text;
          cap.appendChild(e);
        };
        add("lb-date", d.caption.date);
        add("lb-meta", d.caption.meta);
        if (d.total >= 3) add("lb-count", `${d.n} av ${d.total}`);
        s.el.appendChild(cap);
        s.texts.push(cap);
      }
      el.appendChild(await imgFor(p, quick));
    } else {
      s.el.innerHTML = `<div class="lb-table"></div>`;
      s.table = s.el.querySelector(".lb-table");
      if (d.head) {
        const h = document.createElement("div");
        h.className = "lb-head";
        h.dataset.text = "";
        for (const [cls, text] of [
          ["lb-kicker", d.head.kicker],
          ["lb-title", d.head.title],
          ["lb-sub", d.head.sub],
        ] as const) {
          if (!text) continue;
          const e = document.createElement("div");
          e.className = cls;
          e.textContent = text;
          h.appendChild(e);
        }
        s.el.appendChild(h);
        s.texts.push(h);
      }
      const imgs = await Promise.all(plan.photos.map((p) => imgFor(p, quick)));
      plan.photos.forEach((p, i) => {
        const m = document.createElement("div");
        m.className = "lb-mount";
        m.dataset.print = "";
        m.dataset.id = p.id;
        m.innerHTML = `<div class="lb-win"></div>${d.labels[i] ? `<div class="lb-label"></div>` : ""}`;
        m.querySelector(".lb-win")!.appendChild(imgs[i]!);
        const lab = m.querySelector(".lb-label");
        if (lab) lab.textContent = d.labels[i]!;
        s.el.appendChild(m);
        s.items.push({ photo: p, el: m });
      });
    }
    place(s);
    return s;
  }

  function choose(c: TransitionContext, from: LbScene | null, to: LbScene): TrName {
    if (c.hint === "cut") return "cut";
    if (!from) return "inn";
    if (settings.motion === "ingen") return "krossfade";
    const both = from.kind === "projeksjon" && to.kind === "projeksjon";
    if (c.hint === "klikk") return both ? "klikk" : "karusell";
    if (c.hint && (TRANSITIONS as readonly string[]).includes(c.hint)) return c.hint as TrName;
    return both ? "klikk" : "karusell";
  }

  async function run(tr: TrName, from: LbScene | null, to: LbScene, signal: AbortSignal) {
    const full = settings.motion === "full";
    const A = (el: Element, kf: Keyframe[], o: KeyframeAnimationOptions & { essential?: boolean }) =>
      engine.animate(el, kf, signal.aborted ? { ...o, duration: 0, delay: 0 } : o);
    const textsIn = (delay: number) => to.texts.map((t) => A(t, [{ opacity: 0 }, { opacity: 1 }], { duration: 600, delay, easing: "ease-out", fill: "backwards", essential: true }));
    if (tr === "cut") return;

    if (tr === "inn" || !from) {
      // the lamp warms up, then the first slide (or the light table) comes up
      if (to.kind === "projeksjon") {
        const warmup = full ? 420 : 0;
        await Promise.all([
          ...(full ? [A(to.lamp!, [{ opacity: 0 }, { opacity: 0.32, offset: 0.45 }, { opacity: 0 }], { duration: 950 })] : []),
          A(to.items[0]!.el, [{ opacity: 0 }, { opacity: 1 }], { duration: 900, delay: warmup, easing: "ease-out", fill: "backwards", essential: true }),
          A(to.beam!, [{ opacity: 0 }, { opacity: 1 }], { duration: 900, delay: warmup, fill: "backwards", essential: true }),
          ...textsIn(warmup + 500),
        ]);
      } else {
        await Promise.all([
          A(to.table!, [{ opacity: 0 }, { opacity: 1 }], { duration: 900, easing: "ease-out", fill: "backwards", essential: true }),
          ...to.items.map(({ el }, i) => A(el, [{ opacity: 0 }, { opacity: 1 }], { duration: 700, delay: 400 + i * 90, fill: "backwards", essential: true })),
          ...textsIn(600),
        ]);
      }
      return;
    }

    // the old words go first, always
    const textsOut = from.texts.map((t) => A(t, [{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: "ease-in", fill: "forwards", essential: true }));

    if (tr === "krossfade" || (tr === "klikk" && !full)) {
      to.el.style.zIndex = "1";
      await Promise.all([
        ...textsOut,
        A(to.el, [{ opacity: 0 }, { opacity: 1 }], { duration: 700, easing: "ease-out", fill: "backwards", essential: true }),
        A(from.el, [{ opacity: 1 }, { opacity: 1, offset: 0.5 }, { opacity: 0 }], { duration: 800, fill: "forwards", essential: true }),
        ...to.texts.map((t) => A(t, [{ opacity: 0 }, { opacity: 0, offset: 0.55 }, { opacity: 1 }], { duration: 700, fill: "backwards", essential: true })),
      ]);
      return;
    }

    if (tr === "klikk" && from.kind === "projeksjon" && to.kind === "projeksjon") {
      // the carousel pulls the slide out (the screen shows the bare lamp for a beat), drops the next one in
      // with a small jolt, and the lamp settles with a short flicker. Opacity and transform only.
      const fp = from.items[0]!.el;
      const tp = to.items[0]!.el;
      to.items[0]!.el.style.opacity = "0";
      to.beam!.style.opacity = "0";
      await Promise.all([
        ...textsOut,
        A(fp, [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(-3%)" }], { duration: 240, easing: "cubic-bezier(.5,0,.9,.6)", fill: "forwards", essential: true }),
        A(from.beam!, [{ opacity: 1 }, { opacity: 0 }], { duration: 400, fill: "forwards", essential: true }),
        A(to.lamp!, [{ opacity: 0 }, { opacity: 0.34, offset: 0.55 }, { opacity: 0.32 }], { duration: 300, delay: 160, fill: "forwards" }),
      ]);
      tp.style.opacity = "";
      to.beam!.style.opacity = "";
      // One shallow dip as the slide seats: the slide drops in from above (as in a carousel projector) and is
      // opaque almost at once, so mid-frames show a slide over the lamp, never a milky half-fade.
      // No repeated or idle flicker; no raster/filter animation.
      const drop: Keyframe[] = [
        { opacity: 0, transform: "translateY(-3%)" },
        { opacity: 1, transform: "translateY(-1.2%)", offset: 0.18 },
        { opacity: 1, transform: "translateY(3px)", offset: 0.55 },
        { opacity: 0.93, transform: "translateY(-1px)", offset: 0.72 },
        { opacity: 1, transform: "none" },
      ];
      await Promise.all([
        A(tp, drop, { duration: 520, easing: "cubic-bezier(.2,.7,.3,1)", fill: "backwards", essential: true }),
        A(to.beam!, [{ opacity: 0 }, { opacity: 1 }], { duration: 500, fill: "backwards", essential: true }),
        A(to.lamp!, [{ opacity: 0.32 }, { opacity: 0 }], { duration: 380, delay: 300, fill: "forwards" }),
        ...textsIn(560),
      ]);
      return;
    }

    // karusell: the tray advances — everything travels one step to the left; the light table stays lit when
    // both scenes use it, so only the mounts move
    const W = M.W;
    const rotOf = (sc: LbScene, i: number) => (sc.kind === "lysbord" ? (sc.tab?.mounts[i]?.rot ?? 0) : 0);
    const dist = full ? Math.round(W * 0.22) : Math.round(W * 0.06);
    const outEls: Element[] = from.kind === "lysbord" ? from.items.map((x) => x.el) : [from.items[0]!.el];
    const keepTable = from.kind === "lysbord" && to.kind === "lysbord";
    if (keepTable) to.table!.style.visibility = "hidden";
    const P: Promise<void>[] = [...textsOut];
    outEls.forEach((el, i) =>
      P.push(
        A(el, [{ opacity: 1, transform: `rotate(${rotOf(from, i)}deg)` }, { opacity: 0, transform: `translateX(${-dist}px) rotate(${rotOf(from, i)}deg)` }], {
          // gone before the next layout is lit (base ≥ 560 ms when the table changes): never two layouts at once
          duration: keepTable ? 620 : 420,
          delay: i * (keepTable ? 70 : 40),
          easing: keepTable ? "cubic-bezier(.55,0,.8,.4)" : "cubic-bezier(.3,0,.7,1)",
          fill: "forwards",
          essential: true,
        }),
      ),
    );
    if (from.kind === "projeksjon") P.push(A(from.beam!, [{ opacity: 1 }, { opacity: 0 }], { duration: 420, fill: "forwards", essential: true }));
    // the old table clears before anything new is lit: no double exposure of two layouts
    if (from.kind === "lysbord" && !keepTable) P.push(A(from.table!, [{ opacity: 1 }, { opacity: 0 }], { duration: 380, delay: 120, fill: "forwards", essential: true }));
    const base = keepTable ? 380 : 560;
    if (to.kind === "lysbord") {
      if (!keepTable) P.push(A(to.table!, [{ opacity: 0 }, { opacity: 1 }], { duration: 600, delay: base - 80, easing: "ease-out", fill: "backwards", essential: true }));
      to.items.forEach(({ el }, i) =>
        P.push(
          A(el, [{ opacity: 0, transform: `translateX(${dist}px) rotate(${rotOf(to, i)}deg)` }, { opacity: 1, transform: `rotate(${rotOf(to, i)}deg)` }], {
            duration: 720,
            delay: base + i * 90,
            easing: "cubic-bezier(.2,.7,.3,1)",
            fill: "backwards",
            essential: true,
          }),
        ),
      );
      P.push(...textsIn(base + 300));
    } else {
      const tp = to.items[0]!.el;
      if (full) P.push(A(to.lamp!, [{ opacity: 0 }, { opacity: 0.3 }, { opacity: 0 }], { duration: 900, delay: base - 100, fill: "backwards" }));
      P.push(A(tp, [{ opacity: 0, transform: `translateX(${Math.round(dist * 0.25)}px)` }, { opacity: 1, transform: "none" }], { duration: 700, delay: base, easing: "cubic-bezier(.2,.7,.3,1)", fill: "backwards", essential: true }));
      P.push(A(to.beam!, [{ opacity: 0 }, { opacity: 1 }], { duration: 700, delay: base, fill: "backwards", essential: true }));
      P.push(...textsIn(base + 500));
    }
    await Promise.all(P);
    if (keepTable) to.table!.style.visibility = "";
  }

  return {
    planScenes(chapter) {
      return planChapter(chapter, {
        t: (k, p) => engine.t(k as Parameters<typeof engine.t>[0], p),
        yearsAgoLabel: engine.yearsAgoLabel,
        formatTakenDate: engine.formatTakenDate,
        now: engine.now,
        wide: vp.width / vp.height >= 1.2,
      });
    },

    async enter(plan, c) {
      const from = (c.from as LbScene | null) ?? null;
      const to = await build(plan, entered++ === 0);
      const tr = choose(c, from, to);
      root.dataset.tr = tr;
      scenesEl.appendChild(to.el);
      current = to;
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
        from?.destroy();
        // the end state, whatever happened: every element of the new scene visible, the lamp off
        for (const a of to.el.getAnimations({ subtree: true })) a.cancel();
        for (const { el } of to.items) el.style.opacity = "";
        if (to.beam) to.beam.style.opacity = "";
        if (to.table) to.table.style.visibility = "";
        to.el.style.zIndex = "";
        delete root.dataset.tr;
      }
      return to;
    },

    async exit(scene, signal) {
      const s = scene as LbScene;
      await engine.animate(s.el, [{ opacity: 1 }, { opacity: 0 }], { duration: signal.aborted ? 0 : 700, fill: "forwards", essential: true });
    },

    resize(viewport, scene) {
      vp = viewport;
      M = metrics(vp.width, vp.height);
      applyVars();
      const s = (scene as LbScene | null) ?? current;
      if (s && !s.destroyed) place(s);
    },

    onActivity(a: FrameActivity, scene) {
      const s = scene as LbScene | null;
      const it = s?.items.find((x) => x.photo.id === a.assetId);
      if (!it || a.type !== "like") return;
      const h = document.createElement("div");
      h.className = "lb-heart";
      h.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${HEART}"/></svg>`;
      (it.el.querySelector(".lb-win") ?? it.el).appendChild(h);
      void engine
        .animate(h, [{ opacity: 0, transform: "scale(.7)" }, { opacity: 0.95, transform: "scale(1.05)", offset: 0.3 }, { opacity: 0, transform: "scale(1.15)" }], { duration: 2000, easing: "ease-out", essential: true })
        .then(() => h.remove());
    },

    chromeVars() {
      return {
        "--chrome-bg": "#1a1511",
        "--chrome-panel-bg": "linear-gradient(180deg, rgba(36,29,22,.98), rgba(24,19,15,.98))",
        "--chrome-panel-max": "460",
        "--chrome-sheet-inset": String(Math.round(Math.max(10, Math.min(18, vp.width * 0.025)))),
        "--chrome-toast-bg": "rgba(34,27,21,.96)",
        "--chrome-fg": "#f1e7d4",
        "--chrome-muted": "#c2b296",
        "--chrome-accent": "#e2ab62",
        "--chrome-on-accent": "#1a1511",
        "--chrome-like": "#f0715f",
        "--chrome-radius": "6px",
        "--chrome-control-radius": "8px",
        "--chrome-font": "Inter, 'Segoe UI', system-ui, sans-serif",
        "--chrome-font-display": "'Cormorant Garamond', Georgia, serif",
        "--chrome-shadow": "0 1px 0 rgba(255,236,200,.06) inset, 0 30px 70px -24px rgba(0,0,0,.85)",
        "--chrome-scrim": "radial-gradient(110% 100% at 45% 40%, rgba(30,24,18,.95), rgba(9,7,5,.98))",
        "--chrome-line": "rgba(255,232,196,.13)",
        "--chrome-field": "#2a221b",
        "--chrome-chip": "#33291f",
        "--chrome-nav-bg": "rgba(30,24,19,.95)",
        "--chrome-nav-fg": "#f1e7d4",
        "--chrome-nav-primary": "#e2ab62",
        "--chrome-nav-primary-fg": "#1a1511",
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
    id: "lysbilete",
    name: "Lysbilete",
    description: "Lysbiletkveld i stova: gamle bilete projiserte eitt om gongen, med lysbord og klikk mellom bileta.",
    version: "1.0.0",
    apiVersion: 1,
    backend: "dom",
    role: "chapter",
    tone: "dark",
    schemes: ["dark"],
    // evening dims photos and light paper only (decision 0019)
    paper: ".lb-proj, .lb-mount",
    verified: true,
    affinities: [
      { collection: "vintage", score: 0.95 },
      { takenBefore: 2000, score: 0.95 },
    ],
    scenes: [...SCENE_KINDS],
    transitions: [...TRANSITIONS],
  },
  css: fontFaces + css,
  create,
});
