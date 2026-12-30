import type { FrameActivity } from "@frame/shared";
import { defineTheme, type SceneHandle, type ScenePlan, type ThemeContext, type ThemeInstance, type TransitionContext, type Viewport } from "@frame/theme-api";
import { formatDayLong } from "@frame/shared/i18n";
import css from "./styles.css?inline";
import displayUrl from "../fonts/limelight-latin.woff2?url";
import sansUrl from "../fonts/inter-latin.woff2?url";
import { metrics, type Metrics } from "./layout.js";
import { countdown, isShowTime, newYearLine, planChapter, SCENE_KINDS, type PlanData } from "./plan.js";
import { fire, glitterTile, paintSky, shellAt, type Animate, type Burst } from "./pyro.js";
import { buildScene, GLINT, NyScene, refreshLikes } from "./scene.js";

const UNICODE = "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";
const fontFaces = `
@font-face{font-family:"Limelight";font-style:normal;font-weight:400;font-display:block;src:url(${displayUrl}) format("woff2");unicode-range:${UNICODE}}
@font-face{font-family:"Inter";font-style:normal;font-weight:300 600;font-display:block;src:url(${sansUrl}) format("woff2");unicode-range:${UNICODE}}
`;

/** rakett: a volley opens the chapter · glitter: a glitter shower while the wall is re-hung · sprett: prints pop in. */
export const TRANSITIONS = ["rakett", "glitter", "sprett", "krossfade"] as const;
export type TransitionName = (typeof TRANSITIONS)[number] | "tenn" | "cut";

const HEART = "M12 21s-7.5-4.6-9.6-9.1C.9 8.6 2.7 4.5 6.6 4.5c2.3 0 3.8 1.3 5.4 3.2 1.6-1.9 3.1-3.2 5.4-3.2 3.9 0 5.7 4.1 4.2 7.4C19.5 16.4 12 21 12 21z";

function create(ctx: ThemeContext): ThemeInstance {
  const { root, engine, settings } = ctx;
  let vp: Viewport = ctx.viewport;
  let m: Metrics = metrics(vp.width, vp.height, settings.captions);
  let disposed = false;
  let lastTr: TransitionName | null = null;

  root.innerHTML = `
    <canvas class="ny-sky" aria-hidden="true"></canvas>
    <div class="ny-far" aria-hidden="true"></div>
    <div class="ny-scenes"></div>
    <div class="ny-show" aria-hidden="true"></div>
    <header class="ny-mast" data-mast>
      <div class="ny-placard"><div class="ny-pk"></div><div class="ny-pt"></div></div>
      <div class="ny-clock" data-chrome-anchor="clock"><div class="ny-time"></div><div class="ny-day"></div><div class="ny-count"></div></div>
    </header>`;
  const sky = root.querySelector<HTMLCanvasElement>(".ny-sky")!;
  const scenesEl = root.querySelector<HTMLElement>(".ny-scenes")!;
  /** Distant shells behind the prints while a scene holds. */
  const far = root.querySelector<HTMLElement>(".ny-far")!;
  /** Shells and glitter in front of the wall during a transition. */
  const show = root.querySelector<HTMLElement>(".ny-show")!;
  const placard = root.querySelector<HTMLElement>(".ny-placard")!;

  const TILES = { gold: [236, 184, 92], rose: [232, 118, 160], blue: [104, 150, 226], silver: [204, 208, 226] } as const;
  Object.entries(TILES).forEach(([name, rgb], i) => {
    const tile = glitterTile([...rgb], 71 + i * 17);
    if (tile) root.style.setProperty(`--ny-${name}`, `url(${tile})`);
  });

  const applyVars = () => {
    paintSky(sky, m.W, m.H);
    root.style.setProperty("--u", m.u.toFixed(3));
    root.style.setProperty("--pad", `${m.pad}px`);
    root.style.setProperty("--head", `${m.head}px`);
  };
  applyVars();

  // clock: one timeout per minute (no rAF); the countdown follows it, and midnight sets off the big show
  let clockTimer: ReturnType<typeof setTimeout> | null = null;
  let lastYear = engine.now().getFullYear();
  const tick = () => {
    const now = engine.now();
    root.querySelector(".ny-time")!.textContent = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    root.querySelector(".ny-day")!.textContent = formatDayLong(now);
    root.querySelector(".ny-count")!.textContent = countdown(now);
    if (now.getFullYear() > lastYear) midnight();
    lastYear = now.getFullYear();
    if (!disposed) clockTimer = setTimeout(tick, 60000 - (now.getSeconds() * 1000 + now.getMilliseconds()) + 50);
  };

  function setPlacard(plan: ScenePlan, animate: boolean) {
    const data = (plan.data ?? {}) as PlanData;
    const pk = placard.querySelector(".ny-pk")!;
    const pt = placard.querySelector(".ny-pt")!;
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

  async function build(plan: ScenePlan, chapter: TransitionContext["chapter"] | null, first: boolean): Promise<NyScene> {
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
  /** In a transition: honours the motion level. */
  const staged: Animate = (el, k, o) => engine.animate(el, k, { ...o, essential: false });
  /** While a scene holds: plain WAAPI, so the director's pause stops it wherever it is. */
  const ambient: Animate = (el, k, o) => el.animate(k, o).finished;

  /** Prints pop up from below with a small overshoot, one after another; texts follow. */
  function popIn(nx: NyScene, delay = 0, textDelay = 300): Promise<unknown> {
    const runs: Promise<unknown>[] = [];
    let i = 0;
    for (const { el, it } of nx.prints.values()) {
      const r = it.rot;
      const t = (y: number, d: number, s: number) => `translateY(${y}px) rotate(${(r + d).toFixed(2)}deg) scale(${s})`;
      runs.push(
        engine.animate(
          el,
          [
            { opacity: 0, transform: t(56, i % 2 ? 5 : -5, 0.86), easing: "cubic-bezier(.15,.8,.3,1)" },
            { opacity: 1, offset: 0.22 },
            { opacity: 1, transform: t(-9, i % 2 ? -1.2 : 1.2, 1.018), offset: 0.55, easing: "ease-in-out" },
            { opacity: 1, transform: t(0, 0, 1) },
          ],
          { duration: 950, delay: delay + i * 130, fill: "backwards", essential: true },
        ),
      );
      i++;
    }
    for (const t of nx.texts)
      runs.push(engine.animate(t, [{ opacity: 0, transform: "translateY(16px) scale(.96)" }, { opacity: 1, transform: "none" }], { duration: 900, delay: delay + textDelay, easing: "cubic-bezier(.16,.84,.3,1)", fill: "backwards", essential: true }));
    return Promise.all(runs);
  }

  function fadeOut(from: NyScene, ms = 600): Promise<unknown> {
    return engine.animate(from.el, [{ opacity: 1 }, { opacity: 0, transform: "translateY(18px)" }], { duration: ms, easing: "ease-in", fill: "forwards", essential: true });
  }

  /** `n` shells spread over the wall, opening one after another. */
  function volley(n: number, gapMs: number, first: number, sizes: [number, number]): Burst[] {
    const start = Math.floor(engine.random() * 7);
    const side = Math.min(m.W, m.H);
    return Array.from({ length: n }, (_, i) => {
      // stratified across the width, but not from left to right
      const slot = (i * 2 + (n % 2 ? 0 : i >= n / 2 ? 1 : 0)) % n;
      const x = m.W * (0.08 + (0.84 * (slot + 0.25 + engine.random() * 0.5)) / n);
      const y = m.H * (0.16 + engine.random() * 0.34);
      return { x, y, size: side * (sizes[0] + engine.random() * (sizes[1] - sizes[0])), shell: shellAt(start + i), at: first + i * gapMs, climb: m.H * (0.4 + engine.random() * 0.2) };
    });
  }

  /** A glitter shower: small foil flakes tumble down once, then are removed. */
  function shower(): Promise<unknown> {
    const n = Math.round(44 + 52 * m.u);
    const tint = ["gold", "gold", "silver", "rose", "blue"];
    const runs: Promise<unknown>[] = [];
    for (let i = 0; i < n; i++) {
      const f = document.createElement("i");
      const glint = i % 6 === 0;
      f.className = glint ? "ny-glint" : `ny-flake ny-${tint[i % tint.length]}`;
      if (glint) f.innerHTML = GLINT;
      const z = (glint ? 20 : 7) + engine.random() * 13 * (0.5 + m.u * 0.5);
      const x = ((i + engine.random()) / n) * m.W;
      const drift = (engine.random() - 0.5) * 120;
      const spin = (engine.random() < 0.5 ? -1 : 1) * (360 + engine.random() * 540);
      f.style.cssText = `left:${x.toFixed(0)}px;top:-30px;width:${z.toFixed(1)}px;height:${(glint ? z : z * 0.7).toFixed(1)}px`;
      show.appendChild(f);
      const at = (k: number, flip: number) => `translate(${(drift * k).toFixed(0)}px,${((m.H + 60) * k).toFixed(0)}px) rotate(${(spin * k).toFixed(0)}deg) scaleY(${flip})`;
      runs.push(
        engine.animate(f, [{ transform: at(0, 1) }, { transform: at(0.2, -1) }, { transform: at(0.4, 1) }, { transform: at(0.6, -1) }, { transform: at(0.8, 1) }, { transform: at(1, -1) }], {
          duration: 1900 + engine.random() * 1100,
          delay: engine.random() * 700,
          easing: "linear",
          fill: "both",
        }),
      );
    }
    return Promise.all(runs);
  }

  const clear = (el: HTMLElement) => {
    for (const a of el.getAnimations({ subtree: true })) a.cancel();
    el.innerHTML = "";
  };

  /** The running hold show; a new object replaces it and ends the old one. */
  let holding: object | null = null;
  /** Ends the hold show; shells already in the air burn out by themselves. */
  const endHold = () => {
    holding = null;
    for (const a of far.getAnimations()) a.cancel();
  };
  /** A pause of `ms` that stands still while the director is paused; false when the show was ended. */
  const wait = (ms: number) =>
    far.animate([{ opacity: 1 }, { opacity: 1 }], { duration: ms }).finished.then(
      () => true,
      () => false,
    );

  /**
   * While a scene holds (motion «full» only): a distant shell now and then behind the prints and glints on the
   * numerals. In the hour after midnight it is the big show instead: shell upon shell, some over the photos.
   */
  async function holdShow(scene: NyScene, dwellMs: number) {
    endHold();
    if (settings.motion !== "full") return;
    scene.el.querySelectorAll<HTMLElement>(".ny-glint").forEach((g, i) => {
      g.animate([{ opacity: 0.95, transform: "scale(1)" }, { opacity: 0.15, transform: "scale(.35) rotate(20deg)", offset: 0.45 }, { opacity: 0.95, transform: "scale(1)" }], { duration: 2400, delay: i * 210, iterations: Math.max(1, Math.floor(dwellMs / 2400)), easing: "ease-in-out" });
    });
    const me = (holding = {});
    const spots: Array<[number, number]> = [[0.03, 0.34], [0.95, 0.42], [0.53, 0.07], [0.04, 0.66], [0.62, 0.86], [0.96, 0.74], [0.34, 0.9]];
    const side = Math.min(m.W, m.H);
    const first = Math.floor(engine.random() * spots.length);
    for (let i = 0; ; i++) {
      const big = isShowTime(engine.now());
      if (!(await wait(big ? 380 + engine.random() * 500 : 1900 + engine.random() * 1400)) || holding !== me || settings.motion !== "full") return;
      if (big && i % 5 === 4) {
        for (const b of volley(3, 260, 700, [0.45, 0.8])) void fire(show, b, ambient);
        continue;
      }
      const [fx, fy] = spots[(first + i * 3) % spots.length]!;
      const x = big ? engine.random() : fx;
      const y = big ? 0.06 + engine.random() * 0.6 : fy;
      void fire(far, { x: m.W * x, y: m.H * y, size: side * (0.42 + engine.random() * (big ? 0.5 : 0.24)), shell: shellAt(first + i), at: 700, climb: m.H * 0.4 }, ambient);
    }
  }

  /** 00:00 on 1 January: a salvo over the photos, then an hour of it (holdShow). Motion «ingen» only gets the text. */
  function midnight() {
    const line = scenesEl.querySelector(".ny-year ~ .ny-card-l");
    if (line) line.textContent = newYearLine(engine.now());
    if (settings.motion === "ingen") return;
    const n = settings.motion === "full" ? 18 : 6;
    for (const b of volley(n, 620, 700, [0.55, 0.95])) void fire(show, b, ambient);
  }

  function chooseTransition(from: NyScene | null, tctx: TransitionContext): TransitionName {
    const hint = tctx.hint as TransitionName | undefined;
    if (hint === "cut") return "cut";
    if (settings.motion === "ingen") return from ? "krossfade" : "cut";
    if (hint && (TRANSITIONS as readonly string[]).includes(hint)) return hint;
    if (!from) return "tenn";
    if (tctx.chapterStart || isShowTime(engine.now())) return "rakett";
    // mostly glitter within a chapter, never twice in a row
    return lastTr === "glitter" ? "sprett" : engine.random() < 0.7 ? "glitter" : "sprett";
  }

  let current: NyScene | null = null;
  let currentChapter: TransitionContext["chapter"] | null = null;
  let entered = 0;
  tick();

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
      const from = (tctx.from as NyScene | null) ?? null;
      const nx = await build(plan, tctx.chapter, entered++ === 0);
      const tr = chooseTransition(from, tctx);
      endHold();
      if (tr === "cut" || tr === "krossfade") [far, show].forEach(clear);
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
        } else if (tr === "tenn") {
          await popIn(nx);
        } else if (tr === "sprett") {
          await Promise.all([from ? fadeOut(from) : null, popIn(nx, from ? 420 : 0)]);
        } else if (tr === "glitter") {
          await Promise.all([shower(), from ? fadeOut(from, 750) : null, popIn(nx, from ? 700 : 200)]);
        } else if (tr === "rakett") {
          // the old wall sinks while the rockets climb; the shells open over the bare sky and the new prints
          // land in front of them, so the wall is never empty and never a double exposure
          nx.el.style.zIndex = "7";
          await Promise.all([
            ...volley(m.W < 700 ? 4 : 6, 230, 650, [0.5, 0.85]).map((b) => fire(show, b, staged)),
            from ? fadeOut(from, 550) : null,
            popIn(nx, 1350, 1150),
          ]);
        }
      } finally {
        tctx.signal.removeEventListener("abort", finishAll);
        // whatever happened (abort, early return, exception), the new scene ends up at rest
        nx.el.style.zIndex = "";
        // foil that is still falling goes; shells may burn out over the new scene
        show.querySelectorAll(":scope > :not(.ny-burst)").forEach((f) => f.remove());
        from?.destroy();
        for (const a of nx.el.getAnimations({ subtree: true })) {
          const end = a.effect?.getComputedTiming().endTime;
          if (end !== Infinity) a.cancel();
        }
        delete root.dataset.tr;
      }
      current = nx;
      currentChapter = tctx.chapter;
      void holdShow(nx, tctx.dwellMs);
      return nx;
    },

    async exit(scene, signal) {
      endHold();
      const sc = scene as NyScene;
      await engine.animate(sc.el, [{ opacity: 1 }, { opacity: 0 }], { duration: signal.aborted ? 0 : 700, fill: "forwards", essential: true });
    },

    resize(viewport, scene) {
      vp = viewport;
      m = metrics(vp.width, vp.height, settings.captions);
      applyVars();
      const old = (scene as NyScene | null) ?? current;
      if (!old) return;
      // rebuild synchronously from the decoded images already on the wall: no flash, no transition
      const images = new Map<string, HTMLImageElement>();
      for (const r of old.prints.values()) {
        const imgs = r.el.querySelectorAll<HTMLImageElement>(".ny-ph img:not(.ny-thumb)");
        const img = imgs[imgs.length - 1];
        if (img) images.set(r.photo.id, img);
      }
      const nx = buildScene(old.plan, m, { engine, settings, chapter: currentChapter, images });
      old.el.replaceWith(nx.el);
      old.el = nx.el;
      old.prints = nx.prints;
      old.texts = nx.texts;
    },

    onActivity(activity: FrameActivity, scene: SceneHandle | null) {
      const sc = scene as NyScene | null;
      if (!sc || !activity.assetId) return;
      const rec = sc.prints.get(activity.assetId);
      if (!rec || activity.type !== "like") return;
      refreshLikes(rec, engine);
      const h = document.createElement("div");
      h.className = "ny-pop-heart";
      h.innerHTML = `<svg viewBox="0 0 24 24"><path fill="currentColor" d="${HEART}"/></svg>`;
      rec.el.querySelector(".ny-ph")?.appendChild(h);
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
        // the focus panel and toasts as a midnight-blue card with pearl type and a gold accent
        "--chrome-bg": "#14143a",
        "--chrome-panel-bg": "linear-gradient(180deg, #1d1c4a, #131334)",
        "--chrome-panel-max": "480",
        "--chrome-sheet-inset": String(Math.round(Math.max(12, Math.min(20, vp.width * 0.03)))),
        "--chrome-toast-bg": "rgba(24,23,62,.97)",
        "--chrome-fg": "#f5f1fa",
        "--chrome-muted": "#beb8d6",
        "--chrome-accent": "#f0c979",
        "--chrome-on-accent": "#14143a",
        "--chrome-like": "#ff6f9f",
        "--chrome-danger": "#ff8b8b",
        "--chrome-radius": "8px",
        "--chrome-control-radius": "999px",
        "--chrome-font": "Inter, 'Segoe UI', system-ui, sans-serif",
        "--chrome-font-display": "Limelight, Georgia, serif",
        "--chrome-shadow": "0 1px 0 rgba(230,225,255,.08) inset, 0 30px 70px -24px rgba(0,0,0,.85)",
        "--chrome-scrim": "radial-gradient(120% 95% at 22% 85%, #3a2556, #17163f 55%, #0a0c26)",
        "--chrome-line": "rgba(240,235,255,.16)",
        "--chrome-field": "#24235a",
        "--chrome-chip": "#2a2863",
        "--chrome-mat": "#f6f2f7",
        "--chrome-nav-bg": "rgba(20,20,56,.94)",
        "--chrome-nav-fg": "#f5f1fa",
        "--chrome-nav-primary": "#f0c979",
        "--chrome-nav-primary-fg": "#14143a",
        "--chrome-badge-bg": "rgba(24,23,62,.92)",
        "--chrome-badge-fg": "#f5f1fa",
        "--chrome-toast-top": `${Math.max(12, Math.round(m.pad * 0.5))}px`,
        "--chrome-toast-left": `${Math.round(m.pad * 0.7)}px`,
      };
    },

    dispose() {
      disposed = true;
      endHold();
      if (clockTimer) clearTimeout(clockTimer);
      current?.destroy();
      current = null;
      root.innerHTML = "";
    },
  };
}

export default defineTheme({
  manifest: {
    id: "nyttar",
    name: "Nyttår",
    description: "Nyttårsnatt: bileta heng med glittertape over ein fjord i fyrverkeri, med nedteljing til midnatt, rakettar mellom kapitla og glitter mellom bileta.",
    version: "1.0.0",
    apiVersion: 1,
    backend: "dom",
    role: "main",
    tone: "dark",
    schemes: ["dark"],
    // evening dims photos and light paper only (decision 0019)
    paper: ".ny-print",
    verified: true,
    affinities: [{ occasion: "new_year", score: 1 }],
    scenes: [...SCENE_KINDS],
    transitions: [...TRANSITIONS],
  },
  css: fontFaces + css,
  create,
});

