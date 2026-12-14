import type { FrameActivity, FramePhoto } from "@frame/shared";
import { defineTheme, type SceneHandle, type ScenePlan, type ThemeContext, type ThemeInstance, type TransitionContext, type Viewport } from "@frame/theme-api";
import { formatDayLong } from "@frame/shared/i18n";
import css from "./styles.css?inline";
import serifUrl from "../fonts/cormorant-garamond-latin.woff2?url";
import serifItalicUrl from "../fonts/cormorant-garamond-italic-latin.woff2?url";
import sansUrl from "../fonts/inter-latin.woff2?url";
import { metrics, type Metrics } from "./geometry.js";
import { planChapter, SCENE_KINDS } from "./plan.js";
import { buildScene, fillLikes, GvScene, HEART, type BuildEnv } from "./scene.js";
import { TRANSITIONS, trCrossfade, trHang, trInk, trRehang, trSweep, type TransitionName, type TrEnv } from "./transitions.js";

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

/** Default wash: warm watercolour paper, a shade deeper than the wall so the wash reads as intentional. */
const INK: [number, number, number][] = [
  [0.985, 0.97, 0.94],
  [0.93, 0.89, 0.83],
  [0.86, 0.8, 0.72],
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
    <div class="gv-card" hidden><div class="gv-kicker gv-accent gv-card-k"></div><div class="gv-display gv-card-t"></div></div>
    <header class="gv-mast">
      <div class="gv-placard"><div class="gv-kicker gv-pk"></div><div class="gv-pt"></div></div>
      <div class="gv-clock"><div class="gv-time"></div><div class="gv-kicker gv-day"></div></div>
    </header>`;
  const scenesEl = root.querySelector<HTMLElement>(".gv-scenes")!;
  const sweep = root.querySelector<HTMLElement>(".gv-sweep")!;
  const placard = root.querySelector<HTMLElement>(".gv-placard")!;
  const card = root.querySelector<HTMLElement>(".gv-card")!;

  /** Title card for a chapter boundary (blekk). */
  function setCard(plan: ScenePlan, chapter: TransitionContext["chapter"]) {
    const info = chapter.info;
    const data = (plan.data ?? {}) as { placard?: { kicker: string; title: string } | null };
    let kicker = data.placard?.kicker ?? "";
    let title = data.placard?.title ?? info.title ?? "";
    if (info.kind === "on_this_day") {
      kicker = engine.t("onThisDay.kicker", { date: engine.formatTakenDate(engine.now().toISOString().slice(0, 10), { withYear: false }) });
      title = engine.t("chapter.onThisDay");
    } else if (info.kind === "new") {
      kicker = engine.t("chapter.today");
      title = info.uploader ? engine.t("chapter.newFrom", { name: info.uploader.name }) : engine.t("chapter.new");
    }
    card.querySelector(".gv-card-k")!.textContent = kicker;
    card.querySelector(".gv-card-t")!.textContent = title;
    const fs = Math.min(96 * m.u + 8, (m.W * 0.8) / Math.max(6, title.length * 0.42));
    (card.querySelector(".gv-card-t") as HTMLElement).style.fontSize = `${fs.toFixed(1)}px`;
    return !!title;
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
    const data = (plan.data ?? {}) as { placard?: { kicker: string; title: string } | null };
    const p = data.placard ?? null;
    const pk = placard.querySelector(".gv-pk")!;
    const pt = placard.querySelector(".gv-pt")!;
    const k = p?.kicker ?? "";
    const t = p?.title ?? "";
    if (pk.textContent === k && pt.textContent === t) return;
    if (!animate) {
      pk.textContent = k;
      pt.textContent = t;
      return;
    }
    void engine.animate(placard, [{ opacity: 1 }, { opacity: 0, transform: "translateY(-4px)" }], { duration: 350, easing: "ease-in", fill: "forwards", essential: true }).then(() => {
      pk.textContent = k;
      pt.textContent = t;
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

  async function build(plan: ScenePlan, chapter: TransitionContext["chapter"] | null): Promise<GvScene> {
    const images = new Map<string, HTMLImageElement>();
    await Promise.all(
      plan.photos.map((p) =>
        engine.image(p).then(
          (img) => images.set(p.id, img),
          () => {},
        ),
      ),
    );
    const env: BuildEnv = { engine, settings, chapter, images };
    return buildScene(plan, m, env);
  }

  function chooseTransition(from: GvScene | null, nx: GvScene, tctx: TransitionContext): TransitionName {
    const hint = tctx.hint as TransitionName | undefined;
    if (hint === "cut") return "cut";
    if (settings.motion === "ingen") return from ? "krossfade" : "cut";
    if (hint && (TRANSITIONS as string[]).includes(hint)) {
      if (hint === "omheng" && !from) return "heng";
      if (hint === "lyssveip" && !from) return "heng";
      if (hint === "blekk" && !engine.effects) return from ? "lyssveip" : "heng";
      return hint;
    }
    if (!from) return tctx.chapterStart && engine.effects ? "blekk" : "heng";
    if (tctx.chapterStart) return engine.effects ? "blekk" : "lyssveip";
    const shared = [...nx.prints.keys()].filter((id) => from.prints.has(id)).length;
    if (shared > 0) return "omheng";
    // alternate the two wall-level transitions, with a bias towards re-hanging
    const pick: TransitionName = lastTr === "lyssveip" ? "omheng" : engine.random() < 0.5 ? "lyssveip" : "omheng";
    return pick;
  }

  return {
    planScenes(chapter) {
      return planChapter(chapter, { random: () => engine.random(), t: (k, p) => engine.t(k as never, p) });
    },

    async enter(plan, tctx) {
      const from = (tctx.from as GvScene | null) ?? null;
      const nx = await build(plan, tctx.chapter);
      const tr = chooseTransition(from, nx, tctx);
      lastTr = tr;
      root.dataset.tr = tr;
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
      const inkColors: [number, number, number][] = tintNow
        ? [mixRgb([0.985, 0.97, 0.94], tintNow, 0.22), mixRgb([0.93, 0.9, 0.85], tintNow, 0.38), mixRgb([0.86, 0.81, 0.74], tintNow, 0.32)]
        : INK;
      const hasCard = tr === "blekk" && setCard(plan, tctx.chapter);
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
        card.hidden = true;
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
        const img = r.el.querySelector("img");
        if (img) images.set(r.photo.id, img);
      }
      void buildScene(old.plan, m, { engine, settings, chapter: currentChapter, images }).then((nx) => {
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
      fillLikes(rec, engine);
      if (activity.type !== "like") return;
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

    chromeVars() {
      return {
        "--chrome-bg": "#fdfbf7",
        "--chrome-fg": "#29241e",
        "--chrome-muted": "#6b6054",
        "--chrome-accent": "#a4502b",
        "--chrome-like": "#c23f38",
        "--chrome-radius": "3px",
        "--chrome-font": "Inter, 'Segoe UI', system-ui, sans-serif",
        "--chrome-font-display": "'Cormorant Garamond', Georgia, serif",
        "--chrome-shadow": "0 1px 2px rgba(40,28,16,.14), 0 24px 60px -28px rgba(40,28,16,.5)",
        "--chrome-scrim": "radial-gradient(120% 90% at 50% 8%, #f3eee5, #ebe4d8 60%, #e0d7c8)",
        "--chrome-line": "rgba(41,36,30,.16)",
        "--chrome-field": "#ffffff",
        "--chrome-chip": "#f4eee5",
        "--chrome-toast-top": `${Math.max(12, Math.round(m.pad * 0.5))}px`,
        "--chrome-toast-left": `${Math.round(m.pad * 0.7)}px`,
      };
    },

    dispose() {
      disposed = true;
      if (clockTimer) clearTimeout(clockTimer);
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
