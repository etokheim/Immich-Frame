import type { FrameActivity, FramePhoto } from "@frame/shared";
import { defineTheme, type SceneHandle, type ScenePlan, type ThemeContext, type ThemeInstance, type TransitionContext, type Viewport } from "@frame/theme-api";
import { formatDayLong } from "@frame/shared/i18n";
import css from "./styles.css?inline";
import serifUrl from "../fonts/cormorant-garamond-latin.woff2?url";
import serifItalicUrl from "../fonts/cormorant-garamond-italic-latin.woff2?url";
import sansUrl from "../fonts/inter-latin.woff2?url";
import { metrics, type Metrics } from "./geometry.js";
import { meaningful, planChapter, SCENE_KINDS, type PlanData } from "./plan.js";
import { buildScene, GvScene, HEART, refreshIns, strength, type BuildEnv } from "./scene.js";
import { INK_COVER, INK_RES, TRANSITIONS, trCrossfade, trHang, trInk, trRehang, trSweep, type TransitionName, type TrEnv } from "./transitions.js";

const UNICODE = "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";
const fontFaces = `
@font-face{font-family:"Cormorant Garamond";font-style:normal;font-weight:500 600;font-display:block;src:url(${serifUrl}) format("woff2");unicode-range:${UNICODE}}
@font-face{font-family:"Cormorant Garamond";font-style:italic;font-weight:400 500;font-display:block;src:url(${serifItalicUrl}) format("woff2");unicode-range:${UNICODE}}
@font-face{font-family:"Inter";font-style:normal;font-weight:400 600;font-display:block;src:url(${sansUrl}) format("woff2");unicode-range:${UNICODE}}
`;

const WALL: [number, number, number][] = [
  [0.961, 0.941, 0.906],
  [0.914, 0.882, 0.831],
  [0.839, 0.796, 0.729],
];

/** Default wash: warm watercolour paper (0, 1) and a sepia pigment for the wet front (2). */
const INK: [number, number, number][] = [
  [0.962, 0.94, 0.9],
  [0.925, 0.89, 0.835],
  [0.56, 0.43, 0.33],
];

function mixRgb(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Push a muddy average photo colour towards a gentle, lighter hue (sketch B's "light from the photos"). */
function lightTint(c: [number, number, number]): [number, number, number] {
  const avg = (c[0] + c[1] + c[2]) / 3;
  const sat = c.map((v) => Math.max(0, Math.min(1, avg + (v - avg) * 1.8))) as [number, number, number];
  return mixRgb([1, 0.96, 0.9], sat, 0.55);
}

const rgbCss = (c: [number, number, number], a: number) => `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${a})`;

/**
 * Wall textures, made once per activation with a fixed seed (a few ms): a 220 px tile of fine paper grain
 * and a soft, non-repeating mottle (three octaves of a tiny random field, upscaled with smoothing).
 */
function wallTextures(): { grain: string; mottle: string } | null {
  try {
    let s = 0x2f6b1d;
    const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
    const canvas = (w: number, h: number) => Object.assign(document.createElement("canvas"), { width: w, height: h });
    const field = (w: number, h: number, rgb: [number, number, number], alpha: (v: number) => number) => {
      const c = canvas(w, h);
      const x = c.getContext("2d")!;
      const img = x.createImageData(w, h);
      for (let i = 0; i < w * h; i++) img.data.set([rgb[0], rgb[1], rgb[2], Math.round(255 * alpha(rnd()))], i * 4);
      x.putImageData(img, 0, 0);
      return c;
    };
    const grain = field(220, 220, [82, 66, 48], (v) => Math.max(0, (v * 0.6 + rnd() * 0.4 - 0.33) * 0.27));
    const big = canvas(384, 256);
    const bx = big.getContext("2d")!;
    bx.imageSmoothingEnabled = true;
    bx.imageSmoothingQuality = "high";
    for (const [n, a] of [
      [5, 1],
      [10, 0.55],
      [20, 0.3],
    ] as const) {
      bx.globalAlpha = a;
      bx.drawImage(field(Math.round(n * 1.5), n, [115, 97, 77], (v) => v * 0.2), 0, 0, 384, 256);
    }
    return { grain: grain.toDataURL("image/png"), mottle: big.toDataURL("image/png") };
  } catch {
    return null;
  }
}

function create(ctx: ThemeContext): ThemeInstance {
  const { root, engine, settings } = ctx;
  let vp: Viewport = ctx.viewport;
  let m: Metrics = metrics(vp.width, vp.height, vp.dpr);
  let lastTr: TransitionName | null = null;
  let disposed = false;

  root.innerHTML = `
    <div class="gv-wall"></div>
    <div class="gv-light" data-l="0"></div><div class="gv-light" data-l="1"></div>
    <div class="gv-scenes"></div>
    <div class="gv-sweep"></div>
    <div class="gv-card" hidden><div class="gv-card-k"></div><div class="gv-display gv-card-t"></div></div>
    <header class="gv-mast">
      <div class="gv-placard"><div class="gv-pk"></div><div class="gv-pt"></div></div>
      <div class="gv-clock" data-chrome-anchor="clock"><div class="gv-time"></div><div class="gv-day"></div><div class="gv-progress" aria-hidden="true"><i></i></div></div>
    </header>`;
  const scenesEl = root.querySelector<HTMLElement>(".gv-scenes")!;
  const tex = wallTextures();
  if (tex) {
    root.style.setProperty("--gv-grain", `url(${tex.grain})`);
    root.style.setProperty("--gv-mottle", `url(${tex.mottle})`);
  }
  const sweep = root.querySelector<HTMLElement>(".gv-sweep")!;
  const placard = root.querySelector<HTMLElement>(".gv-placard")!;
  const progress = root.querySelector<HTMLElement>(".gv-progress i")!;
  let progressAnim: Animation | null = null;
  /**
   * Time until the next scene: one linear scaleX animation over the dwell (compositor-only, no layout),
   * started when the scene has entered. It lives in the theme layer, so the director pauses it with
   * everything else (focus, local pause, hidden page) and it resumes where it stopped.
   */
  const startProgress = (ms: number) => {
    progressAnim?.cancel();
    progressAnim = null;
    // motion «ingen» hides the bar; do not keep a dwell-long compositor animation ticking behind it
    if (settings.motion === "ingen") return;
    progressAnim = progress.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { duration: Math.max(1000, ms), easing: "linear", fill: "forwards" });
  };
  const resetProgress = () => {
    progressAnim?.cancel();
    progressAnim = null;
  };
  const card = root.querySelector<HTMLElement>(".gv-card")!;

  /**
   * Title card for a chapter boundary (blekk) — only for chapters that mean something (not a generic mix)
   * and only when the first scene does not already carry its own big title (nye-bilete, ein-dag-som-i-dag).
   */
  function setCard(plan: ScenePlan, chapter: TransitionContext["chapter"]) {
    const info = chapter.info;
    if (!meaningful(chapter) || plan.kind === "nye-bilete" || plan.kind === "ein-dag-som-i-dag") return false;
    const data = (plan.data ?? {}) as PlanData;
    let kicker = data.placard?.kicker ?? "";
    let title = data.placard?.title ?? info.title ?? "";
    if (info.kind === "on_this_day") {
      kicker = engine.t("onThisDay.kicker", { date: engine.formatTakenDate(engine.now().toISOString().slice(0, 10), { withYear: false }) });
      title = engine.t("chapter.onThisDay");
    } else if (info.kind === "new") {
      kicker = engine.t("chapter.today");
      title = info.uploader ? engine.t("chapter.newFrom", { name: info.uploader.name }) : engine.t("chapter.new");
    }
    if (!title.trim()) return false;
    card.querySelector(".gv-card-k")!.textContent = kicker;
    card.querySelector(".gv-card-t")!.textContent = title;
    const fs = Math.min(96 * m.u + 8, (m.W * 0.8) / Math.max(6, title.length * 0.42));
    (card.querySelector(".gv-card-t") as HTMLElement).style.fontSize = `${fs.toFixed(1)}px`;
    return true;
  }
  const lights = [...root.querySelectorAll<HTMLElement>(".gv-light")];
  let lightIdx = 0;
  const applyVars = () => {
    root.style.setProperty("--u", m.u.toFixed(3));
    root.style.setProperty("--pad", `${m.pad}px`);
    root.style.setProperty("--head", `${m.head}px`);
    root.style.setProperty("--label", `${m.label}px`);
  };
  applyVars();

  // clock: a timeout per minute, no rAF
  let clockTimer: ReturnType<typeof setTimeout> | null = null;
  const tick = () => {
    const now = engine.now();
    root.querySelector(".gv-time")!.textContent = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    root.querySelector(".gv-day")!.textContent = formatDayLong(now);
    if (!disposed) clockTimer = setTimeout(tick, 60000 - (now.getSeconds() * 1000 + now.getMilliseconds()) + 50);
  };
  tick();

  function setPlacard(plan: ScenePlan, animate: boolean) {
    const data = (plan.data ?? {}) as PlanData;
    const pk = placard.querySelector(".gv-pk")!;
    const pt = placard.querySelector(".gv-pt")!;
    // kicker + the chapter's name (mockup); generic mixes carry no header text, and scenes with their own
    // big title or caption column (nye bilete, hero, on this day) leave the masthead to the clock
    const own = plan.kind === "nye-bilete" || plan.kind === "hovud" || plan.kind === "ein-dag-som-i-dag";
    const t = own ? "" : (data.placard?.title ?? "");
    const k = own || !t ? "" : (data.placard?.kicker ?? "");
    if (pt.textContent === t && pk.textContent === k) return;
    if (!animate) {
      pt.textContent = t;
      pk.textContent = k;
      return;
    }
    void engine.animate(placard, [{ opacity: 1 }, { opacity: 0, transform: "translateY(-4px)" }], { duration: 350, easing: "ease-in", fill: "forwards", essential: true }).then(() => {
      pt.textContent = t;
      pk.textContent = k;
      for (const a of placard.getAnimations()) a.cancel();
      void engine.animate(placard, [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 700, delay: 500, easing: "cubic-bezier(.16,.84,.3,1)", fill: "backwards", essential: true });
    });
  }

  async function tintFor(photos: FramePhoto[]): Promise<[number, number, number] | null> {
    const cols = (await Promise.all(photos.slice(0, 5).map((p) => engine.colorOf(p)))).filter(Boolean) as [number, number, number][];
    if (!cols.length) return null;
    const avg: [number, number, number] = [0, 0, 0];
    for (const c of cols) for (let i = 0; i < 3; i++) avg[i]! += c[i]! / cols.length;
    return lightTint(avg);
  }

  function setLight(tint: [number, number, number] | null) {
    if (!tint) return;
    const next = lights[1 - lightIdx]!;
    const cur = lights[lightIdx]!;
    next.style.background = `radial-gradient(70% 60% at 50% 18%, ${rgbCss(tint, 0.34)}, ${rgbCss(tint, 0.1)} 55%, ${rgbCss(tint, 0)} 85%)`;
    void engine.animate(next, [{ opacity: 0 }, { opacity: 1 }], { duration: 2600, easing: "ease-in-out", fill: "forwards", essential: true });
    void engine.animate(cur, [{ opacity: getComputedStyle(cur).opacity }, { opacity: 0 }], { duration: 2600, easing: "ease-in-out", fill: "forwards", essential: true });
    lightIdx = 1 - lightIdx;
  }

  function startAmbient(sc: GvScene, dwellMs: number) {
    sc.stopAmbient();
    if (sc.pan && sc.panDist > 0) {
      const dur = Math.max(3000, dwellMs - 1800);
      const a = sc.pan.animate([{ transform: "translateX(0)" }, { transform: `translateX(${-sc.panDist}px)` }], {
        duration: dur,
        delay: 900,
        easing: "cubic-bezier(.45,0,.4,1)",
        fill: "both",
      });
      sc.ambient.push(a);
      if (sc.cue) {
        sc.ambient.push(sc.cue.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 900, delay: 900 + dur - 1400, fill: "both" }));
      }
    }
  }

  let current: GvScene | null = null;
  let currentChapter: TransitionContext["chapter"] | null = null;
  let currentDwell = 9000;
  /** Interest per photo id seen so far (bounded: cleared when it grows large). */
  const interestSeen = new Map<string, number | null>();

  async function build(plan: ScenePlan, chapter: TransitionContext["chapter"] | null, first: boolean): Promise<GvScene> {
    const data = (plan.data ?? {}) as PlanData;
    // hero echo: the strongest print of the previous wall gets the big slot (its image is decoded already)
    if (plan.kind === "hovud" && data.heroFrom && data.heroFrom.length > 1) {
      const scored = await Promise.all(data.heroFrom.map(async (p) => ({ p, s: strength(p, await engine.interestOf(p)) })));
      const best = scored.reduce((a, b) => (b.s > a.s + 0.02 ? b : a));
      plan.photos = [best.p];
    }
    const images = new Map<string, HTMLImageElement>();
    if (interestSeen.size > 400) interestSeen.clear();
    const interest = interestSeen;
    // first scene with thumbhashes: do not wait for slow previews, hang placeholders and swap them in later
    const quick = first && plan.photos.every((p) => !!engine.placeholder(p));
    await Promise.all(
      plan.photos.map((p) => {
        const load = engine.image(p).then(
          async (img) => {
            images.set(p.id, img);
            interest.set(p.id, await engine.interestOf(p));
          },
          () => {},
        );
        return quick ? Promise.race([load, new Promise<void>((r) => setTimeout(r, 120))]) : load;
      }),
    );
    const env: BuildEnv = { engine, settings, chapter, images, interest };
    return buildScene(plan, m, env);
  }

  function chooseTransition(from: GvScene | null, nx: GvScene, tctx: TransitionContext, cardOk: boolean): TransitionName {
    const hint = tctx.hint as TransitionName | undefined;
    if (hint === "cut") return "cut";
    if (settings.motion === "ingen") return from ? "krossfade" : "cut";
    if (hint && (TRANSITIONS as string[]).includes(hint)) {
      if (hint === "omheng" && !from) return "heng";
      if (hint === "lyssveip" && !from) return "heng";
      if (hint === "blekk" && !engine.effects) return from ? "lyssveip" : "heng";
      return hint;
    }
    // first scene: hang the prints straight away (a paper reveal over an empty wall reads as loading)
    if (!from) return "heng";
    // the wash is a chapter marker: only when the new chapter has a title card to print on the paper,
    // and only while this device draws it smoothly (the engine marks the overlay slow after a run or the
    // idle probe measured < 24 fps; from then on chapters change with the light sweep)
    // chapters that open with their own big title (nye bilete, ein dag som i dag) are washed in too, as in
    // the mockup, just without a title card
    const ownTitle = nx.kind === "nye-bilete" || nx.kind === "ein-dag-som-i-dag";
    if (tctx.chapterStart && (cardOk || ownTitle)) {
      // one-off speed probe of the wash, taken the first time it would be used, while the old wall is still
      // static (a few small off-screen frames): a slow device never gets a juddering blekk, not even once
      if (engine.effects?.probe && !probed) {
        probed = true;
        void engine.effects.probe(INK_COVER, INK_RES);
      }
      return engine.effects && !engine.effects.slow ? "blekk" : "lyssveip";
    }
    const shared = [...nx.prints.keys()].filter((id) => from.prints.has(id)).length;
    if (shared > 0) return "omheng";
    // alternate the two wall-level transitions, with a bias towards re-hanging
    const pick: TransitionName = lastTr === "lyssveip" ? "omheng" : engine.random() < 0.5 ? "lyssveip" : "omheng";
    return pick;
  }

  let entered = 0;
  let probed = false;
  return {
    planScenes(chapter) {
      // five prints on a wall only on the largest frames; elsewhere at most four
      const maxPerWall = vp.width >= 1300 && vp.height >= 900 ? 5 : 4;
      return planChapter(chapter, { random: () => engine.random(), t: (k, p) => engine.t(k as never, p), maxPerWall });
    },

    async enter(plan, tctx) {
      const from = (tctx.from as GvScene | null) ?? null;
      const nx = await build(plan, tctx.chapter, entered++ === 0);
      const cardOk = tctx.chapterStart && !!from && setCard(plan, tctx.chapter);
      const tr = chooseTransition(from, nx, tctx, cardOk);
      lastTr = tr;
      root.dataset.tr = tr;
      resetProgress();
      from?.stopAmbient();
      const tintP = tintFor(plan.photos);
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
      const tintNow = await Promise.race([tintP, new Promise<null>((r) => setTimeout(() => r(null), 60))]);
      // paper takes a breath of the chapter's colour; the pigment leans towards it, darkened, so the wet front reads as ink
      const inkColors: [number, number, number][] = tintNow
        ? [mixRgb(INK[0]!, tintNow, 0.16), mixRgb(INK[1]!, tintNow, 0.24), mixRgb(INK[2]!, tintNow.map((v) => v * 0.55) as [number, number, number], 0.4)]
        : INK;
      const hasCard = tr === "blekk" && cardOk;
      const env: TrEnv = { engine, root, sweep, signal: tctx.signal, W: m.W, H: m.H, inkColors, card: hasCard ? card : null };
      if (tr !== "blekk") void tintP.then(setLight);
      try {
        if (tr === "cut") {
          /* nothing */
        } else if (tr === "heng") await trHang(env, nx);
        else if (tr === "krossfade") await trCrossfade(env, from, nx);
        else if (tr === "omheng" && from) await trRehang(env, from, nx);
        else if (tr === "lyssveip" && from) await trSweep(env, from, nx);
        else if (tr === "blekk")
          await trInk(env, from, nx, () => {
            from?.el.remove();
            void tintP.then(setLight);
          });
        else await trCrossfade(env, from, nx);
      } finally {
        tctx.signal.removeEventListener("abort", finishAll);
        // whatever happened above (abort, early return, exception), the new scene must end up visible
        nx.el.style.visibility = "";
        for (const { el } of nx.prints.values()) if (el.style.opacity === "0") el.style.opacity = "";
        for (const t of nx.texts) if (t.style.opacity === "0") t.style.opacity = "";
        card.hidden = true;
        engine.effects?.release?.();
        root.classList.remove("gv-carding");
        for (const a of card.getAnimations()) a.cancel();
        from?.destroy();
        // drop the fill-forwards/backwards effects now that the end state is reached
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
      startProgress(tctx.dwellMs);
      return nx;
    },

    async exit(scene, signal) {
      const sc = scene as GvScene;
      await engine.animate(sc.el, [{ opacity: 1 }, { opacity: 0 }], { duration: signal.aborted ? 0 : 700, fill: "forwards", essential: true });
    },

    resize(viewport, scene) {
      vp = viewport;
      m = metrics(vp.width, vp.height, vp.dpr);
      applyVars();
      const old = (scene as GvScene | null) ?? current;
      if (!old) return;
      // rebuild synchronously from the decoded images already on the wall: no flash, no transition
      const images = new Map<string, HTMLImageElement>();
      for (const r of old.prints.values()) {
        const imgs = r.el.querySelectorAll<HTMLImageElement>("img:not(.gv-thumb)");
        const img = imgs[imgs.length - 1];
        if (img) images.set(r.photo.id, img);
      }
      void buildScene(old.plan, m, { engine, settings, chapter: currentChapter, images, interest: interestSeen }).then((nx) => {
        old.stopAmbient();
        // swap internals into the same handle so the engine's reference stays valid
        old.el.replaceWith(nx.el);
        old.el = nx.el;
        old.prints = nx.prints;
        old.texts = nx.texts;
        old.pan = nx.pan;
        old.panDist = nx.panDist;
        old.cue = nx.cue;
        old.m = nx.m;
        startAmbient(old, currentDwell);
      });
    },

    onActivity(activity: FrameActivity, scene: SceneHandle | null) {
      const sc = scene as GvScene | null;
      if (!sc || !activity.assetId) return;
      const rec = sc.prints.get(activity.assetId);
      if (!rec) return;
      if (activity.type !== "like") return;
      refreshIns(rec, engine);
      const h = document.createElement("div");
      h.className = "gv-pop-heart";
      h.innerHTML = `<svg viewBox="0 0 24 24"><path fill="currentColor" d="${HEART}"/></svg>`;
      rec.el.querySelector(".gv-ph")?.appendChild(h);
      void engine
        .animate(
          h,
          [
            { transform: "scale(.3)", opacity: 0 },
            { transform: "scale(1.1)", opacity: 0.95, offset: 0.3 },
            { transform: "scale(1)", opacity: 0.9, offset: 0.6 },
            { transform: "scale(1.04)", opacity: 0 },
          ],
          { duration: 1600, easing: "cubic-bezier(.2,.8,.3,1)", essential: true },
        )
        .then(() => h.remove());
    },

    chromeVars(): Record<string, string> {
      if (settings.scheme === "dark") {
        // after hours (decision 0019): dark cards on the charcoal wall, parchment text, lifted terracotta
        return {
          "--chrome-bg": "#2b2622",
          "--chrome-panel-bg": "#2e2824",
          "--chrome-panel-max": "480",
          "--chrome-sheet-inset": String(Math.round(Math.max(12, Math.min(20, vp.width * 0.03)))),
          "--chrome-toast-bg": "#2e2824",
          "--chrome-fg": "#f1e9dc",
          "--chrome-muted": "#c3b6a4",
          "--chrome-accent": "#c96f45",
          "--chrome-on-accent": "#17120e",
          "--chrome-like": "#e2786f",
          "--chrome-radius": "4px",
          "--chrome-control-radius": "999px",
          "--chrome-font": "Inter, 'Segoe UI', system-ui, sans-serif",
          "--chrome-font-display": "'Cormorant Garamond', Georgia, serif",
          "--chrome-shadow": "0 1px 2px rgba(0,0,0,.4), 0 24px 60px -28px rgba(0,0,0,.75)",
          "--chrome-scrim": "radial-gradient(120% 90% at 50% 8%, #3a332c, #2a2521 60%, #1b1815)",
          "--chrome-line": "rgba(241,233,220,.2)",
          "--chrome-field": "#3a332d",
          "--chrome-chip": "#3a332d",
          "--chrome-mat": "#f3eee6",
          "--chrome-nav-bg": "rgba(43,38,34,.94)",
          "--chrome-nav-fg": "#f1e9dc",
          "--chrome-toast-top": `${Math.max(12, Math.round(m.pad * 0.5))}px`,
          "--chrome-toast-left": `${Math.round(m.pad * 0.7)}px`,
        };
      }
      return {
        // paper-white surfaces (mockup): print mat, comment card and toast; full pills for every control
        "--chrome-bg": "#fbf9f5",
        "--chrome-panel-bg": "#fdfbf7",
        "--chrome-panel-max": "480",
        // portrait / small frames: the sheet floats as a paper card like the mockup's
        "--chrome-sheet-inset": String(Math.round(Math.max(12, Math.min(20, vp.width * 0.03)))),
        "--chrome-toast-bg": "#fdfbf7",
        "--chrome-fg": "#29241e",
        "--chrome-muted": "#73685b",
        "--chrome-accent": "#a4502b",
        "--chrome-like": "#c23f38",
        "--chrome-radius": "4px",
        "--chrome-control-radius": "999px",
        "--chrome-font": "Inter, 'Segoe UI', system-ui, sans-serif",
        "--chrome-font-display": "'Cormorant Garamond', Georgia, serif",
        "--chrome-shadow": "0 1px 2px rgba(40,28,16,.14), 0 24px 60px -28px rgba(40,28,16,.5)",
        "--chrome-scrim": "radial-gradient(120% 90% at 50% 8%, #f3eee5, #ebe4d8 60%, #e0d7c8)",
        "--chrome-line": "rgba(41,36,30,.18)",
        "--chrome-field": "#fff",
        "--chrome-chip": "#f3ede3",
        "--chrome-toast-top": `${Math.max(12, Math.round(m.pad * 0.5))}px`,
        "--chrome-toast-left": `${Math.round(m.pad * 0.7)}px`,
      };
    },

    dispose() {
      disposed = true;
      if (clockTimer) clearTimeout(clockTimer);
      resetProgress();
      current?.destroy();
      root.innerHTML = "";
    },
  };
}

export default defineTheme({
  manifest: {
    id: "galleriveggen",
    name: "Galleriveggen",
    description: "Rolege, innramma bilete på ein lun gallerivegg.",
    version: "1.0.0",
    apiVersion: 1,
    backend: "dom",
    role: "main",
    tone: "light",
    schemes: ["light", "dark"],
    // evening dims photos and light paper only (decision 0019)
    paper: ".gv-print",
    verified: true,
    affinities: [
      { collection: "on_this_day", score: 0.9 },
      { collection: "new", score: 0.85 },
      { collection: "album_story", score: 0.8 },
      { collection: "mix", score: 0.7 },
      { collection: "trip", score: 0.6 },
    ],
    scenes: SCENE_KINDS,
    transitions: TRANSITIONS,
  },
  css: fontFaces + css,
  create,
});
