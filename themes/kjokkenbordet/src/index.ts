import type { FrameActivity } from "@frame/shared";
import { defineTheme, type SceneHandle, type ScenePlan, type ThemeContext, type ThemeInstance, type TransitionContext, type Viewport } from "@frame/theme-api";
import { formatDayLong } from "@frame/shared/i18n";
import css from "./styles.css?inline";
import handUrl from "../fonts/caveat-latin.woff2?url";
import sansUrl from "../fonts/figtree-latin.woff2?url";
import { albumSpread, metrics, type Metrics } from "./layout.js";
import { planChapter, SCENE_KINDS, type PlanData } from "./plan.js";
import { buildScene, HEART, KbScene, refreshLikes, settleStack, type BuildEnv } from "./scene.js";
import { fibreTexture, woodTexture } from "./textures.js";
import { ENTER_AFTER, enterScene, exitAll, exitScene, scheduleStackTurn, scheduleTurns, sleep, TRANSITIONS, trCrossfade, trMove, type TransitionName, type TrEnv } from "./transitions.js";

const UNICODE = "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";
const fontFaces = `
@font-face{font-family:"Caveat";font-style:normal;font-weight:500 700;font-display:block;src:url(${handUrl}) format("woff2");unicode-range:${UNICODE}}
@font-face{font-family:"Figtree";font-style:normal;font-weight:400 800;font-display:block;src:url(${sansUrl}) format("woff2");unicode-range:${UNICODE}}
`;

type Chapter = TransitionContext["chapter"];

function create(ctx: ThemeContext): ThemeInstance {
  const { root, engine, settings } = ctx;
  let vp: Viewport = ctx.viewport;
  let m: Metrics = metrics(vp.width, vp.height);
  let disposed = false;

  root.innerHTML = `
    <div class="kb-table"></div>
    <div class="kb-light"></div>
    <div class="kb-scenes"></div>
    <header class="kb-mast">
      <div class="kb-label kb-blk" hidden><span class="kb-t"></span></div>
      <div class="kb-clock kb-blk" data-chrome-anchor="clock"><span class="kb-time kb-t"></span><span class="kb-day kb-t"></span></div>
    </header>`;
  const scenesEl = root.querySelector<HTMLElement>(".kb-scenes")!;
  const label = root.querySelector<HTMLElement>(".kb-label")!;
  const wood = woodTexture();
  if (wood) root.style.setProperty("--kb-wood", `url(${wood})`);
  const fibre = fibreTexture();
  if (fibre) root.style.setProperty("--kb-fibre", `url(${fibre})`);

  const applyVars = () => {
    root.style.setProperty("--u", m.u.toFixed(3));
    root.style.setProperty("--pad", `${m.pad}px`);
    root.style.setProperty("--head", `${m.head}px`);
    root.style.setProperty("--time-fs", `${m.timeFs}px`);
    root.style.setProperty("--day-fs", `${m.dayFs}px`);
  };
  applyVars();

  // clock: one timeout per minute, no rAF
  let clockTimer: ReturnType<typeof setTimeout> | null = null;
  const tick = () => {
    const now = engine.now();
    root.querySelector(".kb-time")!.textContent = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    root.querySelector(".kb-day")!.textContent = formatDayLong(now);
    if (!disposed) clockTimer = setTimeout(tick, 60000 - (now.getSeconds() * 1000 + now.getMilliseconds()) + 50);
  };
  tick();

  /** The chapter's name, handwritten on a strip of masking tape in the top band (none for generic mixes). */
  function setLabel(text: string | null, animate: boolean) {
    const span = label.querySelector("span")!;
    const t = settings.captions ? (text ?? "") : "";
    if (span.textContent === t && label.hidden === !t) return;
    const apply = () => {
      span.textContent = t;
      label.hidden = !t;
      // long names shrink rather than wrap or run under the clock
      const fs = Math.max(22, Math.min(36 * m.u + 6, (m.W * 0.46) / Math.max(6, t.length * 0.44)));
      label.style.fontSize = `${fs.toFixed(1)}px`;
    };
    if (!animate || label.hidden) {
      apply();
      if (animate && t) void engine.animate(label, [{ opacity: 0, transform: "translateY(-6px) rotate(-1.5deg)" }, { opacity: 1, transform: "rotate(-1.5deg)" }], { duration: 600, delay: 500, easing: "cubic-bezier(.2,.8,.25,1)", fill: "backwards", essential: true });
      return;
    }
    void engine.animate(label, [{ opacity: 1 }, { opacity: 0 }], { duration: 300, easing: "ease-in", fill: "forwards", essential: true }).then(() => {
      apply();
      for (const a of label.getAnimations()) a.cancel();
      if (t) void engine.animate(label, [{ opacity: 0, transform: "translateY(-6px) rotate(-1.5deg)" }, { opacity: 1, transform: "rotate(-1.5deg)" }], { duration: 600, delay: 300, easing: "cubic-bezier(.2,.8,.25,1)", fill: "backwards", essential: true });
    });
  }

  let current: KbScene | null = null;
  let currentChapter: Chapter | null = null;
  let currentDwell = 9000;
  const interestSeen = new Map<string, number | null>();
  let entered = 0;

  const buildEnv = (chapter: Chapter | null, images: Map<string, HTMLImageElement>, restore?: BuildEnv["restore"]): BuildEnv => ({ engine, settings, chapter, images, interest: interestSeen, restore });

  async function build(plan: ScenePlan, chapter: Chapter, first: boolean): Promise<KbScene> {
    const images = new Map<string, HTMLImageElement>();
    if (interestSeen.size > 400) interestSeen.clear();
    const quick = first && plan.photos.every((p) => !!engine.placeholder(p));
    await Promise.all(
      plan.photos.map((p) => {
        const load = engine.image(p).then(
          async (img) => {
            images.set(p.id, img);
            interestSeen.set(p.id, await engine.interestOf(p));
          },
          () => {},
        );
        return quick ? Promise.race([load, new Promise<void>((r) => setTimeout(r, 120))]) : load;
      }),
    );
    return buildScene(plan, m, buildEnv(chapter, images));
  }

  function chooseTransition(from: KbScene | null, nx: KbScene, tctx: TransitionContext): TransitionName | "in" {
    const hint = tctx.hint as TransitionName | undefined;
    if (hint === "cut") return "cut";
    if (settings.motion === "ingen") return from ? "krossfade" : "cut";
    if (!from) return "in";
    if (hint && (TRANSITIONS as string[]).includes(hint)) {
      if (hint === "flytt" && ![...nx.prints.keys()].some((id) => from.prints.has(id))) return "skuv";
      return hint;
    }
    // the same prints, laid out again (the envelope's polaroids, bigger): pick them up and move them
    if ([...nx.prints.keys()].some((id) => from.prints.has(id))) return "flytt";
    // a chapter is put away: tidied into a pile and slid off
    if (tctx.chapterStart || nx.kind === "album") return "samle";
    if (nx.kind === "par" || nx.kind === "vifte") return "lyft";
    return "skuv";
  }

  function startAmbient(sc: KbScene, dwellMs: number) {
    sc.stopAmbient();
    if (sc.album) scheduleTurns(sc, dwellMs, settings.motion);
    if (sc.stack) {
      scheduleStackTurn(sc, dwellMs, settings.motion, () => {
        const images = new Map<string, HTMLImageElement>();
        const img = sc.stack?.rec.el.querySelector<HTMLImageElement>(".kb-back .kb-ph img:last-child");
        if (img && sc.stack) images.set(sc.stack.back.id, img);
        settleStack(sc, buildEnv(currentChapter, images));
      });
    }
  }

  return {
    planScenes(chapter) {
      return planChapter(chapter, {
        random: () => engine.random(),
        t: (k, p) => engine.t(k as never, p),
        now: engine.now(),
        maxPrints: m.large ? 5 : m.small ? 3 : 4,
        spread: albumSpread(m),
        heroPeek: m.large && m.mode === "wide",
      });
    },

    async enter(plan, tctx) {
      const from = (tctx.from as KbScene | null) ?? null;
      const nx = await build(plan, tctx.chapter, entered++ === 0);
      const tr = chooseTransition(from, nx, tctx);
      root.dataset.tr = tr;
      from?.stopAmbient();
      scenesEl.appendChild(nx.el);
      const data = (plan.data ?? {}) as PlanData;
      setLabel(data.label, !!from && tr !== "cut");
      const finishAll = () => {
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
      tctx.signal.addEventListener("abort", finishAll, { once: true });
      const env: TrEnv = { engine, signal: tctx.signal, W: m.W, H: m.H, random: () => engine.random() };
      try {
        if (tr === "cut") {
          /* end state at once */
        } else if (tr === "in") await enterScene(env, nx);
        else if (tr === "krossfade") await trCrossfade(env, from, nx);
        else if (tr === "flytt" && from) await trMove(env, from, nx);
        else if (from && (tr === "skuv" || tr === "lyft" || tr === "samle")) {
          const out = exitScene(env, tr, from);
          await Promise.race([out, sleep(env, ENTER_AFTER[tr])]);
          await Promise.all([out, enterScene(env, nx)]);
        } else await enterScene(env, nx);
      } finally {
        tctx.signal.removeEventListener("abort", finishAll);
        // whatever happened (abort, early return, exception), the new table must end up visible
        nx.el.style.opacity = "";
        nx.el.style.visibility = "";
        from?.destroy();
        for (const a of nx.el.getAnimations({ subtree: true })) {
          const end = a.effect?.getComputedTiming().endTime;
          if (end !== Infinity) a.cancel();
        }
        delete root.dataset.tr;
      }
      current = nx;
      currentChapter = tctx.chapter;
      currentDwell = tctx.dwellMs;
      startAmbient(nx, tctx.dwellMs);
      return nx;
    },

    async exit(scene, signal) {
      const sc = scene as KbScene;
      sc.stopAmbient();
      setLabel(null, true);
      await exitAll({ engine, signal, W: m.W, H: m.H, random: () => engine.random() }, sc);
    },

    resize(viewport, scene) {
      vp = viewport;
      m = metrics(vp.width, vp.height);
      applyVars();
      const old = (scene as KbScene | null) ?? current;
      if (!old) return;
      // rebuild synchronously from the decoded images already on the table: no flash, no transition
      const images = new Map<string, HTMLImageElement>();
      for (const img of old.el.querySelectorAll<HTMLImageElement>(".kb-ph img, .kb-aph-in img")) {
        const id = img.closest<HTMLElement>("[data-id]")?.dataset.id;
        if (id && !images.has(id)) images.set(id, img);
      }
      if (old.stack) {
        const b = old.stack.rec.el.querySelector<HTMLImageElement>(".kb-back .kb-ph img");
        if (b) images.set(old.stack.back.id, b);
      }
      const nx = buildScene(old.plan, m, buildEnv(currentChapter, images, { at: old.album?.at, turned: old.stack?.turned }));
      old.stopAmbient();
      old.el.replaceWith(nx.el);
      // swap internals into the same handle so the engine's reference stays valid
      old.el = nx.el;
      old.prints = nx.prints;
      old.props = nx.props;
      old.album = nx.album;
      old.stack = nx.stack;
      old.envelope = nx.envelope;
      old.m = nx.m;
      startAmbient(old, currentDwell);
    },

    onActivity(activity: FrameActivity, scene: SceneHandle | null) {
      const sc = scene as KbScene | null;
      if (!sc || !activity.assetId || activity.type !== "like") return;
      const rec = sc.prints.get(activity.assetId);
      if (!rec || rec.el.classList.contains("kb-off")) return;
      if (!rec.el.classList.contains("kb-aph")) refreshLikes(rec, engine, true);
      const h = document.createElement("div");
      h.className = "kb-pop-heart";
      h.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${HEART}"/></svg>`;
      (rec.el.querySelector(".kb-front .kb-ph") ?? rec.el.querySelector(".kb-aph-in") ?? rec.el).appendChild(h);
      void engine
        .animate(
          h,
          [
            { transform: "translate(-50%,-50%) scale(.3)", opacity: 0 },
            { transform: "translate(-50%,-50%) scale(1.1)", opacity: 0.95, offset: 0.3 },
            { transform: "translate(-50%,-50%) scale(1)", opacity: 0.9, offset: 0.6 },
            { transform: "translate(-50%,-50%) scale(1.06)", opacity: 0 },
          ],
          { duration: 1500, easing: "cubic-bezier(.2,.8,.3,1)", essential: true },
        )
        .then(() => h.remove());
    },

    chromeVars(): Record<string, string> {
      const inset = Math.round(Math.max(10, Math.min(18, vp.width * 0.025)));
      if (settings.scheme === "dark") {
        // the table at night (decision 0019): dark walnut chrome, paper text, the same coral
        return {
          "--chrome-bg": "#2a1f17",
          "--chrome-panel-bg": "linear-gradient(180deg, #33261c, #2a1f17)",
          "--chrome-panel-max": "460",
          "--chrome-sheet-inset": String(inset),
          "--chrome-toast-bg": "linear-gradient(175deg, #fdeeb4 0%, #f8e294 100%)",
          "--chrome-toast-fg": "#2b2118",
          "--chrome-fg": "#f6ead8",
          "--chrome-muted": "#cdb89c",
          "--chrome-accent": "#d9684b",
          "--chrome-on-accent": "#1c120e",
          "--chrome-like": "#ef7a5f",
          "--chrome-radius": "14px",
          "--chrome-control-radius": "999px",
          "--chrome-font": "Figtree, 'Segoe UI', system-ui, sans-serif",
          "--chrome-font-display": "Caveat, 'Segoe Print', 'Bradley Hand', cursive",
          "--chrome-shadow": "0 2px 4px rgba(0,0,0,.4), 0 24px 50px -14px rgba(0,0,0,.7)",
          "--chrome-scrim": "radial-gradient(120% 120% at 40% 45%, rgba(20,11,4,.72), rgba(10,5,1,.9))",
          "--chrome-ov-bg": "linear-gradient(180deg, #33261c, #241a12)",
          "--chrome-mat": "#f6efe2",
          "--chrome-line": "rgba(246,234,216,.18)",
          "--chrome-field": "#3c2d21",
          "--chrome-chip": "#3c2d21",
          "--chrome-nav-bg": "linear-gradient(180deg, #3a2b20, #2c2118)",
          "--chrome-nav-fg": "#f6ead8",
          "--chrome-nav-primary": "#d9684b",
          "--chrome-nav-primary-fg": "#fff8ef",
          "--chrome-badge-bg": "#3a2b20",
          "--chrome-badge-fg": "#f6ead8",
          "--chrome-toast-top": `${Math.max(16, Math.round(m.pad * 0.55))}px`,
          "--chrome-toast-left": `${Math.round(m.pad * 0.8)}px`,
        };
      }
      return {
        // note-card paper for the focus panel, the overview and the control bar; a yellow sticky note for toasts
        "--chrome-bg": "#fbf6ec",
        "--chrome-panel-bg": "linear-gradient(180deg, #fffaf0, #f8f0e0)",
        "--chrome-panel-max": "460",
        "--chrome-sheet-inset": String(inset),
        "--chrome-toast-bg": "linear-gradient(175deg, #fdeeb4 0%, #f8e294 100%)",
        "--chrome-fg": "#2b2118",
        "--chrome-muted": "#76614b",
        "--chrome-accent": "#c4573c",
        "--chrome-like": "#d4533a",
        "--chrome-danger": "#a83926",
        "--chrome-radius": "14px",
        "--chrome-control-radius": "999px",
        "--chrome-font": "Figtree, 'Segoe UI', system-ui, sans-serif",
        "--chrome-font-display": "Caveat, 'Segoe Print', 'Bradley Hand', cursive",
        "--chrome-shadow": "0 2px 4px rgba(30,14,4,.22), 0 24px 50px -14px rgba(30,14,4,.55)",
        "--chrome-scrim": "radial-gradient(120% 120% at 40% 45%, rgba(28,16,6,.64), rgba(18,9,2,.86))",
        "--chrome-ov-bg": "linear-gradient(180deg, #f8f1e4, #f1e6d3)",
        "--chrome-mat": "#fffdf7",
        "--chrome-line": "rgba(92,64,38,.18)",
        "--chrome-field": "#fff",
        "--chrome-chip": "#f3e6d1",
        "--chrome-nav-bg": "linear-gradient(180deg, #fffaf0, #f6ecda)",
        "--chrome-nav-primary": "#c4573c",
        "--chrome-nav-primary-fg": "#fff8ef",
        "--chrome-badge-bg": "#fffaf0",
        "--chrome-toast-top": `${Math.max(16, Math.round(m.pad * 0.55))}px`,
        "--chrome-toast-left": `${Math.round(m.pad * 0.8)}px`,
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
    id: "kjokkenbordet",
    name: "Kjøkkenbordet",
    description: "Papirbilete på eit lunt kjøkkenbord: polaroidar, teip og handskrift. Nye bilete kjem i posten.",
    version: "1.0.0",
    apiVersion: 1,
    backend: "dom",
    role: "main",
    tone: "light",
    schemes: ["light", "dark"],
    // evening dims photos and light paper only (decision 0019)
    paper: ".kb-scene > *, .kb-blk",
    verified: true,
    affinities: [
      { collection: "new", score: 0.9 },
      { collection: "on_this_day", score: 0.8 },
      { collection: "birthday", score: 0.6 },
      { collection: "album_story", score: 0.6 },
      { collection: "mix", score: 0.55 },
      { collection: "trip", score: 0.5 },
    ],
    scenes: SCENE_KINDS,
    transitions: TRANSITIONS,
  },
  css: fontFaces + css,
  create,
});

