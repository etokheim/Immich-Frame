import type { FrameActivity } from "@frame/shared";
import { defineTheme, type SceneHandle, type ScenePlan, type ThemeContext, type ThemeInstance, type TransitionContext, type Viewport } from "@frame/theme-api";
import { formatDayLong } from "@frame/shared/i18n";
import css from "./styles.css?inline";
import serifUrl from "../fonts/cormorant-garamond-latin.woff2?url";
import serifItalicUrl from "../fonts/cormorant-garamond-italic-latin.woff2?url";
import sansUrl from "../fonts/inter-latin.woff2?url";
import { metrics, type Metrics } from "./layout.js";
import { adventCandles, planChapter, SCENE_KINDS, type PlanData } from "./plan.js";
import { buildScene, JulScene, refreshLikes, starSvg } from "./scene.js";

const UNICODE = "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";
const fontFaces = `
@font-face{font-family:"Cormorant Garamond";font-style:normal;font-weight:500 600;font-display:block;src:url(${serifUrl}) format("woff2");unicode-range:${UNICODE}}
@font-face{font-family:"Cormorant Garamond";font-style:italic;font-weight:400 500;font-display:block;src:url(${serifItalicUrl}) format("woff2");unicode-range:${UNICODE}}
@font-face{font-family:"Inter";font-style:normal;font-weight:300 600;font-display:block;src:url(${sansUrl}) format("woff2");unicode-range:${UNICODE}}
`;

/** snøfall: a short flurry while the wall is re-hung · sving: prints swing onto the thread · glød: candle light between chapters. */
export const TRANSITIONS = ["snofall", "sving", "glod", "krossfade"] as const;
export type TransitionName = (typeof TRANSITIONS)[number] | "heng" | "cut";

const HEART = "M12 21s-7.5-4.6-9.6-9.1C.9 8.6 2.7 4.5 6.6 4.5c2.3 0 3.8 1.3 5.4 3.2 1.6-1.9 3.1-3.2 5.4-3.2 3.9 0 5.7 4.1 4.2 7.4C19.5 16.4 12 21 12 21z";

/**
 * Painted boards, made once per activation with a fixed seed (a few ms): six boards of slightly different
 * tone with faint vertical grain and a shadowed seam, as a transparent tile over the wall colour.
 */
function boardTile(boardW: number): string | null {
  try {
    let seed = 0x51a7e3;
    const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    const n = 6;
    const c = Object.assign(document.createElement("canvas"), { width: boardW * n, height: 384 });
    const x = c.getContext("2d")!;
    for (let b = 0; b < n; b++) {
      const x0 = b * boardW;
      const tone = rnd() - 0.5;
      x.fillStyle = tone > 0 ? `rgba(255,248,230,${(tone * 0.05).toFixed(3)})` : `rgba(0,0,0,${(-tone * 0.1).toFixed(3)})`;
      x.fillRect(x0, 0, boardW, c.height);
      for (let g = 0; g < boardW / 3; g++) {
        const gx = x0 + 3 + rnd() * (boardW - 6);
        x.fillStyle = rnd() < 0.5 ? `rgba(0,0,0,${(rnd() * 0.05).toFixed(3)})` : `rgba(255,250,235,${(rnd() * 0.025).toFixed(3)})`;
        x.fillRect(gx, 0, 1 + rnd() * 1.5, c.height);
      }
      x.fillStyle = "rgba(0,0,0,.28)";
      x.fillRect(x0, 0, 1, c.height);
      x.fillStyle = "rgba(255,245,225,.05)";
      x.fillRect(x0 + 1, 0, 1, c.height);
    }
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
  let lastTr: TransitionName | null = null;

  root.innerHTML = `
    <div class="ju-wall"></div>
    <div class="ju-scenes"></div>
    <div class="ju-glow" aria-hidden="true">${starSvg(120)}</div>
    <div class="ju-snow" aria-hidden="true"></div>
    <header class="ju-mast" data-mast>
      <div class="ju-placard"><div class="ju-pk"></div><div class="ju-pt"></div></div>
      <div class="ju-clock" data-chrome-anchor="clock"><div class="ju-time"></div><div class="ju-day"></div><div class="ju-advent" aria-hidden="true"><i></i><i></i><i></i><i></i></div></div>
    </header>`;
  const scenesEl = root.querySelector<HTMLElement>(".ju-scenes")!;
  const glow = root.querySelector<HTMLElement>(".ju-glow")!;
  const snow = root.querySelector<HTMLElement>(".ju-snow")!;
  const placard = root.querySelector<HTMLElement>(".ju-placard")!;
  const advent = root.querySelector<HTMLElement>(".ju-advent")!;

  let boardsW = 0;
  const applyVars = () => {
    const bw = Math.round(96 + 64 * m.u);
    if (bw !== boardsW) {
      boardsW = bw;
      const tile = boardTile(bw);
      if (tile) root.style.setProperty("--ju-boards", `url(${tile})`);
    }
    root.style.setProperty("--u", m.u.toFixed(3));
    root.style.setProperty("--pad", `${m.pad}px`);
    root.style.setProperty("--head", `${m.head}px`);
  };
  applyVars();

  // clock: one timeout per minute (no rAF); the advent candles follow the date
  let clockTimer: ReturnType<typeof setTimeout> | null = null;
  const tick = () => {
    const now = engine.now();
    root.querySelector(".ju-time")!.textContent = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    root.querySelector(".ju-day")!.textContent = formatDayLong(now);
    const lit = adventCandles(now);
    advent.hidden = lit === 0;
    advent.querySelectorAll("i").forEach((c, i) => c.classList.toggle("lit", i < lit));
    if (!disposed) clockTimer = setTimeout(tick, 60000 - (now.getSeconds() * 1000 + now.getMilliseconds()) + 50);
  };
  tick();

  function setPlacard(plan: ScenePlan, animate: boolean) {
    const data = (plan.data ?? {}) as PlanData;
    const pk = placard.querySelector(".ju-pk")!;
    const pt = placard.querySelector(".ju-pt")!;
    // the opening card carries its own title; mixes carry none
    const t = plan.kind === "kort" ? "" : (data.placard?.title ?? "");
    const k = t ? (data.placard?.kicker ?? "") : "";
    if (pt.textContent === t && pk.textContent === k) return;
    if (!animate) {
      pt.textContent = t;
      pk.textContent = k;
      return;
    }
    void engine.animate(placard, [{ opacity: 1 }, { opacity: 0 }], { duration: 400, easing: "ease-in", fill: "forwards", essential: true }).then(() => {
      pt.textContent = t;
      pk.textContent = k;
      for (const a of placard.getAnimations()) a.cancel();
      void engine.animate(placard, [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 800, delay: 500, easing: "cubic-bezier(.16,.84,.3,1)", fill: "backwards", essential: true });
    });
  }

  async function build(plan: ScenePlan, chapter: TransitionContext["chapter"] | null, first: boolean): Promise<JulScene> {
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

  // ------------------------------------------------------------------ motion
  /** Prints swing onto the thread from their clip, one after another; the thread and texts fade in. */
  function swingIn(nx: JulScene, delay = 0): Promise<unknown> {
    const runs: Promise<unknown>[] = [];
    if (nx.threads) runs.push(engine.animate(nx.threads, [{ opacity: 0 }, { opacity: 1 }], { duration: 700, delay, easing: "ease-out", fill: "backwards", essential: true }));
    let i = 0;
    for (const { el, it } of nx.prints.values()) {
      const r = it.rot;
      runs.push(
        engine.animate(
          el,
          [
            { opacity: 0, transform: `translateY(-22px) rotate(${(r + 5).toFixed(2)}deg)` },
            { opacity: 1, transform: `translateY(0) rotate(${(r - 1.6).toFixed(2)}deg)`, offset: 0.45 },
            { transform: `rotate(${(r + 0.7).toFixed(2)}deg)`, offset: 0.72 },
            { transform: `rotate(${(r - 0.2).toFixed(2)}deg)`, offset: 0.9 },
            { opacity: 1, transform: `rotate(${r.toFixed(2)}deg)` },
          ],
          { duration: 1500, delay: delay + 120 + i * 150, easing: "cubic-bezier(.33,.6,.4,1)", fill: "backwards", essential: true },
        ),
      );
      i++;
    }
    for (const t of nx.texts)
      runs.push(engine.animate(t, [{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], { duration: 1100, delay: delay + 450, easing: "cubic-bezier(.16,.84,.3,1)", fill: "backwards", essential: true }));
    return Promise.all(runs);
  }

  function fadeOut(from: JulScene, ms = 650): Promise<unknown> {
    return engine.animate(from.el, [{ opacity: 1 }, { opacity: 0, transform: "translateY(10px)" }], { duration: ms, easing: "ease-in", fill: "forwards", essential: true });
  }

  /** A short flurry: ~20–36 soft flakes drift down once (compositor-only transforms), then are removed. */
  function flurry(): Promise<unknown> {
    snow.innerHTML = "";
    const n = Math.round(18 + 18 * m.u);
    const runs: Promise<unknown>[] = [];
    for (let i = 0; i < n; i++) {
      const f = document.createElement("i");
      const z = 2.5 + engine.random() * 4.5 * (0.6 + m.u * 0.4);
      // stratified across the width, so a seeded draw cannot bunch the flurry on one side
      const x = ((i + engine.random()) / n) * m.W;
      const drift = (engine.random() - 0.5) * 90;
      f.style.cssText = `left:${x.toFixed(0)}px;width:${z.toFixed(1)}px;height:${z.toFixed(1)}px;opacity:${(0.45 + engine.random() * 0.45).toFixed(2)}`;
      snow.appendChild(f);
      const dur = 2300 + engine.random() * 1300;
      runs.push(
        engine.animate(f, [{ transform: "translate(0,0)" }, { transform: `translate(${drift.toFixed(0)}px,${(m.H * 0.55).toFixed(0)}px)`, offset: 0.6 }, { transform: `translate(${(drift * 1.4).toFixed(0)}px,${(m.H + 24).toFixed(0)}px)` }], {
          duration: dur,
          delay: engine.random() * 700,
          easing: "linear",
          fill: "both",
        }),
      );
    }
    return Promise.all(runs).then(() => {
      snow.innerHTML = "";
    });
  }

  function chooseTransition(from: JulScene | null, tctx: TransitionContext): TransitionName {
    const hint = tctx.hint as TransitionName | undefined;
    if (hint === "cut") return "cut";
    if (settings.motion === "ingen") return from ? "krossfade" : "cut";
    if (hint && (TRANSITIONS as readonly string[]).includes(hint)) return hint;
    if (!from) return "heng";
    if (tctx.chapterStart) return "glod";
    // alternate within a chapter: snow now and then, a plain re-hang otherwise
    return lastTr === "snofall" ? "sving" : engine.random() < 0.55 ? "snofall" : "sving";
  }

  let current: JulScene | null = null;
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
      const from = (tctx.from as JulScene | null) ?? null;
      const nx = await build(plan, tctx.chapter, entered++ === 0);
      const tr = chooseTransition(from, tctx);
      lastTr = tr;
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
        } else if (tr === "heng") {
          await swingIn(nx);
        } else if (tr === "sving") {
          await Promise.all([from ? fadeOut(from) : null, swingIn(nx, from ? 380 : 0)]);
        } else if (tr === "snofall") {
          await Promise.all([flurry(), from ? fadeOut(from, 800) : null, swingIn(nx, from ? 650 : 200)]);
        } else if (tr === "glod") {
          // candle light rises over the old wall, the new chapter is hung under it, and the light settles
          nx.el.style.visibility = "hidden";
          await engine.animate(glow, [{ opacity: 0 }, { opacity: 1 }], { duration: 800, easing: "cubic-bezier(.4,0,.6,1)", fill: "forwards", essential: true });
          from?.el.remove();
          nx.el.style.visibility = "";
          // the new prints swing in *in front of* the light (it is their backdrop for a moment), so the glow
          // never holds as an empty wall; then the light settles back into the boards
          nx.el.style.zIndex = "7";
          await Promise.all([engine.animate(glow, [{ opacity: 1 }, { opacity: 1, offset: 0.25 }, { opacity: 0 }], { duration: 1900, easing: "cubic-bezier(.3,0,.5,1)", fill: "forwards", essential: true }), swingIn(nx, 0)]);
        }
      } finally {
        tctx.signal.removeEventListener("abort", finishAll);
        // whatever happened (abort, early return, exception), the new scene ends up visible
        nx.el.style.visibility = "";
        nx.el.style.zIndex = "";
        for (const a of glow.getAnimations()) a.cancel();
        snow.innerHTML = "";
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
      const sc = scene as JulScene;
      await engine.animate(sc.el, [{ opacity: 1 }, { opacity: 0 }], { duration: signal.aborted ? 0 : 700, fill: "forwards", essential: true });
    },

    resize(viewport, scene) {
      vp = viewport;
      m = metrics(vp.width, vp.height, settings.captions);
      applyVars();
      const old = (scene as JulScene | null) ?? current;
      if (!old) return;
      // rebuild synchronously from the decoded images already on the wall: no flash, no transition
      const images = new Map<string, HTMLImageElement>();
      for (const r of old.prints.values()) {
        const imgs = r.el.querySelectorAll<HTMLImageElement>(".ju-ph img:not(.ju-thumb)");
        const img = imgs[imgs.length - 1];
        if (img) images.set(r.photo.id, img);
      }
      const nx = buildScene(old.plan, m, { engine, settings, chapter: currentChapter, images });
      old.el.replaceWith(nx.el);
      old.el = nx.el;
      old.prints = nx.prints;
      old.threads = nx.threads;
      old.texts = nx.texts;
    },

    onActivity(activity: FrameActivity, scene: SceneHandle | null) {
      const sc = scene as JulScene | null;
      if (!sc || !activity.assetId) return;
      const rec = sc.prints.get(activity.assetId);
      if (!rec || activity.type !== "like") return;
      refreshLikes(rec, engine);
      const h = document.createElement("div");
      h.className = "ju-pop-heart";
      h.innerHTML = `<svg viewBox="0 0 24 24"><path fill="currentColor" d="${HEART}"/></svg>`;
      rec.el.querySelector(".ju-ph")?.appendChild(h);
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
        // the focus panel and toasts as a dark spruce card with cream type and a gold accent
        "--chrome-bg": "#16221c",
        "--chrome-panel-bg": "linear-gradient(180deg, #1b2a22, #15211b)",
        "--chrome-panel-max": "480",
        "--chrome-sheet-inset": String(Math.round(Math.max(12, Math.min(20, vp.width * 0.03)))),
        "--chrome-toast-bg": "rgba(24,37,30,.97)",
        "--chrome-fg": "#f3eadb",
        "--chrome-muted": "#c3b7a2",
        "--chrome-accent": "#d8b46e",
        "--chrome-on-accent": "#16221c",
        "--chrome-like": "#e0574a",
        "--chrome-danger": "#ff7768",
        "--chrome-radius": "8px",
        "--chrome-control-radius": "999px",
        "--chrome-font": "Inter, 'Segoe UI', system-ui, sans-serif",
        "--chrome-font-display": "'Cormorant Garamond', Georgia, serif",
        "--chrome-shadow": "0 1px 0 rgba(255,240,210,.06) inset, 0 30px 70px -24px rgba(0,0,0,.85)",
        "--chrome-scrim": "radial-gradient(120% 95% at 22% 85%, #2a3a2f, #17241d 55%, #0f1813)",
        "--chrome-line": "rgba(243,234,219,.14)",
        "--chrome-field": "#213129",
        "--chrome-chip": "#24352c",
        "--chrome-mat": "#f4eee2",
        "--chrome-nav-bg": "rgba(22,34,28,.94)",
        "--chrome-nav-fg": "#f3eadb",
        "--chrome-nav-primary": "#d8b46e",
        "--chrome-nav-primary-fg": "#16221c",
        "--chrome-badge-bg": "rgba(24,37,30,.92)",
        "--chrome-badge-fg": "#f3eadb",
        "--chrome-toast-top": `${Math.max(12, Math.round(m.pad * 0.5))}px`,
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
    id: "jul",
    name: "Jul",
    description: "Julekveld: bileta heng på ein raud ullsnor over granfarga panel, med stearinljos, halmstjerne og eit lett snøfall mellom bileta.",
    version: "1.0.0",
    apiVersion: 1,
    backend: "dom",
    role: "main",
    tone: "dark",
    schemes: ["dark"],
    // evening dims photos and light paper only (decision 0019)
    paper: ".ju-print",
    verified: true,
    affinities: [{ occasion: "christmas", score: 1 }],
    scenes: [...SCENE_KINDS],
    transitions: [...TRANSITIONS],
  },
  css: fontFaces + css,
  create,
});

