import type { AnimateOptions, EngineServices } from "@frame/theme-api";
import { dims } from "./geometry.js";
import type { GvScene, PrintRec } from "./scene.js";

export type TransitionName = "omheng" | "lyssveip" | "blekk" | "krossfade" | "heng" | "cut";
export const TRANSITIONS: TransitionName[] = ["omheng", "lyssveip", "blekk", "krossfade"];

export const EASE = "cubic-bezier(.65,.02,.23,1)";
export const EASE_OUT = "cubic-bezier(.16,.84,.3,1)";

export interface TrEnv {
  engine: EngineServices;
  root: HTMLElement;
  sweep: HTMLElement;
  signal: AbortSignal;
  W: number;
  H: number;
  /** Ink colours (paper tinted by the incoming chapter). */
  inkColors: [number, number, number][];
  /** Chapter title card shown on the wet paper during "blekk" (z-index above the effect canvas). */
  card: HTMLElement | null;
}

/** animate() that collapses to the end state once the transition has been aborted. */
function A(env: TrEnv, el: Element, kf: Keyframe[], o: AnimateOptions): Promise<void> {
  if (env.signal.aborted) o = { ...o, duration: 0, delay: 0 };
  return env.engine.animate(el, kf, o);
}

const rot = (r: number) => (r ? ` rotate(${r}deg)` : "");
const rotOnly = (r: number) => (r ? `rotate(${r}deg)` : "none");

/** First hang on an empty wall: prints are hung one by one, text settles last. */
export async function trHang(env: TrEnv, nx: GvScene): Promise<void> {
  const P: Promise<void>[] = [];
  let i = 0;
  for (const { el, it } of nx.prints.values()) {
    const delay = 250 + i++ * 120;
    P.push(
      A(env, el, [{ opacity: 0, transform: `translateY(-22px) scale(1.03)${rot(it.rot)}` }, { opacity: 1, offset: 0.4 }, { opacity: 1, transform: rotOnly(it.rot) }], {
        duration: 1100,
        delay,
        easing: EASE_OUT,
        fill: "backwards",
      }),
    );
    P.push(A(env, el.querySelector(".gv-lift")!, [{ opacity: 1 }, { opacity: 0 }], { duration: 1100, delay, easing: "ease-out", fill: "backwards" }));
  }
  nx.texts.forEach((t, k) =>
    P.push(A(env, t, [{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], { duration: 900, delay: 150 + k * 110, easing: EASE_OUT, fill: "backwards", essential: true })),
  );
  await Promise.all(P);
}

/**
 * Krossfade (motion "ingen", and fallback): the new hang fades in over the old one, which stays at full
 * strength until the new one is mostly there and only then lets go — never two half-transparent hangs
 * over a bright bare wall.
 */
export async function trCrossfade(env: TrEnv, old: GvScene | null, nx: GvScene): Promise<void> {
  if (!old) {
    await A(env, nx.el, [{ opacity: 0 }, { opacity: 1 }], { duration: 560, easing: "ease-out", fill: "backwards", essential: true });
    return;
  }
  nx.el.style.zIndex = "1";
  // the old hang's words leave at once: text over text is the one double exposure that reads as a fault
  for (const t of [...old.texts, ...(old.cue ? [old.cue] : [])]) void A(env, t, [{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: "forwards", essential: true });
  // the new hang's words arrive once the old prints have gone (no label over a leaving print)
  const T = nx.texts.map((t) => A(env, t, [{ opacity: 0 }, { opacity: 1 }], { duration: 320, delay: 440, easing: "ease-out", fill: "backwards", essential: true }));
  await Promise.all([
    ...T,
    A(env, nx.el, [{ opacity: 0 }, { opacity: 1 }], { duration: 480, easing: "cubic-bezier(.2,.7,.3,1)", fill: "backwards", essential: true }),
    A(env, old.el, [{ opacity: 1 }, { opacity: 1, offset: 0.55 }, { opacity: 0 }], { duration: 640, easing: "ease-in", fill: "forwards", essential: true }),
  ]);
  nx.el.style.zIndex = "";
}

/**
 * Omheng (re-hang, FLIP): prints that exist in both scenes are lifted and carried to their new
 * places; leaving prints are lifted off; new ones are hung. Only transform/opacity animate.
 */
export async function trRehang(env: TrEnv, old: GvScene, nx: GvScene): Promise<void> {
  const P: Promise<void>[] = [];
  old.texts.forEach((t) => P.push(A(env, t, [{ opacity: 1 }, { opacity: 0 }], { duration: 380, easing: "ease-in", fill: "forwards" })));
  if (old.cue) P.push(A(env, old.cue, [{ opacity: 1 }, { opacity: 0 }], { duration: 300, fill: "forwards" }));
  // the pan layer has moved, so measure where the old prints actually are
  const oldPanX = old.pan ? panOffset(old) : 0;
  let si = 0;
  let ni = 0;
  let oi = 0;
  for (const [id, { el, it }] of nx.prints) {
    const o = old.prints.get(id);
    if (o) {
      const fi = o.it;
      const s = fi.S / it.S;
      const dx = fi.cx + oldPanX - it.cx;
      const dy = fi.cy - it.cy;
      o.el.style.visibility = "hidden";
      el.style.zIndex = String(20 - si);
      const delay = 120 + si * 80;
      si++;
      P.push(
        A(
          env,
          el,
          [
            { transform: `translate(${dx}px,${dy}px) scale(${s})${rot(fi.rot)}` },
            { transform: `translate(${dx * 0.9}px,${dy * 0.9 - 10}px) scale(${s * 1.015 + 0.01})${rot(fi.rot * 0.8)}`, offset: 0.12 },
            { transform: `translate(0,0) scale(1)${rot(it.rot)}` },
          ],
          { duration: 1450, delay, easing: EASE, fill: "backwards" },
        ),
      );
      P.push(
        A(env, el.querySelector(".gv-lift")!, [{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 0.8, offset: 0.7 }, { opacity: 0 }], {
          duration: 1450,
          delay,
          easing: "ease-in-out",
          fill: "backwards",
        }),
      );
      // the gallery light comes up on the print once it hangs in its new place
      P.push(A(env, el.querySelector(".gv-glow")!, [{ opacity: 0.2 }, { opacity: 1 }], { duration: 1200, delay: delay + 600, fill: "backwards" }));
      el.querySelectorAll(".gv-ins, .gv-badge").forEach((x) =>
        P.push(A(env, x, [{ opacity: 0 }, { opacity: 1 }], { duration: 600, delay: delay + 1100, fill: "backwards" })),
      );
    } else {
      // arrive while the leaving prints are still lifting off: the wall is never empty for more than a beat
      const delay = 380 + ni++ * 110;
      P.push(
        A(env, el, [{ opacity: 0, transform: `translateY(-22px) scale(1.035)${rot(it.rot)}` }, { opacity: 1, offset: 0.45 }, { opacity: 1, transform: rotOnly(it.rot) }], {
          duration: 1050,
          delay,
          easing: EASE_OUT,
          fill: "backwards",
        }),
      );
      P.push(A(env, el.querySelector(".gv-lift")!, [{ opacity: 1 }, { opacity: 0 }], { duration: 1050, delay, easing: "ease-out", fill: "backwards" }));
    }
  }
  for (const [id, { el, it }] of old.prints) {
    if (nx.prints.has(id)) continue;
    const d = oi++ * 60;
    P.push(
      A(env, el, [{ opacity: 1, transform: rotOnly(it.rot) }, { opacity: 1, transform: `translateY(-8px) scale(1.012)${rot(it.rot)}`, offset: 0.3 }, { opacity: 0, transform: `translateY(-26px) scale(.99)${rot(it.rot)}` }], {
        duration: 700,
        delay: d,
        easing: "cubic-bezier(.5,0,.75,0)",
        fill: "forwards",
      }),
    );
    P.push(A(env, el.querySelector(".gv-lift")!, [{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: d, fill: "forwards" }));
  }
  nx.texts.forEach((t, i) =>
    P.push(A(env, t, [{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], { duration: 800, delay: 1150 + i * 120, easing: EASE_OUT, fill: "backwards" })),
  );
  await Promise.all(P);
}

function panOffset(sc: GvScene): number {
  if (!sc.pan) return 0;
  const m = new DOMMatrixReadOnly(getComputedStyle(sc.pan).transform === "none" ? undefined : getComputedStyle(sc.pan).transform);
  return m.m41;
}

/**
 * Lyssveip: a soft band of gallery light crosses the wall; old prints fade as the light reaches them
 * and new ones arrive in its wake — never on top of something that has not left yet.
 */
export async function trSweep(env: TrEnv, old: GvScene, nx: GvScene): Promise<void> {
  const D = 2100;
  const W = env.W;
  const bw = W * 0.46;
  const P: Promise<void>[] = [];
  env.sweep.style.width = `${bw}px`;
  P.push(
    A(env, env.sweep, [{ transform: `translateX(${-bw * 1.2}px) rotate(9deg)`, opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.85 }, { transform: `translateX(${W + bw * 0.3}px) rotate(9deg)`, opacity: 0 }], {
      duration: D,
      easing: "linear",
    }),
  );
  const at = (x: number) => Math.max(0, Math.min(1, (x + bw * 0.7) / (W + bw * 1.1))) * D;
  const rootBox = env.root.getBoundingClientRect();
  const rect = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { left: r.left - rootBox.left, right: r.right - rootBox.left, top: r.top, bottom: r.bottom, width: r.width };
  };
  const hit = (a: ReturnType<typeof rect>, b: ReturnType<typeof rect>) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const gone: Array<{ r: ReturnType<typeof rect>; end: number }> = [];
  for (const { el, it } of old.prints.values()) {
    const r = rect(el);
    const d = Math.max(0, at(r.left + r.width * 0.3) - 300);
    gone.push({ r, end: d + 520 });
    P.push(A(env, el, [{ opacity: 1, transform: rotOnly(it.rot) }, { opacity: 0, transform: `translateX(10px)${rot(it.rot)}` }], { duration: 520, delay: d, easing: "ease-in", fill: "forwards" }));
  }
  for (const t of [...old.texts, ...(old.cue ? [old.cue] : [])]) {
    const r = rect(t);
    const d = Math.max(0, at(r.left) - 350);
    gone.push({ r, end: d + 420 });
    P.push(A(env, t, [{ opacity: 1 }, { opacity: 0 }], { duration: 420, delay: d, fill: "forwards" }));
  }
  const items = [...nx.prints.values()].map((x) => ({ el: x.el, r: x.it.rot, text: false })).concat(nx.texts.map((t) => ({ el: t, r: 0, text: true })));
  for (const { el, r: rr, text } of items) {
    const r = rect(el);
    let delay = at(r.left + r.width * 0.3) + 40;
    for (const g of gone) if (hit(r, g.r)) delay = Math.max(delay, g.end - 60);
    P.push(A(env, el, [{ opacity: 0, transform: `translateX(-14px)${rot(rr)}` }, { opacity: 1, transform: rotOnly(rr) }], { duration: text ? 800 : 950, delay, easing: EASE_OUT, fill: "backwards" }));
  }
  await Promise.all(P);
}

/**
 * Ink/paper wash (one WebGL pass each way). Edges soak first. The wet front carries the pigment — a
 * darker, granulating band with a crisp tide line — and leaves clean, fibred paper behind it, so the
 * wash reads as ink on paper rather than a dimmed screen. u_color0/1 = paper, u_color2 = pigment.
 */
function inkShader(reveal: boolean): string {
  return `
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),u.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),u.x),u.y);}
float fbm(vec2 p){float s=0.,a=.5;for(int i=0;i<4;i++){s+=a*n(p);p=p*2.03+17.1;a*=.5;}return s;}
float ease(float t){return t*t*(3.-2.*t);}
void main(){
  float ar=u_res.x/u_res.y; vec2 q=vec2(v_uv.x*ar,v_uv.y);
  float f=fbm(q*2.2+u_seed), f2=fbm(q*10.+u_seed*1.7);
  vec2 c=(v_uv-vec2(.5,.5))*vec2(ar,1.);
  float d=length(c)/(.5*length(vec2(ar,1.)));
  float field=mix(f*1.1-.05,${reveal ? "d" : "1.-d"},.55)*.86+f2*.14;
  float P=ease(u_t);
  float x=P*1.25-.12-field;
  ${reveal ? "x=-x;" : ""}
  float a=smoothstep(-.006,.012,x);
  // wet front: pigment pools just inside the edge and dries towards clean paper further in
  float band=1.-smoothstep(.0,.15,x);
  float tide=smoothstep(-.004,.006,x)*(1.-smoothstep(.008,.03,x));
  float gran=fbm(q*34.+u_seed*3.1);
  float fib=n(vec2(q.x*150.,q.y*16.)+u_seed)*.5+n(vec2(q.x*18.,q.y*140.)+u_seed*2.3)*.5;
  vec3 paper=mix(u_color0,u_color1,smoothstep(.25,.85,f)*.7);
  vec3 pig=u_color2;
  // mockup: the wall's own paper with a faint darker tide mark at the wet edge (no heavy pigment band)
  vec3 col=mix(paper,pig,band*(.1+.16*smoothstep(.35,.75,gran)));
  col=mix(col,pig,tide*.32);
  col*=.982+.036*fib;
  col+=(h(v_uv*u_res+u_seed)-.5)*.024;
  gl_FragColor=vec4(col*a,a);
}`;
}
export const INK_COVER = inkShader(false);
export const INK_REVEAL = inkShader(true);
/** Effect backing-store scale (relative to the engine default): the wash is soft, a third of the pixels is plenty. */
export const INK_RES = 0.6;

/**
 * Blekk (chapter boundary): the old hang is lifted off first, so the wash only ever covers bare wall;
 * the paper soaks over the wall from the edges, withdraws from the centre, and only then are the new
 * prints hung. Faces are never half-covered.
 */
export async function trInk(env: TrEnv, old: GvScene | null, nx: GvScene, swap: () => void): Promise<void> {
  try {
    await trInkInner(env, old, nx, swap);
  } finally {
    // never leave the new scene hidden (abort, early return or exception mid-wash)
    nx.el.style.visibility = "";
    for (const { el } of nx.prints.values()) if (el.style.opacity === "0") el.style.opacity = "";
    for (const t of nx.texts) if (t.style.opacity === "0") t.style.opacity = "";
  }
}

async function trInkInner(env: TrEnv, old: GvScene | null, nx: GvScene, swap: () => void): Promise<void> {
  const fx = env.engine.effects;
  nx.el.style.visibility = "hidden";
  let lifted: Promise<unknown> = Promise.resolve();
  if (old) {
    const P: Promise<void>[] = [];
    let i = 0;
    for (const { el, it } of old.prints.values()) {
      P.push(A(env, el, [{ opacity: 1, transform: rotOnly(it.rot) }, { opacity: 0, transform: `translateY(-18px) scale(.985)${rot(it.rot)}` }], { duration: 520, delay: i++ * 45, easing: "cubic-bezier(.5,0,.75,0)", fill: "forwards" }));
    }
    for (const t of [...old.texts, ...(old.cue ? [old.cue] : [])]) P.push(A(env, t, [{ opacity: 1 }, { opacity: 0 }], { duration: 420, fill: "forwards" }));
    lifted = Promise.all(P);
    // the paper starts soaking in from the edges while the prints are still lifting off, so the bare wall
    // is never on show on its own (it reads as a failed load)
    if (fx && !env.signal.aborted) await Promise.race([lifted, sleep(env, 300)]);
    else await lifted;
  }
  const seed = env.engine.random() * 40;
  if (fx && !env.signal.aborted) {
    // the chapter's title is printed on the paper once it has soaked in: on a clean field, never over
    // a half-covered wall (the cover and the card are two distinct beats)
    let cardIn: Promise<void> | null = null;
    const showCard = () => {
      if (cardIn || !env.card || !old) return;
      env.root.classList.add("gv-carding");
      env.card.hidden = false;
      cardIn = A(env, env.card, [{ opacity: 0, transform: "translateY(12px)" }, { opacity: 1, transform: "none" }], { duration: 600, easing: EASE_OUT, fill: "backwards" });
    };
    if (old) await Promise.all([fx.run({ fragment: INK_COVER, durationMs: 850, colors: env.inkColors, seed, resolution: INK_RES, hold: true, onFrame: (t) => t >= 0.9 && showCard() }, env.signal), lifted]);
    swap();
    showCard();
    if (cardIn) {
      await cardIn;
      await A(env, env.card!, [{ opacity: 1 }, { opacity: 1 }], { duration: 750 });
      // the title leaves the paper before it starts to withdraw, so it never straddles a print and the wall
      const c = env.card!;
      await A(env, c, [{ opacity: 1 }, { opacity: 0, transform: "translateY(-8px)" }], { duration: 380, easing: "ease-in", fill: "forwards" });
      env.root.classList.remove("gv-carding");
      c.hidden = true;
      for (const a of c.getAnimations()) a.cancel();
    }
    // prints wait until the paper has withdrawn; texts come with the first print
    for (const { el } of nx.prints.values()) el.style.opacity = "0";
    for (const t of nx.texts) t.style.opacity = "0";
    nx.el.style.visibility = "";
    const T: Promise<void>[] = [];
    let textsShown = false;
    const showTexts = () => {
      if (textsShown) return;
      textsShown = true;
      nx.texts.forEach((t, k) => {
        t.style.opacity = "";
        T.push(A(env, t, [{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], { duration: 800, delay: 150 + k * 110, easing: EASE_OUT, fill: "backwards" }));
      });
    };
    // each print is hung the moment the withdrawing paper has cleared all of it (following the effect's
    // real progress, so a slow GPU never shows a face under the wash)
    const pending = [...nx.prints.values()].map((r) => ({ r, t: revealAt(env, r), done: false }));
    const H: Promise<void>[] = [];
    let k = 0;
    const hang = (p: (typeof pending)[number]) => {
      p.done = true;
      p.r.el.style.opacity = "";
      showTexts();
      H.push(hangPrint(env, p.r, (k++ % 3) * 70));
    };
    await fx.run(
      {
        fragment: INK_REVEAL,
        durationMs: 1000,
        colors: env.inkColors,
        seed: seed + 7.3,
        resolution: INK_RES,
        onFrame: (t) => pending.forEach((p) => !p.done && t >= p.t && hang(p)),
      },
      env.signal,
    );
    pending.forEach((p) => !p.done && hang(p));
    showTexts();
    await Promise.all([...T, ...H]);
  } else {
    swap();
    nx.el.style.visibility = "";
    await trHang(env, nx);
  }
}

function sleep(env: TrEnv, ms: number): Promise<void> {
  return new Promise((r) => {
    if (env.signal.aborted) return r();
    const t = setTimeout(r, ms);
    env.signal.addEventListener("abort", () => (clearTimeout(t), r()), { once: true });
  });
}

/** u_t at which INK_REVEAL has fully cleared a print (conservative bound of the shader's field). */
export function revealAt(env: { W: number; H: number }, r: PrintRec): number {
  const d = dims(r.photo, r.it.S);
  const ar = env.W / env.H;
  const norm = 0.5 * Math.hypot(ar, 1);
  let dmax = 0;
  for (const [x, y] of [
    [r.it.cx - d.w / 2, r.it.cy - d.h / 2],
    [r.it.cx + d.w / 2, r.it.cy - d.h / 2],
    [r.it.cx - d.w / 2, r.it.cy + d.h / 2],
    [r.it.cx + d.w / 2, r.it.cy + d.h / 2],
  ] as const) {
    dmax = Math.max(dmax, Math.hypot((x / env.W - 0.5) * ar, y / env.H - 0.5) / norm);
  }
  // field ≤ 0.529 + 0.473·d; clear when P·1.25 − 0.12 − field ≥ 0.03
  const P = Math.min(1, (0.529 + 0.473 * dmax + 0.15) / 1.25 + 0.02);
  const ease = (t: number) => t * t * (3 - 2 * t);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (ease(mid) < P) lo = mid;
    else hi = mid;
  }
  return hi;
}

function hangPrint(env: TrEnv, r: PrintRec, delay: number): Promise<void> {
  const { el, it } = r;
  return Promise.all([
    A(env, el, [{ opacity: 0, transform: `translateY(-20px) scale(1.03)${rot(it.rot)}` }, { opacity: 1, offset: 0.4 }, { opacity: 1, transform: rotOnly(it.rot) }], { duration: 1000, delay, easing: EASE_OUT, fill: "backwards" }),
    A(env, el.querySelector(".gv-lift")!, [{ opacity: 1 }, { opacity: 0 }], { duration: 1000, delay, easing: "ease-out", fill: "backwards" }),
  ]).then(() => undefined);
}

async function trHangPrints(env: TrEnv, nx: GvScene): Promise<void> {
  const P: Promise<void>[] = [];
  let i = 0;
  for (const { el, it } of nx.prints.values()) {
    const delay = i++ * 110;
    P.push(A(env, el, [{ opacity: 0, transform: `translateY(-20px) scale(1.03)${rot(it.rot)}` }, { opacity: 1, offset: 0.4 }, { opacity: 1, transform: rotOnly(it.rot) }], { duration: 1000, delay, easing: EASE_OUT, fill: "backwards" }));
    P.push(A(env, el.querySelector(".gv-lift")!, [{ opacity: 1 }, { opacity: 0 }], { duration: 1000, delay, easing: "ease-out", fill: "backwards" }));
  }
  await Promise.all(P);
}
