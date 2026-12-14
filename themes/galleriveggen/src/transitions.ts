import type { AnimateOptions, EngineServices } from "@frame/theme-api";
import type { GvScene } from "./scene.js";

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
 * Krossfade (motion "ingen", and fallback): a dip through the bare wall rather than a double exposure —
 * prints at different places would otherwise ghost over each other.
 */
export async function trCrossfade(env: TrEnv, old: GvScene | null, nx: GvScene): Promise<void> {
  if (old) await A(env, old.el, [{ opacity: 1 }, { opacity: 0 }], { duration: 420, easing: "ease-in", fill: "forwards", essential: true });
  await A(env, nx.el, [{ opacity: 0 }, { opacity: 1 }], { duration: 560, easing: "ease-out", fill: "backwards", essential: true });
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
      el.querySelectorAll(".gv-ins, .gv-badge").forEach((x) =>
        P.push(A(env, x, [{ opacity: 0 }, { opacity: 1 }], { duration: 600, delay: delay + 1100, fill: "backwards" })),
      );
    } else {
      const delay = 700 + ni++ * 110;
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

/** Ink/paper wash (one WebGL pass each way). Edges soak first; the wet edge carries a faint tide line. */
export const INK_COVER = `
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),u.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),u.x),u.y);}
float fbm(vec2 p){float s=0.,a=.5;for(int i=0;i<5;i++){s+=a*n(p);p=p*2.03+17.1;a*=.5;}return s;}
float ease(float t){return t<.5?4.*t*t*t:1.-pow(-2.*t+2.,3.)/2.;}
void main(){
  float ar=u_res.x/u_res.y; vec2 q=vec2(v_uv.x*ar,v_uv.y);
  float f=fbm(q*2.2+u_seed), f2=fbm(q*10.+u_seed*1.7);
  vec2 c=(v_uv-vec2(.5,.5))*vec2(ar,1.);
  float d=length(c)/(.5*length(vec2(ar,1.)));
  float field=mix(f*1.1-.05,1.-d,.55)*.86+f2*.14;
  float P=ease(u_t);
  float x=P*1.25-.12-field;
  float a=smoothstep(-.012,.03,x);
  float edge=smoothstep(-.02,0.,x)*(1.-smoothstep(0.,.08,x));
  float r=length((v_uv-vec2(.5,.62))/vec2(1.1,.9));
  vec3 col=r<.5?mix(u_color0,u_color1,r/.5):mix(u_color1,u_color2,clamp((r-.5)/.5,0.,1.));
  float gran=fbm(q*38.+u_seed*3.1);
  col=mix(col,col*.9,smoothstep(.45,.8,gran)*.5);
  col+=(h(v_uv*u_res+u_seed)-.5)*.025; col*=1.-edge*.22;
  gl_FragColor=vec4(col*a,a);
}`;

export const INK_REVEAL = INK_COVER.replace("float field=mix(f*1.1-.05,1.-d,.55)", "float field=mix(f*1.1-.05,d,.55)").replace(
  "gl_FragColor=vec4(col*a,a);",
  "a=1.-a; gl_FragColor=vec4(col*a,a);",
);

/**
 * Blekk (chapter boundary): the old hang is lifted off first, so the wash only ever covers bare wall;
 * the paper soaks over the wall from the edges, withdraws from the centre, and only then are the new
 * prints hung. Faces are never half-covered.
 */
export async function trInk(env: TrEnv, old: GvScene | null, nx: GvScene, swap: () => void): Promise<void> {
  const fx = env.engine.effects;
  nx.el.style.visibility = "hidden";
  if (old) {
    const P: Promise<void>[] = [];
    let i = 0;
    for (const { el, it } of old.prints.values()) {
      P.push(A(env, el, [{ opacity: 1, transform: rotOnly(it.rot) }, { opacity: 0, transform: `translateY(-18px) scale(.985)${rot(it.rot)}` }], { duration: 520, delay: i++ * 45, easing: "cubic-bezier(.5,0,.75,0)", fill: "forwards" }));
    }
    for (const t of [...old.texts, ...(old.cue ? [old.cue] : [])]) P.push(A(env, t, [{ opacity: 1 }, { opacity: 0 }], { duration: 420, fill: "forwards" }));
    await Promise.all(P);
  }
  const seed = env.engine.random() * 40;
  if (fx && !env.signal.aborted) {
    if (old) await fx.run({ fragment: INK_COVER, durationMs: 800, colors: env.inkColors, seed }, env.signal);
    swap();
    // texts are revealed together with the wall; prints wait until the paper has withdrawn
    for (const { el } of nx.prints.values()) el.style.opacity = "0";
    nx.el.style.visibility = "";
    const T: Promise<void>[] = nx.texts.map((t, k) =>
      A(env, t, [{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], { duration: 800, delay: 150 + k * 110, easing: EASE_OUT, fill: "backwards" }),
    );
    await fx.run({ fragment: INK_REVEAL, durationMs: 950, colors: env.inkColors, seed: seed + 7.3 }, env.signal);
    for (const { el } of nx.prints.values()) el.style.opacity = "";
    await Promise.all([...T, trHangPrints(env, nx)]);
  } else {
    swap();
    nx.el.style.visibility = "";
    await trHang(env, nx);
  }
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
