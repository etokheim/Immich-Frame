import type { AnimateOptions, EngineServices } from "@frame/theme-api";
import { applyAlbumVisibility, type KbScene, type PrintRec } from "./scene.js";

/**
 * Kjøkkenbordet's motion: prints are physical. New photos arrive (dropped, dealt, posted, turned over);
 * old ones are pushed aside, picked up, or tidied into a pile and slid away. Only transform and opacity
 * animate (WAAPI); shadows are two static layers whose opacities cross-fade.
 */
export type TransitionName = "skuv" | "lyft" | "samle" | "flytt" | "krossfade" | "cut";
/** Named exits the harness and dev tools can force (each scene keeps its own entrance). */
export const TRANSITIONS: TransitionName[] = ["skuv", "lyft", "samle", "flytt", "krossfade"];

const HAS_LINEAR = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("transition-timing-function", "linear(0, 0.5, 1)");

/** A damped spring as a CSS linear() easing (cubic-bezier fallback), with its natural duration. */
export function spring(k: number, c: number, fallback = "cubic-bezier(.3,1.3,.5,1)"): { ease: string; dur: number } {
  const w0 = Math.sqrt(k);
  const z = c / (2 * w0);
  const wd = w0 * Math.sqrt(1 - z * z);
  const T = Math.log(400) / (z * w0);
  const f = (t: number) => 1 - Math.exp(-z * w0 * t) * (Math.cos(wd * t) + ((z * w0) / wd) * Math.sin(wd * t));
  const pts: string[] = [];
  for (let i = 0; i <= 40; i++) pts.push(i === 40 ? "1" : f((T * i) / 40).toFixed(4));
  return { ease: HAS_LINEAR ? `linear(${pts.join(",")})` : fallback, dur: Math.round(T * 1000) };
}

export const SP = { settle: spring(170, 19), bouncy: spring(230, 17), soft: spring(110, 17), slow: spring(70, 13.5) };
export const EZ = { out: "cubic-bezier(.2,.8,.25,1)", inout: "cubic-bezier(.62,0,.3,1)", push: "cubic-bezier(.5,.02,.3,1)", in: "cubic-bezier(.55,0,.85,.35)" };

export interface TrEnv {
  engine: EngineServices;
  signal: AbortSignal;
  W: number;
  H: number;
  random: () => number;
}

function A(env: TrEnv, el: Element, kf: Keyframe[], o: AnimateOptions): Promise<void> {
  if (env.signal.aborted) o = { ...o, duration: 0, delay: 0 };
  return env.engine.animate(el, kf, o);
}

export function sleep(env: TrEnv, ms: number): Promise<void> {
  return new Promise((r) => {
    if (env.signal.aborted) return r();
    const t = setTimeout(r, ms);
    env.signal.addEventListener("abort", () => (clearTimeout(t), r()), { once: true });
  });
}

const T = (dx: number, dy: number, r: number, s = 1) => `translate(${dx.toFixed(1)}px,${dy.toFixed(1)}px) rotate(${r.toFixed(2)}deg) scale(${s.toFixed(4)})`;

interface Box {
  cx: number;
  cy: number;
  w: number;
  h: number;
  r: number;
}
export function boxOf(el: HTMLElement): Box {
  const w = parseFloat(el.style.width) || 0;
  const h = parseFloat(el.style.height) || 0;
  return { cx: (parseFloat(el.style.left) || 0) + w / 2, cy: (parseFloat(el.style.top) || 0) + h / 2, w, h, r: Number(el.dataset.rot ?? 0) };
}

const lift = (el: HTMLElement) => el.querySelector<HTMLElement>(":scope > .kb-lift");
const sh = (el: HTMLElement) => el.querySelector<HTMLElement>(":scope > .kb-sh");

/** Cross-fade the contact and lift shadows: `vals` are lift strengths 0..1 over the animation. */
function shadow(env: TrEnv, el: HTMLElement, vals: number[], o: AnimateOptions): Promise<void>[] {
  const L = lift(el);
  const S = sh(el);
  const out: Promise<void>[] = [];
  if (L) out.push(A(env, L, vals.map((v) => ({ opacity: v })), { easing: "ease-out", ...o }));
  if (S) out.push(A(env, S, vals.map((v) => ({ opacity: 1 - v * 0.7 })), { easing: "ease-out", ...o }));
  return out;
}

// ------------------------------------------------------------------ entrances

/** Drop from hand height: a little larger, lifted shadow, then it settles with a spring. */
function drop(env: TrEnv, el: HTMLElement, delay: number): Promise<void>[] {
  const b = boxOf(el);
  const jx = (env.random() - 0.5) * 40;
  const jr = (env.random() - 0.5) * 14;
  return [
    A(env, el, [{ transform: T(jx, -env.H * 0.06, b.r + jr, 1.22), opacity: 0 }, { opacity: 1, offset: 0.14 }, { transform: T(0, 0, b.r), opacity: 1 }], { duration: SP.settle.dur, delay, easing: SP.settle.ease, fill: "backwards" }),
    ...shadow(env, el, [1, 1, 0], { duration: SP.settle.dur * 0.75, delay, fill: "backwards" }),
  ];
}

/** Envelope: slides in, the flap opens, each polaroid rises out of the pocket and flies to its place. */
async function enterEnvelope(env: TrEnv, sc: KbScene): Promise<void> {
  const E = sc.envelope!;
  const slideDur = Math.round(SP.slow.dur * 1.05);
  const from = T(env.W + E.w * 0.7 - E.cx, env.H * 0.1, 16);
  const P: Promise<void>[] = [];
  for (const part of [E.back, E.front]) {
    P.push(A(env, part, [{ transform: from }, { transform: T(0, 0, E.rot) }], { duration: slideDur, easing: SP.slow.ease, fill: "backwards" }));
  }
  P.push(...shadow(env, E.back, [0.6, 0], { duration: slideDur, fill: "backwards" }));
  const flapAt = slideDur + 160;
  P.push(A(env, E.flap, [{ transform: "perspective(1000px) rotateX(0deg)" }, { transform: "perspective(1000px) rotateX(180deg)" }], { duration: 620, delay: flapAt, easing: "cubic-bezier(.5,0,.3,1)", fill: "backwards" }));
  const t0 = flapAt + 520;
  const er = (E.rot * Math.PI) / 180;
  const recs = [...sc.prints.values()];
  const n = recs.length;
  recs.forEach((rec, i) => {
    const el = rec.el;
    const b = boxOf(el);
    const s0 = Math.min(1, (E.w * 0.66) / b.w, (E.h * 0.8) / b.h);
    const lx = (i - (n - 1) / 2) * E.w * 0.05;
    const world = (x: number, y: number) => ({ x: E.cx + x * Math.cos(er) - y * Math.sin(er), y: E.cy + x * Math.sin(er) + y * Math.cos(er) });
    const p0 = world(lx, E.h * 0.08);
    const p1 = world(lx * 0.6, -E.h * 0.5 - b.h * s0 * 0.14);
    const mid = { x: (p1.x + b.cx) / 2, y: (p1.y + b.cy) / 2 - env.H * 0.04 };
    const j = (env.random() - 0.5) * 8;
    const delay = t0 + i * 330;
    const dur = 1700;
    P.push(
      A(
        env,
        el,
        [
          { transform: T(p0.x - b.cx, p0.y - b.cy, E.rot + j, s0), opacity: 0, easing: "cubic-bezier(.25,.6,.3,1)" },
          { opacity: 1, offset: 0.03 },
          { transform: T(p1.x - b.cx, p1.y - b.cy, E.rot + j * 1.4, s0), offset: 0.3, easing: "cubic-bezier(.4,0,.3,1)" },
          { transform: T(mid.x - b.cx, mid.y - b.cy, b.r, (s0 + 1) / 2 + 0.05), offset: 0.62, easing: "cubic-bezier(.2,.75,.3,1.08)" },
          { transform: T(0, 0, b.r), opacity: 1 },
        ],
        { duration: dur, delay, fill: "backwards" },
      ),
    );
    // in the pocket (between liner and front), then above everything once it has cleared the envelope
    P.push(A(env, el, [{ zIndex: 3 }, { zIndex: 3, offset: 0.3 }, { zIndex: 14, offset: 0.31 }, { zIndex: 14 }], { duration: dur, delay, fill: "backwards" }));
    P.push(...shadow(env, el, [0.2, 0.2, 1, 1, 0], { duration: dur, delay, fill: "backwards" }));
  });
  await Promise.all(P);
}

/** Pair: slid in face down from both sides, then turned over one after the other. */
async function enterPair(env: TrEnv, sc: KbScene): Promise<void> {
  const P: Promise<void>[] = [];
  const recs = [...sc.prints.values()];
  let maxSlide = 0;
  recs.forEach((rec, i) => {
    const b = boxOf(rec.el);
    const side = i % 2 ? 1 : -1;
    const dx = side > 0 ? env.W + b.w - b.cx : -b.w - b.cx;
    const delay = i * 160;
    const dur = Math.round(SP.slow.dur * 0.95);
    maxSlide = Math.max(maxSlide, delay + dur * 0.8);
    P.push(A(env, rec.el, [{ transform: T(dx, env.H * 0.08 * -side, side * 22) }, { transform: T(0, 0, b.r) }], { duration: dur, delay, easing: SP.slow.ease, fill: "backwards" }));
  });
  recs.forEach((rec, i) => {
    const flip = rec.el.querySelector<HTMLElement>(".kb-flip.kb-3d");
    if (!flip) return;
    const delay = maxSlide + 250 + i * 320;
    P.push(
      A(
        env,
        flip,
        [
          { transform: "perspective(1600px) rotateY(180deg) scale(1)" },
          { transform: "perspective(1600px) rotateY(90deg) scale(1.07)", offset: 0.5 },
          { transform: "perspective(1600px) rotateY(0deg) scale(1)" },
        ],
        { duration: 1050, delay, easing: "cubic-bezier(.45,.05,.25,1)", fill: "backwards" },
      ),
    );
    P.push(...shadow(env, rec.el, [0, 1, 1, 0], { duration: 1150, delay, fill: "backwards" }));
  });
  await Promise.all(P);
}

/** Fan: dealt from the bottom edge one by one, with a bouncy spring. */
async function enterDeal(env: TrEnv, sc: KbScene): Promise<void> {
  const P: Promise<void>[] = [];
  const recs = [...sc.prints.values()];
  recs.forEach((rec, i) => {
    const b = boxOf(rec.el);
    const delay = i * 140;
    const dur = Math.round(SP.bouncy.dur * 1.2);
    P.push(A(env, rec.el, [{ transform: T(env.W / 2 - b.cx + (env.random() - 0.5) * 80, env.H + b.h * 0.7 - b.cy, (env.random() - 0.5) * 50) }, { transform: T(0, 0, b.r) }], { duration: dur, delay, easing: SP.bouncy.ease, fill: "backwards" }));
    P.push(...shadow(env, rec.el, [0.8, 0], { duration: 700, delay, fill: "backwards" }));
  });
  await Promise.all(P);
}

/** Pile: slides in from the left as one tidy pile; the loose prints are dropped beside it. */
async function enterPile(env: TrEnv, sc: KbScene): Promise<void> {
  const P: Promise<void>[] = [];
  const top = sc.stack?.rec.el ?? null;
  const pile = [...sc.props, ...(top ? [top] : [])];
  pile.forEach((el, k) => {
    const b = boxOf(el);
    P.push(A(env, el, [{ transform: T(-env.W * 0.45 - b.cx, env.H * 0.05, -14) }, { transform: T(0, 0, b.r) }], { duration: Math.round(SP.slow.dur * 1.1), delay: k * 70, easing: SP.slow.ease, fill: "backwards" }));
  });
  let i = 0;
  for (const rec of sc.prints.values()) if (rec.el !== top) P.push(...drop(env, rec.el, 600 + i++ * 220));
  await Promise.all(P);
}

/** Album: slides up onto the table (the page turns later, during the dwell). */
async function enterAlbum(env: TrEnv, sc: KbScene): Promise<void> {
  const el = sc.props[0]!;
  const b = boxOf(el);
  await Promise.all([
    A(env, el, [{ transform: T((env.random() - 0.5) * 60, env.H + b.h * 0.6 - b.cy, 7) }, { transform: T(0, 0, b.r) }], { duration: Math.round(SP.slow.dur * 1.15), easing: SP.slow.ease, fill: "backwards" }),
    ...shadow(env, el, [0.7, 0], { duration: 1200, fill: "backwards" }),
  ]);
}

async function enterDrops(env: TrEnv, sc: KbScene): Promise<void> {
  const recs = [...sc.prints.values()].sort((a, b) => b.slot.g.w * b.slot.g.h - a.slot.g.w * a.slot.g.h);
  const P: Promise<void>[] = [];
  recs.forEach((r, i) => P.push(...drop(env, r.el, i === 0 ? 0 : 280 + i * 200)));
  await Promise.all(P);
}

/** The scene's own entrance. */
export function enterScene(env: TrEnv, sc: KbScene): Promise<void> {
  switch (sc.kind) {
    case "konvolutt":
      return enterEnvelope(env, sc);
    case "par":
      return [...sc.prints.values()].some((r) => r.el.querySelector(".kb-flip.kb-3d")) ? enterPair(env, sc) : enterDrops(env, sc);
    case "vifte":
      return enterDeal(env, sc);
    case "bunke":
      return enterPile(env, sc);
    case "album":
      return enterAlbum(env, sc);
    default:
      return enterDrops(env, sc);
  }
}

// ------------------------------------------------------------------ exits

let sweepDir = 1;

/** Push the old prints off the table sideways (alternating direction). */
async function exitSweep(env: TrEnv, items: HTMLElement[]): Promise<void> {
  const dir = (sweepDir *= -1);
  const sorted = items.map((el) => ({ el, b: boxOf(el) })).sort((a, b) => (dir < 0 ? a.b.cx - b.b.cx : b.b.cx - a.b.cx));
  await Promise.all(
    sorted.map(({ el, b }, k) => {
      const tx = dir < 0 ? -b.w * 0.8 - 40 - b.cx : env.W + b.w * 0.8 + 40 - b.cx;
      return A(env, el, [{ transform: T(0, 0, b.r) }, { transform: T(tx, (env.random() - 0.5) * 0.12 * env.H, b.r + dir * (6 + env.random() * 10)) }], { duration: 900, delay: k * 70, easing: EZ.push, fill: "forwards" });
    }),
  );
}

/** Pick the old prints up and carry them off the top edge. */
async function exitLift(env: TrEnv, items: HTMLElement[]): Promise<void> {
  await Promise.all(
    items.flatMap((el, k) => {
      const b = boxOf(el);
      const delay = k * 80;
      return [
        A(
          env,
          el,
          [
            { transform: T(0, 0, b.r) },
            { transform: T(0, -10, b.r, 1.05), offset: 0.25 },
            { transform: T((env.random() - 0.5) * 0.16 * env.W, -b.cy - b.h * 0.8 - 40, b.r + (env.random() - 0.5) * 24, 1.08) },
          ],
          { duration: 950, delay, easing: "cubic-bezier(.5,0,.65,.6)", fill: "forwards" },
        ),
        ...shadow(env, el, [0, 1, 1], { duration: 900, delay, fill: "forwards" }),
      ];
    }),
  );
}

/** Tidy the old prints into a pile, then slide the pile off to the left (a chapter is put away). */
async function exitGather(env: TrEnv, items: HTMLElement[]): Promise<void> {
  const gx = env.W * 0.16;
  const gy = env.H * 0.54;
  await Promise.all(
    items.map((el, k) => {
      const b = boxOf(el);
      const s = Math.min(1, (env.H * 0.46) / Math.max(b.h, 1), (env.W * 0.3) / Math.max(b.w, 1));
      const rr = (env.random() - 0.5) * 14;
      return A(
        env,
        el,
        [
          { transform: T(0, 0, b.r), easing: "cubic-bezier(.3,.9,.4,1)" },
          { transform: T(gx - b.cx + (env.random() - 0.5) * 20, gy - b.cy + (env.random() - 0.5) * 16, rr, s), offset: 0.55, easing: EZ.in },
          { transform: T(gx - b.cx, gy - b.cy, rr, s), offset: 0.62, easing: EZ.in },
          { transform: T(-env.W * 0.45 - b.cx, gy + env.H * 0.05 - b.cy, rr - 8, s) },
        ],
        { duration: 1650, delay: k * 50, fill: "forwards" },
      );
    }),
  );
}

/** When the incoming scene starts arriving after an exit began (ms): the table is never bare for long. */
export const ENTER_AFTER: Record<"skuv" | "lyft" | "samle", number> = { skuv: 420, lyft: 480, samle: 650 };

export function exitScene(env: TrEnv, style: "skuv" | "lyft" | "samle", sc: KbScene): Promise<void> {
  const items = sc.items();
  if (style === "skuv") return exitSweep(env, items);
  if (style === "lyft") return exitLift(env, items);
  return exitGather(env, items);
}

/** Old prints that are also in the new scene are picked up and moved to their new places (FLIP). */
export async function trMove(env: TrEnv, old: KbScene, nx: KbScene): Promise<void> {
  const P: Promise<void>[] = [];
  const leaving = old.items().filter((el) => !(el.dataset.id && nx.prints.has(el.dataset.id)));
  P.push(exitLift(env, leaving));
  let k = 0;
  for (const [id, rec] of nx.prints) {
    const o: PrintRec | undefined = old.prints.get(id);
    if (!o) {
      P.push(...drop(env, rec.el, 500 + k++ * 160));
      continue;
    }
    const a = boxOf(o.el);
    const b = boxOf(rec.el);
    o.el.style.visibility = "hidden";
    const s = a.w / Math.max(1, b.w);
    const delay = 120 + k++ * 90;
    rec.el.style.zIndex = String(Math.max(Number(rec.el.style.zIndex) || 0, 8) + k);
    P.push(
      A(
        env,
        rec.el,
        [
          { transform: T(a.cx - b.cx, a.cy - b.cy, a.r, s) },
          { transform: T((a.cx - b.cx) * 0.85, (a.cy - b.cy) * 0.85 - 14, a.r * 0.7, s * 1.06), offset: 0.2 },
          { transform: T(0, 0, b.r) },
        ],
        { duration: 1300, delay, easing: "cubic-bezier(.6,.05,.25,1)", fill: "backwards" },
      ),
    );
    P.push(...shadow(env, rec.el, [0, 1, 0.8, 0], { duration: 1300, delay, fill: "backwards" }));
    const deco = [...rec.el.querySelectorAll(".kb-cap, .kb-tape, .kb-clip, .kb-sticker, .kb-stamp")];
    for (const d of deco) P.push(A(env, d, [{ opacity: 0 }, { opacity: 1 }], { duration: 500, delay: delay + 1100, fill: "backwards" }));
  }
  await Promise.all(P);
}

/** motion "ingen" (and fallback): the new table fades in over the old one, which lets go only then. */
export async function trCrossfade(env: TrEnv, old: KbScene | null, nx: KbScene): Promise<void> {
  if (!old) {
    await A(env, nx.el, [{ opacity: 0 }, { opacity: 1 }], { duration: 500, easing: "ease-out", fill: "backwards", essential: true });
    return;
  }
  await Promise.all([
    A(env, nx.el, [{ opacity: 0 }, { opacity: 1 }], { duration: 480, easing: "cubic-bezier(.2,.7,.3,1)", fill: "backwards", essential: true }),
    A(env, old.el, [{ opacity: 1 }, { opacity: 1, offset: 0.55 }, { opacity: 0 }], { duration: 640, easing: "ease-in", fill: "forwards", essential: true }),
  ]);
}

export async function exitAll(env: TrEnv, sc: KbScene): Promise<void> {
  await exitLift(env, sc.items());
}

// ------------------------------------------------------------------ ambient (during the dwell)

/**
 * Album page turns during the dwell: one 3D leaf around the spine, shaded on both faces, with a shadow on
 * the page below. WAAPI in the theme layer, so the director pauses it with everything else.
 */
export function scheduleTurns(sc: KbScene, dwellMs: number, motion: "full" | "redusert" | "ingen"): void {
  const a = sc.album;
  if (!a || a.at >= a.turns) return;
  const remaining = a.turns - a.at;
  const D = motion === "full" ? 1700 : motion === "redusert" ? 900 : 1;
  for (let j = 0; j < remaining; j++) {
    const k = a.at + j;
    const leaf = a.leaves[k];
    if (!leaf) continue;
    const delay = Math.max(1800 + j * 2600, (dwellMs * (j + 1)) / (remaining + 1) - D / 2);
    const E = "cubic-bezier(.5,.05,.25,1)";
    const spread = a.layout.spread;
    const anims: Animation[] = [];
    if (motion === "ingen") {
      anims.push(leaf.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 400, delay, fill: "forwards" }));
    } else {
      anims.push(leaf.animate([{ transform: "rotateY(0deg)" }, { transform: "rotateY(-180deg)" }], { duration: D, delay, easing: E, fill: "forwards" }));
      if (!spread) anims.push(leaf.animate([{ opacity: 1 }, { opacity: 1, offset: 0.62 }, { opacity: 0 }], { duration: D, delay, fill: "forwards" }));
      const sf = leaf.querySelector<HTMLElement>(".kb-lf .kb-shade");
      const sb = leaf.querySelector<HTMLElement>(".kb-lb .kb-shade");
      if (sf) anims.push(sf.animate([{ opacity: 0 }, { opacity: 0.85, offset: 0.5 }, { opacity: 0.85 }], { duration: D, delay, easing: E }));
      if (sb) anims.push(sb.animate([{ opacity: 0.75 }, { opacity: 0.75, offset: 0.5 }, { opacity: 0 }], { duration: D, delay, easing: E }));
      const under = (a.leaves[k + 1]?.querySelector<HTMLElement>(".kb-lf .kb-shade") ?? sc.el.querySelector<HTMLElement>(".kb-shade.kb-under")) || null;
      if (under) anims.push(under.animate([{ opacity: 0 }, { opacity: 0.9, offset: 0.35 }, { opacity: 0 }], { duration: D, delay, easing: E }));
    }
    anims.push(leaf.animate([{ zIndex: 40 + k }, { zIndex: 40 + k }], { duration: D, delay, fill: "forwards" }));
    const main = anims[0]!;
    sc.moves.push(main);
    main.finished.then(
      () => {
        leaf.style.transform = "rotateY(-180deg)";
        leaf.style.zIndex = String(40 + k);
        if (!spread || motion === "ingen") leaf.style.visibility = "hidden";
        for (const x of anims) x.cancel();
        if (sc.album) {
          sc.album.at = Math.max(sc.album.at, k + 1);
          applyAlbumVisibility(sc);
        }
      },
      () => {},
    );
    sc.ambient.push(...anims);
  }
}

/** The pile's top print lifts and turns over to the photo on its back, once, during the dwell. */
export function scheduleStackTurn(sc: KbScene, dwellMs: number, motion: "full" | "redusert" | "ingen", settle: () => void): void {
  const st = sc.stack;
  if (!st || st.turned) return;
  const el = st.rec.el;
  const flip = el.querySelector<HTMLElement>(".kb-flip.kb-3d");
  if (!flip) return;
  const delay = Math.max(1600, dwellMs * 0.38 - 500);
  const anims: Animation[] = [];
  if (motion === "ingen") {
    anims.push(flip.animate([{ opacity: 1 }, { opacity: 1 }], { duration: 1, delay }));
  } else {
    const D = motion === "full" ? 1150 : 700;
    anims.push(
      flip.animate(
        [
          { transform: "perspective(1600px) rotateY(0deg) scale(1)" },
          { transform: "perspective(1600px) rotateY(-90deg) scale(1.07) translateY(-6px)", offset: 0.5 },
          { transform: "perspective(1600px) rotateY(-180deg) scale(1)" },
        ],
        { duration: D, delay, easing: "cubic-bezier(.45,.05,.25,1)", fill: "forwards" },
      ),
    );
    const L = lift(el);
    const S = sh(el);
    if (L) anims.push(L.animate([{ opacity: 0 }, { opacity: 1, offset: 0.3 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }], { duration: D + 120, delay }));
    if (S) anims.push(S.animate([{ opacity: 1 }, { opacity: 0.3, offset: 0.3 }, { opacity: 0.3, offset: 0.7 }, { opacity: 1 }], { duration: D + 120, delay }));
  }
  sc.moves.push(anims[0]!);
  anims[0]!.finished.then(
    () => {
      for (const x of anims) x.cancel();
      settle();
    },
    () => {},
  );
  sc.ambient.push(...anims);
}
