import type { FrameActivity } from "@frame/shared";
import { defineTheme, type SceneHandle, type ScenePlan, type ThemeContext, type ThemeInstance, type TransitionContext, type Viewport } from "@frame/theme-api";
import { formatDayLong } from "@frame/shared/i18n";
import css from "./styles.css?inline";
import serifUrl from "../fonts/cormorant-garamond-latin.woff2?url";
import serifItalicUrl from "../fonts/cormorant-garamond-italic-latin.woff2?url";
import sansUrl from "../fonts/inter-latin.woff2?url";
import { garland, metrics, type Metrics } from "./layout.js";
import { planChapter, SCENE_KINDS, type PlanData } from "./plan.js";
import { BdScene, buildScene, PALETTE, refreshLikes } from "./scene.js";

const UNICODE = "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";
const fontFaces = `
@font-face{font-family:"Cormorant Garamond";font-style:normal;font-weight:500 600;font-display:block;src:url(${serifUrl}) format("woff2");unicode-range:${UNICODE}}
@font-face{font-family:"Cormorant Garamond";font-style:italic;font-weight:400 500;font-display:block;src:url(${serifItalicUrl}) format("woff2");unicode-range:${UNICODE}}
@font-face{font-family:"Inter";font-style:normal;font-weight:300 600;font-display:block;src:url(${sansUrl}) format("woff2");unicode-range:${UNICODE}}
`;

/** konfetti: a handful of paper confetti falls as the greeting is pinned up · kast: prints are swapped by hand. */
export const TRANSITIONS = ["konfetti", "kast", "krossfade"] as const;
export type TransitionName = (typeof TRANSITIONS)[number] | "legg" | "cut";

const HEART = "M12 21s-7.5-4.6-9.6-9.1C.9 8.6 2.7 4.5 6.6 4.5c2.3 0 3.8 1.3 5.4 3.2 1.6-1.9 3.1-3.2 5.4-3.2 3.9 0 5.7 4.1 4.2 7.4C19.5 16.4 12 21 12 21z";

/** Fine paper grain for the wall, made once per activation with a fixed seed. */
function grainTile(): string | null {
  try {
    let seed = 0x2b7d11;
    const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    const c = Object.assign(document.createElement("canvas"), { width: 200, height: 200 });
    const x = c.getContext("2d")!;
    const img = x.createImageData(200, 200);
    for (let i = 0; i < 200 * 200; i++) img.data.set([96, 78, 58, Math.round(255 * Math.max(0, (rnd() - 0.55) * 0.12))], i * 4);
    x.putImageData(img, 0, 0);
    return c.toDataURL("image/png");
  } catch {
    return null;
  }
}

function create(ctx: ThemeContext): ThemeInstance {
  const { root, engine, settings } = ctx;
  let vp: Viewport = ctx.viewport;
  let m: Metrics = metrics(vp.width, vp.height, settings.captions);
  let disposed = false;

  root.innerHTML = `
    <div class="bd-wall"></div>
    <svg class="bd-garland" aria-hidden="true"></svg>
    <div class="bd-scenes"></div>
    <div class="bd-fall" aria-hidden="true"></div>
    <header class="bd-mast" data-mast>
      <div class="bd-placard"><div class="bd-pk"></div><div class="bd-pt"></div></div>
      <div class="bd-clock" data-chrome-anchor="clock"><div class="bd-time"></div><div class="bd-day"></div></div>
    </header>`;
  const scenesEl = root.querySelector<HTMLElement>(".bd-scenes")!;
  const fall = root.querySelector<HTMLElement>(".bd-fall")!;
  const placard = root.querySelector<HTMLElement>(".bd-placard")!;
  const garlandEl = root.querySelector<SVGSVGElement>(".bd-garland")!;
  const grain = grainTile();
  if (grain) root.style.setProperty("--bd-grain", `url(${grain})`);

  const drawGarland = () => {
    const g = garland(m.W, m.u);
    garlandEl.setAttribute("viewBox", `0 0 ${m.W} ${g.h}`);
    garlandEl.style.height = `${g.h}px`;
    garlandEl.innerHTML =
      `<path class="bd-string" d="${g.path}"/>` +
      g.pennants
        .map((p) => `<g transform="translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) rotate(${p.rot.toFixed(2)})"><path d="M${(-p.w / 2).toFixed(1)} 0 L${(p.w / 2).toFixed(1)} 0 L0 ${p.h.toFixed(1)} Z" fill="${PALETTE[p.color]}"/></g>`)
        .join("");
  };
  const applyVars = () => {
    root.style.setProperty("--u", m.u.toFixed(3));
    root.style.setProperty("--pad", `${m.pad}px`);
    root.style.setProperty("--gh", `${garland(m.W, m.u).h}px`);
    drawGarland();
  };
  applyVars();

  let clockTimer: ReturnType<typeof setTimeout> | null = null;
  const tick = () => {
    const now = engine.now();
    root.querySelector(".bd-time")!.textContent = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    root.querySelector(".bd-day")!.textContent = formatDayLong(now);
    if (!disposed) clockTimer = setTimeout(tick, 60000 - (now.getSeconds() * 1000 + now.getMilliseconds()) + 50);
  };
  tick();

  function setPlacard(plan: ScenePlan, animate: boolean) {
    const data = (plan.data ?? {}) as PlanData;
    const pk = placard.querySelector(".bd-pk")!;
    const pt = placard.querySelector(".bd-pt")!;
    const t = plan.kind === "helsing" ? "" : (data.placard?.title ?? "");
    const k = t ? (data.placard?.kicker ?? "") : "";
    if (pt.textContent === t && pk.textContent === k) return;
    if (!animate) {
      pt.textContent = t;
      pk.textContent = k;
      return;
    }
    void engine.animate(placard, [{ opacity: 1 }, { opacity: 0 }], { duration: 350, easing: "ease-in", fill: "forwards", essential: true }).then(() => {
      pt.textContent = t;
      pk.textContent = k;
      for (const a of placard.getAnimations()) a.cancel();
      void engine.animate(placard, [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 700, delay: 400, easing: "cubic-bezier(.16,.84,.3,1)", fill: "backwards", essential: true });
    });
  }

  async function build(plan: ScenePlan, chapter: TransitionContext["chapter"] | null, first: boolean): Promise<BdScene> {
    const images = new Map<string, HTMLImageElement>();
    const quick = first && plan.photos.every((p) => !!engine.placeholder(p));
    await Promise.all(
      plan.photos.map((p) => {
        const load = engine.image(p).then(
          (img) => void images.set(p.id, img),
          () => {},
        );
        return quick ? Promise.race([load, new Promise<void>((r) => setTimeout(r, 120))]) : load;
      }),
    );
    return buildScene(plan, m, { engine, settings, chapter, images });
  }

  /** Prints are laid on the wall by hand: a little lift (scale) and tilt that settles, one after another. */
  function layIn(nx: BdScene, delay = 0, from: "above" | "right" = "above"): Promise<unknown> {
    const runs: Promise<unknown>[] = [];
    let i = 0;
    for (const { el, it } of nx.prints.values()) {
      const r = it.rot;
      const start = from === "right" ? `translate(${(m.W * 0.18).toFixed(0)}px, 8px) rotate(${(r + 7).toFixed(2)}deg)` : `translateY(-26px) scale(1.06) rotate(${(r - 4).toFixed(2)}deg)`;
      runs.push(
        engine.animate(el, [{ opacity: 0, transform: start }, { opacity: 1, offset: 0.4 }, { transform: `scale(0.995) rotate(${(r + 0.6).toFixed(2)}deg)`, offset: 0.78 }, { opacity: 1, transform: `rotate(${r.toFixed(2)}deg)` }], {
          duration: 1150,
          delay: delay + i * 150,
          easing: "cubic-bezier(.2,.75,.3,1)",
          fill: "backwards",
          essential: true,
        }),
      );
      i++;
    }
    for (const t of nx.texts) runs.push(engine.animate(t, [{ opacity: 0, transform: "translateY(12px)" }, { opacity: 1, transform: "none" }], { duration: 1000, delay: delay + 350, easing: "cubic-bezier(.16,.84,.3,1)", fill: "backwards", essential: true }));
    if (nx.confetti) runs.push(engine.animate(nx.confetti, [{ opacity: 0 }, { opacity: 1 }], { duration: 900, delay: delay + 500, easing: "ease-out", fill: "backwards", essential: true }));
    return Promise.all(runs);
  }

  /** The old prints are gathered off to the left. */
  function clearOut(from: BdScene, ms = 700): Promise<unknown> {
    // the old wall is gone before the new prints land: no double exposure of two sets of prints
    const runs: Promise<unknown>[] = [engine.animate(from.el, [{ opacity: 1 }, { opacity: 0 }], { duration: Math.round(ms * 0.55), easing: "cubic-bezier(.4,0,.7,1)", fill: "forwards", essential: true })];
    let i = 0;
    for (const { el, it } of from.prints.values()) {
      runs.push(engine.animate(el, [{ transform: `rotate(${it.rot.toFixed(2)}deg)` }, { transform: `translate(${(-m.W * 0.12).toFixed(0)}px, 6px) rotate(${(it.rot - 5).toFixed(2)}deg)` }], { duration: ms + 150, delay: i * 60, easing: "cubic-bezier(.5,0,.75,.6)", fill: "forwards" }));
      i++;
    }
    return Promise.all(runs);
  }

  /** A handful of paper confetti drifts down once (compositor-only), then is removed. */
  function burst(): Promise<unknown> {
    fall.innerHTML = "";
    const n = Math.round(18 + 16 * m.u);
    const runs: Promise<unknown>[] = [];
    for (let i = 0; i < n; i++) {
      const f = document.createElement("i");
      const z = 6 + engine.random() * 6;
      f.style.cssText = `left:${(engine.random() * m.W).toFixed(0)}px;width:${z.toFixed(1)}px;height:${(z * 0.5).toFixed(1)}px;background:${PALETTE[i % PALETTE.length]}`;
      fall.appendChild(f);
      const dx = (engine.random() - 0.5) * 140;
      const spin = (engine.random() - 0.5) * 900;
      runs.push(
        engine.animate(f, [{ transform: "translate(0,0) rotate(0deg)" }, { transform: `translate(${dx.toFixed(0)}px,${(m.H + 30).toFixed(0)}px) rotate(${spin.toFixed(0)}deg)` }], {
          duration: 2000 + engine.random() * 1200,
          delay: engine.random() * 450,
          easing: "cubic-bezier(.3,.15,.6,1)",
          fill: "both",
        }),
      );
    }
    return Promise.all(runs).then(() => {
      fall.innerHTML = "";
    });
  }

  function chooseTransition(from: BdScene | null, tctx: TransitionContext): TransitionName {
    const hint = tctx.hint as TransitionName | undefined;
    if (hint === "cut") return "cut";
    if (settings.motion === "ingen") return from ? "krossfade" : "cut";
    if (hint && (TRANSITIONS as readonly string[]).includes(hint)) return hint;
    if (!from) return tctx.chapter.info.kind === "birthday" ? "konfetti" : "legg";
    // confetti marks a new chapter (once); within a chapter the prints are swapped by hand
    if (tctx.chapterStart) return "konfetti";
    return "kast";
  }

  let current: BdScene | null = null;
  let currentChapter: TransitionContext["chapter"] | null = null;
  let entered = 0;

  return {
    planScenes(chapter) {
      const maxPerWall = vp.width >= 1300 && vp.height >= 900 ? 5 : 4;
      return planChapter(chapter, {
        random: () => engine.random(),
        t: (k, p) => engine.t(k as never, p),
        now: () => engine.now(),
        formatTakenDate: (iso, o) => engine.formatTakenDate(iso, o),
        maxPerWall,
      });
    },

    async enter(plan, tctx) {
      const from = (tctx.from as BdScene | null) ?? null;
      const nx = await build(plan, tctx.chapter, entered++ === 0);
      const tr = chooseTransition(from, tctx);
      root.dataset.tr = tr;
      scenesEl.appendChild(nx.el);
      setPlacard(plan, !!from && tr !== "cut");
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
      try {
        if (tr === "cut") {
          /* nothing */
        } else if (tr === "krossfade") {
          await Promise.all([
            from ? engine.animate(from.el, [{ opacity: 1 }, { opacity: 0 }], { duration: 900, easing: "ease-in-out", fill: "forwards", essential: true }) : null,
            engine.animate(nx.el, [{ opacity: 0 }, { opacity: 1 }], { duration: 900, easing: "ease-in-out", fill: "backwards", essential: true }),
          ]);
        } else if (tr === "legg") {
          await layIn(nx);
        } else if (tr === "kast") {
          await Promise.all([from ? clearOut(from) : null, layIn(nx, from ? 400 : 0, "right")]);
        } else if (tr === "konfetti") {
          await Promise.all([burst(), from ? clearOut(from, 800) : null, layIn(nx, from ? 480 : 250)]);
        }
      } finally {
        tctx.signal.removeEventListener("abort", finishAll);
        nx.el.style.visibility = "";
        fall.innerHTML = "";
        from?.destroy();
        for (const a of nx.el.getAnimations({ subtree: true })) {
          const end = a.effect?.getComputedTiming().endTime;
          if (end !== Infinity) a.cancel();
        }
        delete root.dataset.tr;
      }
      current = nx;
      currentChapter = tctx.chapter;
      return nx;
    },

    async exit(scene, signal) {
      const sc = scene as BdScene;
      await engine.animate(sc.el, [{ opacity: 1 }, { opacity: 0 }], { duration: signal.aborted ? 0 : 700, fill: "forwards", essential: true });
    },

    resize(viewport, scene) {
      vp = viewport;
      m = metrics(vp.width, vp.height, settings.captions);
      applyVars();
      const old = (scene as BdScene | null) ?? current;
      if (!old) return;
      const images = new Map<string, HTMLImageElement>();
      for (const r of old.prints.values()) {
        const imgs = r.el.querySelectorAll<HTMLImageElement>(".bd-ph img:not(.bd-thumb)");
        const img = imgs[imgs.length - 1];
        if (img) images.set(r.photo.id, img);
      }
      const nx = buildScene(old.plan, m, { engine, settings, chapter: currentChapter, images });
      old.el.replaceWith(nx.el);
      old.el = nx.el;
      old.prints = nx.prints;
      old.texts = nx.texts;
      old.confetti = nx.confetti;
    },

    onActivity(activity: FrameActivity, scene: SceneHandle | null) {
      const sc = scene as BdScene | null;
      if (!sc || !activity.assetId) return;
      const rec = sc.prints.get(activity.assetId);
      if (!rec || activity.type !== "like") return;
      refreshLikes(rec, engine);
      const h = document.createElement("div");
      h.className = "bd-pop-heart";
      h.innerHTML = `<svg viewBox="0 0 24 24"><path fill="currentColor" d="${HEART}"/></svg>`;
      rec.el.querySelector(".bd-ph")?.appendChild(h);
      void engine
        .animate(h, [{ transform: "scale(.3)", opacity: 0 }, { transform: "scale(1.1)", opacity: 0.95, offset: 0.3 }, { transform: "scale(1)", opacity: 0.9, offset: 0.6 }, { transform: "scale(1.04)", opacity: 0 }], {
          duration: 1600,
          easing: "cubic-bezier(.2,.8,.3,1)",
          essential: true,
        })
        .then(() => h.remove());
    },

    chromeVars() {
      return {
        "--chrome-bg": "#fffdf8",
        "--chrome-panel-bg": "#fffdf8",
        "--chrome-panel-max": "480",
        "--chrome-sheet-inset": String(Math.round(Math.max(12, Math.min(20, vp.width * 0.03)))),
        "--chrome-toast-bg": "#fffdf8",
        "--chrome-fg": "#2c2620",
        "--chrome-muted": "#6f6455",
        "--chrome-accent": "#b0493e",
        "--chrome-like": "#c7443a",
        "--chrome-radius": "12px",
        "--chrome-control-radius": "999px",
        "--chrome-font": "Inter, 'Segoe UI', system-ui, sans-serif",
        "--chrome-font-display": "'Cormorant Garamond', Georgia, serif",
        "--chrome-shadow": "0 1px 2px rgba(60,40,20,.14), 0 24px 60px -28px rgba(60,40,20,.5)",
        "--chrome-scrim": "radial-gradient(120% 90% at 50% 8%, #fbf8f1, #f1eadd 60%, #e8dfcf)",
        "--chrome-line": "rgba(44,38,32,.16)",
        "--chrome-field": "#fff",
        "--chrome-chip": "#f5ebdc",
        "--chrome-mat": "#fff",
        "--chrome-toast-top": `${Math.round(garland(m.W, m.u).h + 6)}px`,
        "--chrome-toast-left": `${Math.round(m.pad * 0.7)}px`,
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
    id: "bursdag",
    name: "Bursdag",
    description: "Bursdag: polaroidar festa på ein lys papirvegg under ei flaggranke i dempa fargar, med ei stor helsing og litt konfetti.",
    version: "1.0.0",
    apiVersion: 1,
    backend: "dom",
    role: "main",
    tone: "light",
    schemes: ["light"],
    // evening dims photos and light paper only (decision 0019)
    paper: ".bd-print",
    verified: true,
    affinities: [
      { occasion: "birthday", score: 1 },
      { collection: "birthday", score: 1 },
    ],
    scenes: [...SCENE_KINDS],
    transitions: [...TRANSITIONS],
  },
  css: fontFaces + css,
  create,
});
