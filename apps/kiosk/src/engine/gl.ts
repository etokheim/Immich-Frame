import type { FramePhoto, MotionLevel } from "@frame/shared";
import type { GLAmbient, GLFrame, GLPlayOptions, GLRect, GLStage, GLTile, GLTransitionSpec } from "@frame/theme-api";
import { LRU } from "./util.js";

/**
 * GL render backend (decision 0007). One WebGL canvas (the stage's `.k-fx`, shared with the DOM backend's
 * effect overlay) placed under the theme layer while a `backend: "gl"` theme is active. Tiles are textured
 * quads; transitions render both frames into offscreen targets and composite them in the theme's shader.
 *
 * Budget (decision 0006): backing store ≤ 1.5 × CSS px and ≤ 1.6 MP; textures ≤ 1440 px, no mipmaps,
 * CLAMP_TO_EDGE + LINEAR (non-power-of-two is fine in WebGL1 that way); a small texture LRU; no rAF while
 * nothing moves, while the director is paused, while the page is hidden or the context is lost.
 */

export const MAX_TEXTURE_PX = 1440;
const MAX_BACKING_PX = 1.6e6;
const MAX_DPR = 1.5;
const SLOW_FPS = 24;

export interface GLHostDeps {
  /** Decoded master image from the engine's image LRU. */
  decoded(photo: FramePhoto): Promise<HTMLImageElement>;
  motion(): MotionLevel;
  /** Called with true when the context is lost (themes fall back to DOM) and false when restored. */
  onLost?(lost: boolean): void;
  /** Global tile brightness (evening dim of photos, decision 0019); default 1. */
  brightness?(): number;
  textureCacheSize?: number;
}

export interface GLHost extends GLStage {
  /** False while the context is lost. */
  readonly available: boolean;
  /** Canvas placed under the theme layer and shown (a gl theme became active). */
  activate(): void;
  /** Stop drawing, hide the canvas, free offscreen targets and textures (a dom theme took over). */
  deactivate(): void;
  setPaused(paused: boolean): void;
  setFrozen(frozen: boolean): void;
  /** Redraw what is on screen (e.g. the evening brightness changed while nothing moves). */
  refresh(): void;
  /** Harness: progress (0..1) of the current/last transition and the number started. */
  readonly progress: number;
  readonly runs: number;
  readonly running: boolean;
  readonly probeFps: number | null;
  readonly textures: number;
  /** Harness/tests: lose and restore the context (WEBGL_lose_context). */
  simulateContextLoss(restoreAfterMs?: number): boolean;
  dispose(): void;
}

// ------------------------------------------------------------------ shaders (GLSL ES 1.0: WebGL1 + WebGL2)

const PREC = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
`;

/** Quad vertex shader in CSS px with top-left origin. */
const VS_RECT = `attribute vec2 a_pos;
uniform vec4 u_rect;
uniform vec2 u_view;
varying vec2 v_local;
varying vec2 v_screen;
void main(){
  vec2 p=u_rect.xy+a_pos*u_rect.zw;
  v_local=a_pos*u_rect.zw;
  v_screen=p/u_view;
  vec2 c=v_screen*2.0-1.0;
  gl_Position=vec4(c.x,-c.y,0.0,1.0);
}`;

const VS_FULL = `attribute vec2 a_pos;varying vec2 v_uv;void main(){v_uv=a_pos;gl_Position=vec4(a_pos*2.0-1.0,0.0,1.0);}`;

const FS_COMMON = `${PREC}varying vec2 v_local;
varying vec2 v_screen;
uniform float u_time;
uniform float u_grain;
uniform float u_vig;
uniform float u_grade;
uniform float u_px;
float hash12(vec2 p){vec3 p3=fract(vec3(p.xyx)*.1031);p3+=dot(p3,p3.yzx+33.33);return fract((p3.x+p3.y)*p3.z);}
float sdR(vec2 p,vec2 b,float r){vec2 q=abs(p)-b+r;return length(max(q,0.0))+min(max(q.x,q.y),0.0)-r;}
vec3 finish(vec3 c){
  if(u_grade>0.0){c=mix(c,c*c*(3.0-2.0*c),0.22*u_grade);c=mix(c,c*vec3(1.025,1.0,0.965)+vec3(0.010,0.008,0.012),u_grade);}
  vec2 q=v_screen-0.5;c*=1.0-u_vig*smoothstep(0.18,0.85,dot(q,q)*2.2);
  float g=hash12(gl_FragCoord.xy+floor(u_time*24.0)*vec2(37.0,17.0))-0.5;
  float l=dot(c,vec3(.299,.587,.114));
  return c+g*u_grain*(0.55+1.6*l*(1.0-l));
}
`;

const FS_TILE = `${FS_COMMON}uniform sampler2D u_tex;
uniform sampler2D u_tex2;
uniform vec4 u_uv;
uniform vec4 u_uv2;
uniform vec2 u_size;
uniform float u_mix;
uniform float u_radius;
uniform float u_opacity;
uniform float u_bright;
uniform float u_inner;
void main(){
  vec2 t=clamp(v_local/u_size,0.0,1.0);
  float a=1.0;
  if(u_radius>0.0){float d=sdR(v_local-u_size*0.5,u_size*0.5,u_radius);a=clamp(0.5-d*u_px,0.0,1.0);}
  vec3 c=texture2D(u_tex,u_uv.xy+t*u_uv.zw).rgb;
  if(u_mix>0.002){c=mix(c,texture2D(u_tex2,u_uv2.xy+t*u_uv2.zw).rgb,u_mix);}
  vec2 q=t-0.5;c*=u_bright*(1.0-dot(q,q)*u_inner);
  c=finish(c);
  float o=a*u_opacity;
  gl_FragColor=vec4(c*o,o);
}`;

const FS_SHADOW = `${FS_COMMON}uniform vec2 u_size;
uniform float u_pad;
uniform float u_radius;
uniform float u_opacity;
void main(){
  vec2 p=v_local-u_pad-u_size*0.5-vec2(0.0,u_pad*0.22);
  float d=sdR(p,u_size*0.5,max(u_radius,2.0));
  float a=1.0-smoothstep(-u_pad*0.35,u_pad,d);
  gl_FragColor=vec4(0.0,0.0,0.0,a*a*u_opacity*0.62);
}`;

const FS_BG = `${FS_COMMON}uniform sampler2D u_amb;
uniform float u_ambA;
uniform vec3 u_clear;
void main(){
  vec3 c=u_clear;
  if(u_ambA>0.0){
    vec2 dr=vec2(sin(u_time*0.07),cos(u_time*0.053))*0.018;
    c+=texture2D(u_amb,(v_screen-0.5)*0.92+0.5+dr).rgb*u_ambA;
  }
  gl_FragColor=vec4(finish(c),1.0);
}`;

const COMPOSITE_HEAD = `${PREC}varying vec2 v_uv;
uniform sampler2D u_from;
uniform sampler2D u_to;
uniform sampler2D u_noise;
uniform float u_t;
uniform float u_seed;
uniform vec2 u_res;
uniform vec4 u_p0;
uniform vec4 u_p1;
vec3 fromColor(vec2 uv){return texture2D(u_from,vec2(uv.x,1.0-uv.y)).rgb;}
vec3 toColor(vec2 uv){return texture2D(u_to,vec2(uv.x,1.0-uv.y)).rgb;}
float hash12(vec2 p){vec3 p3=fract(vec3(p.xyx)*.1031);p3+=dot(p3,p3.yzx+33.33);return fract((p3.x+p3.y)*p3.z);}
`;
const COMPOSITE_MAIN = `
void main(){vec2 uv=vec2(v_uv.x,1.0-v_uv.y);gl_FragColor=vec4(transition(uv),1.0);}`;

export const CROSSFADE = `vec3 transition(vec2 uv){return mix(fromColor(uv),toColor(uv),smoothstep(0.0,1.0,u_t));}`;

// ------------------------------------------------------------------ helpers

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** Default focus: Immich face focus when present, else centre-weighted (a little high for people). */
export function defaultFocus(photo: FramePhoto): { x: number; y: number } {
  if (photo.focus) return { x: clamp(photo.focus.x, 0, 1), y: clamp(photo.focus.y, 0, 1) };
  return { x: 0.5, y: photo.people.length ? 0.42 : 0.5 };
}

/** Cover-crop UVs (0..1, top-left origin) of an image with aspect `pa` in a w×h box. */
export function coverUV(pa: number, w: number, h: number, zoom = 1, focus = { x: 0.5, y: 0.5 }): GLRect {
  const ra = w / Math.max(1e-3, h);
  let uw = 1;
  let uh = 1;
  if (pa > ra) uw = ra / pa;
  else uh = pa / ra;
  const z = Math.max(1, zoom);
  uw /= z;
  uh /= z;
  const cx = clamp(focus.x, uw / 2, 1 - uw / 2);
  const cy = clamp(focus.y, uh / 2, 1 - uh / 2);
  return { x: cx - uw / 2, y: cy - uh / 2, w: uw, h: uh };
}

/** Backing store size: ≤ 1.5 × CSS px and ≤ 1.6 MP. */
export function backingSize(cssW: number, cssH: number, dpr: number): { w: number; h: number; scale: number } {
  let scale = Math.min(MAX_DPR, Math.max(1, dpr || 1));
  if (cssW * cssH * scale * scale > MAX_BACKING_PX) scale = Math.sqrt(MAX_BACKING_PX / Math.max(1, cssW * cssH));
  return { w: Math.max(2, Math.round(cssW * scale)), h: Math.max(2, Math.round(cssH * scale)), scale };
}

/** 256² tileable value-noise fBm (r, g, b = three octave mixes). */
export function makeNoise(size = 256): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  const lattice = (n: number, seed: number) => {
    const a = new Float32Array(n * n);
    let s = seed;
    for (let i = 0; i < a.length; i++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      a[i] = s / 4294967296;
    }
    return a;
  };
  const octave = (n: number, seed: number) => {
    const L = lattice(n, seed);
    const f = new Float32Array(size * size);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const fx = (x / size) * n;
        const fy = (y / size) * n;
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const tx = fx - x0;
        const ty = fy - y0;
        const sx = tx * tx * (3 - 2 * tx);
        const sy = ty * ty * (3 - 2 * ty);
        const v = (i: number, j: number) => L[((j % n) * n + (i % n)) | 0]!;
        const a = v(x0, y0) + (v(x0 + 1, y0) - v(x0, y0)) * sx;
        const b = v(x0, y0 + 1) + (v(x0 + 1, y0 + 1) - v(x0, y0 + 1)) * sx;
        f[y * size + x] = a + (b - a) * sy;
      }
    return f;
  };
  const o4 = octave(4, 11);
  const o8 = octave(8, 23);
  const o16 = octave(16, 37);
  const o32 = octave(32, 51);
  for (let i = 0; i < size * size; i++) {
    out[i * 4] = Math.round(255 * clamp(o4[i]! * 0.55 + o8[i]! * 0.3 + o16[i]! * 0.15, 0, 1));
    out[i * 4 + 1] = Math.round(255 * clamp(o8[i]! * 0.5 + o16[i]! * 0.3 + o32[i]! * 0.2, 0, 1));
    out[i * 4 + 2] = Math.round(255 * clamp(o16[i]! * 0.5 + o32[i]! * 0.5, 0, 1));
    out[i * 4 + 3] = 255;
  }
  return out;
}

interface Prog {
  p: WebGLProgram;
  u: Map<string, WebGLUniformLocation | null>;
}
interface Target {
  fb: WebGLFramebuffer;
  tex: WebGLTexture;
  w: number;
  h: number;
}
interface TexEntry {
  tex: WebGLTexture;
  gen: number;
}

type GL = WebGLRenderingContext;

interface Job {
  /** Advance by dt (ms, already clamped) and draw; return false when finished. */
  tick(dt: number, rawDt: number): boolean;
  /** Finish immediately (abort / superseded). */
  end(): void;
}

/**
 * Creates the GL backend on the shared context. Returns null when WebGL is unavailable.
 */
export function createGLHost(canvas: HTMLCanvasElement, context: () => GL | null, deps: GLHostDeps): GLHost | null {
  const g0 = context();
  if (!g0) return null;
  const gl: GL = g0;
  const webgl2 = typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext;

  let gen = 1; // bumps on context restore; stale GL objects are dropped
  let lost = gl.isContextLost();
  let active = false;
  let paused = false;
  let frozen = false;
  let progress = 0;
  let runs = 0;
  let slow = false;
  let lastFps: number | null = null;
  let probeFps: number | null = null;
  let quad: WebGLBuffer | null = null;
  let noise: WebGLTexture | null = null;
  let blank: WebGLTexture | null = null;
  let targets: [Target, Target] | null = null;
  const programs = new Map<string, Prog | null>();
  let ambients = new Set<AmbientHandle>();
  const pending = new Map<string, Promise<void>>();
  const textures = new LRU<string, TexEntry>(deps.textureCacheSize ?? 20, (_k, e) => {
    if (e.gen === gen && !lost) gl.deleteTexture(e.tex);
  });
  let timeSec = 0; // grain/drift clock (advances only while drawing)

  // ---------------------------------------------------------------- GL objects
  function makeTex(filter: number, wrap: number): WebGLTexture {
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    return t;
  }

  function init() {
    programs.clear();
    targets = null;
    quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    noise = makeTex(gl.LINEAR, gl.REPEAT);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 256, 0, gl.RGBA, gl.UNSIGNED_BYTE, makeNoise(256));
    blank = makeTex(gl.NEAREST, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([24, 22, 26, 255]));
  }
  if (!lost) init();

  function program(vs: string, fs: string): Prog | null {
    const key = vs + "\u0000" + fs;
    if (programs.has(key)) return programs.get(key)!;
    let out: Prog | null = null;
    try {
      const sh = (type: number, src: string) => {
        const s = gl.createShader(type)!;
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
        return s;
      };
      const p = gl.createProgram()!;
      gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
      gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
      gl.bindAttribLocation(p, 0, "a_pos");
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p) ?? "link");
      out = { p, u: new Map() };
    } catch (err) {
      console.warn("[gl] shader failed", err);
      out = null;
    }
    programs.set(key, out);
    return out;
  }
  const loc = (pr: Prog, name: string) => {
    if (!pr.u.has(name)) pr.u.set(name, gl.getUniformLocation(pr.p, name));
    return pr.u.get(name)!;
  };
  const u1 = (pr: Prog, n: string, a: number) => gl.uniform1f(loc(pr, n), a);
  const u2 = (pr: Prog, n: string, a: number, b: number) => gl.uniform2f(loc(pr, n), a, b);
  const u3 = (pr: Prog, n: string, a: number, b: number, c: number) => gl.uniform3f(loc(pr, n), a, b, c);
  const u4 = (pr: Prog, n: string, v: [number, number, number, number]) => gl.uniform4f(loc(pr, n), v[0], v[1], v[2], v[3]);
  const sampler = (pr: Prog, n: string, unit: number, tex: WebGLTexture | null) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(loc(pr, n), unit);
  };

  // ---------------------------------------------------------------- sizing
  let cssW = 1;
  let cssH = 1;
  let scale = 1;
  function size(): void {
    cssW = canvas.clientWidth || window.innerWidth;
    cssH = canvas.clientHeight || window.innerHeight;
    const b = backingSize(cssW, cssH, window.devicePixelRatio || 1);
    scale = b.scale;
    if (canvas.width !== b.w || canvas.height !== b.h) {
      canvas.width = b.w;
      canvas.height = b.h;
    }
    if (targets && (targets[0].w !== b.w || targets[0].h !== b.h)) freeTargets();
  }

  function makeTarget(w: number, h: number): Target {
    const tex = makeTex(gl.LINEAR, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fb, tex, w, h };
  }
  function freeTargets() {
    if (targets && !lost) for (const t of targets) (gl.deleteFramebuffer(t.fb), gl.deleteTexture(t.tex));
    targets = null;
  }
  function ensureTargets(): [Target, Target] {
    if (!targets) targets = [makeTarget(canvas.width, canvas.height), makeTarget(canvas.width, canvas.height)];
    return targets;
  }

  // ---------------------------------------------------------------- textures
  function upload(photo: FramePhoto): Promise<void> {
    if (lost) return Promise.resolve();
    const hit = textures.get(photo.id);
    if (hit && hit.gen === gen) return Promise.resolve();
    const inflight = pending.get(photo.id);
    if (inflight) return inflight;
    const myGen = gen;
    const p = deps
      .decoded(photo)
      .then((img) => {
        if (lost || myGen !== gen) return;
        const w = img.naturalWidth || photo.width;
        const h = img.naturalHeight || photo.height;
        let src: TexImageSource = img;
        const k = MAX_TEXTURE_PX / Math.max(w, h);
        if (k < 1) {
          const c = document.createElement("canvas");
          c.width = Math.round(w * k);
          c.height = Math.round(h * k);
          c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
          src = c;
        }
        const tex = makeTex(gl.LINEAR, gl.CLAMP_TO_EDGE);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
        textures.set(photo.id, { tex, gen });
        // a static frame drawn before this texture arrived shows it now
        if (!job && staticFrame && active) redrawSoon();
      })
      .catch(() => {})
      .finally(() => pending.delete(photo.id));
    pending.set(photo.id, p);
    return p;
  }
  function texFor(photo: FramePhoto): WebGLTexture {
    const e = textures.get(photo.id);
    if (e && e.gen === gen) return e.tex;
    void upload(photo);
    return blank!;
  }

  class AmbientHandle implements GLAmbient {
    tex: WebGLTexture | null = null;
    texGen = 0;
    disposed = false;
    constructor(public source: TexImageSource) {}
    get(): WebGLTexture | null {
      if (this.disposed || lost) return null;
      if (!this.tex || this.texGen !== gen) {
        this.tex = makeTex(gl.LINEAR, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.source);
        this.texGen = gen;
      }
      return this.tex;
    }
    dispose() {
      if (this.disposed) return;
      this.disposed = true;
      if (this.tex && this.texGen === gen && !lost) gl.deleteTexture(this.tex);
      this.tex = null;
      ambients.delete(this);
    }
  }

  // ---------------------------------------------------------------- frame rendering
  function bindQuad() {
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }
  function common(pr: Prog, f: GLFrame) {
    u2(pr, "u_view", cssW, cssH);
    u1(pr, "u_time", timeSec);
    u1(pr, "u_grain", f.grain ?? 0);
    u1(pr, "u_vig", f.vignette ?? 0);
    u1(pr, "u_grade", f.grade ?? 0);
    u1(pr, "u_px", scale);
  }
  function rect(pr: Prog, x: number, y: number, w: number, h: number) {
    gl.uniform4f(loc(pr, "u_rect"), x, y, w, h);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  function renderFrame(f: GLFrame, target: Target | null) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
    gl.viewport(0, 0, target ? target.w : canvas.width, target ? target.h : canvas.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.SCISSOR_TEST);
    bindQuad();
    // background (+ ambient light), opaque
    gl.disable(gl.BLEND);
    const bg = program(VS_RECT, FS_BG);
    if (bg) {
      gl.useProgram(bg.p);
      common(bg, f);
      const amb = f.ambient instanceof AmbientHandle ? f.ambient.get() : null;
      sampler(bg, "u_amb", 0, amb ?? blank);
      u1(bg, "u_ambA", amb ? (f.ambientOpacity ?? 1) : 0);
      u3(bg, "u_clear", f.clear[0], f.clear[1], f.clear[2]);
      rect(bg, 0, 0, cssW, cssH);
    } else {
      gl.clearColor(f.clear[0], f.clear[1], f.clear[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const sh = program(VS_RECT, FS_SHADOW);
    const tp = program(VS_RECT, FS_TILE);
    for (const t of f.tiles) {
      const op = t.opacity ?? 1;
      if (op <= 0.003 || t.rect.w < 1 || t.rect.h < 1) continue;
      if (sh && (t.shadow ?? 0) > 0) {
        gl.useProgram(sh.p);
        common(sh, f);
        const pad = Math.max(8, Math.min(t.rect.w, t.rect.h) * 0.08);
        u2(sh, "u_size", t.rect.w, t.rect.h);
        u1(sh, "u_pad", pad);
        u1(sh, "u_radius", t.radius ?? 0);
        u1(sh, "u_opacity", (t.shadow ?? 0) * op);
        rect(sh, t.rect.x - pad, t.rect.y - pad, t.rect.w + 2 * pad, t.rect.h + 2 * pad);
      }
      if (!tp) continue;
      gl.useProgram(tp.p);
      common(tp, f);
      drawTile(tp, t, op);
    }
  }

  function drawTile(tp: Prog, t: GLTile, op: number) {
    const uv = t.uv ?? stage.cover(t.photo, t.rect.w, t.rect.h);
    sampler(tp, "u_tex", 0, texFor(t.photo));
    u4(tp, "u_uv", [uv.x, uv.y, uv.w, uv.h]);
    const m = t.mix && t.mix.amount > 0.002 ? t.mix : null;
    if (m) {
      const uv2 = m.uv ?? stage.cover(m.photo, t.rect.w, t.rect.h);
      sampler(tp, "u_tex2", 1, texFor(m.photo));
      u4(tp, "u_uv2", [uv2.x, uv2.y, uv2.w, uv2.h]);
      u1(tp, "u_mix", Math.min(1, m.amount));
    } else {
      sampler(tp, "u_tex2", 1, blank);
      u1(tp, "u_mix", 0);
    }
    u2(tp, "u_size", t.rect.w, t.rect.h);
    u1(tp, "u_radius", t.radius ?? 0);
    u1(tp, "u_opacity", op);
    u1(tp, "u_bright", (t.brightness ?? 1) * (deps.brightness?.() ?? 1));
    u1(tp, "u_inner", t.inner ?? 0);
    rect(tp, t.rect.x, t.rect.y, t.rect.w, t.rect.h);
  }

  function show() {
    if (canvas.style.display !== "block") canvas.style.display = "block";
  }

  /** Draw a frame on screen now. */
  function present(f: GLFrame) {
    if (lost || !active) return;
    size();
    show();
    renderFrame(f, null);
  }

  // ---------------------------------------------------------------- rAF driver
  let job: Job | null = null;
  let raf = 0;
  let last = 0;
  let staticFrame: GLFrame | null = null;
  let playScene: { fn: (ms: number) => GLFrame; elapsed: number } | null = null;
  let redrawQueued = false;

  const halted = () => paused || frozen || lost || !active || document.hidden;
  function kick() {
    if (raf || !job || halted()) return;
    last = performance.now();
    raf = requestAnimationFrame(loop);
  }
  function loop(now: number) {
    raf = 0;
    if (!job || halted()) return;
    const raw = Math.max(0, now - last);
    last = now;
    const cont = job.tick(Math.min(250, raw), raw);
    if (cont && job) raf = requestAnimationFrame(loop);
  }
  function endJob() {
    const j = job;
    job = null;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    j?.end();
  }
  function redrawSoon() {
    if (redrawQueued) return;
    redrawQueued = true;
    requestAnimationFrame(() => {
      redrawQueued = false;
      if (!job && staticFrame && !lost && active && !frozen) present(staticFrame);
    });
  }
  const onVis = () => {
    if (!document.hidden) kick();
  };
  document.addEventListener("visibilitychange", onVis);

  // ---------------------------------------------------------------- context loss
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    lost = true;
    endJob();
    targets = null;
    programs.clear();
    deps.onLost?.(true);
  });
  canvas.addEventListener("webglcontextrestored", () => {
    lost = false;
    gen++;
    pending.clear();
    init();
    deps.onLost?.(false);
    // redraw what was on screen once its textures are back
    // (unless the theme has drawn something newer meanwhile: the engine asks it to re-render on restore)
    const sf = staticFrame;
    const ps = playScene;
    const f = sf ?? (ps ? ps.fn(ps.elapsed) : null);
    if (f && active) {
      const photos = f.tiles.flatMap((t) => (t.mix ? [t.photo, t.mix.photo] : [t.photo]));
      void Promise.all(photos.map(upload)).then(() => {
        if (lost || job || staticFrame !== sf || playScene !== ps) return;
        if (ps) startPlay(ps.fn, ps.elapsed, playFps);
        else if (sf) present(sf);
      });
    }
  });

  // ---------------------------------------------------------------- play / transitions
  let playFps = 30;
  function startPlay(fn: (ms: number) => GLFrame, elapsed0: number, fps: number, signal?: AbortSignal) {
    endJob();
    staticFrame = null;
    const scene = { fn, elapsed: elapsed0 };
    playScene = scene;
    playFps = fps;
    if (deps.motion() === "ingen") {
      // no ambient motion: one frame, no rAF
      staticFrame = fn(0);
      playScene = null;
      present(staticFrame);
      return;
    }
    present(fn(scene.elapsed));
    const minStep = 1000 / Math.max(1, fps) - 4;
    let acc = 0;
    job = {
      tick(dt) {
        if (signal?.aborted) return false;
        scene.elapsed += dt;
        timeSec += dt / 1000;
        acc += dt;
        if (acc >= minStep) {
          acc = 0;
          present(fn(scene.elapsed));
        }
        return true;
      },
      end() {},
    };
    signal?.addEventListener("abort", () => job && playScene === scene && endJob(), { once: true });
    kick();
  }

  function measureEnd(frames: number, realMs: number) {
    if (frames >= 4 && realMs > 0) {
      lastFps = Math.round((frames * 10000) / realMs) / 10;
      if (lastFps < SLOW_FPS) slow = true;
    }
  }

  function run(durationMs: number, drawAt: (t: number, elapsedMs: number) => void, final: () => void, signal?: AbortSignal, onFrame?: (t: number) => void): Promise<void> {
    endJob();
    staticFrame = null;
    playScene = null;
    runs++;
    progress = 0;
    if (lost || !active || signal?.aborted || durationMs <= 0) {
      progress = 1;
      final();
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let elapsed = 0;
      let frames = 0;
      let realMs = 0;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        signal?.removeEventListener("abort", abort);
        progress = 1;
        measureEnd(frames, realMs);
        try {
          final();
        } catch (err) {
          console.error(err);
        }
        resolve();
      };
      const abort = () => {
        if (job === me) endJob();
        else finish();
      };
      const me: Job = {
        tick(dt, raw) {
          if (frames > 0) realMs += raw;
          frames++;
          elapsed += dt;
          timeSec += dt / 1000;
          const t = Math.min(1, elapsed / durationMs);
          progress = t;
          drawAt(t, elapsed);
          try {
            onFrame?.(t);
          } catch (err) {
            console.error(err);
          }
          if (t >= 1) {
            job = null;
            finish();
            return false;
          }
          return true;
        },
        end: finish,
      };
      job = me;
      signal?.addEventListener("abort", abort, { once: true });
      // first frame synchronously so the outgoing frame never blinks
      drawAt(0, 0);
      kick();
    });
  }

  const stage: GLHost = {
    webgl2,
    get available() {
      return !lost;
    },
    get slow() {
      return slow;
    },
    get lastFps() {
      return lastFps;
    },
    get probeFps() {
      return probeFps;
    },
    get progress() {
      return progress;
    },
    get runs() {
      return runs;
    },
    get running() {
      return !!job && !playScene;
    },
    get textures() {
      return textures.size;
    },

    cover(photo, w, h, zoom = 1, focus) {
      return coverUV(photo.width / Math.max(1, photo.height), w, h, zoom, focus ?? defaultFocus(photo));
    },

    draw(frame) {
      endJob();
      playScene = null;
      staticFrame = frame;
      present(frame);
    },

    play(fn, opts: GLPlayOptions = {}) {
      startPlay(fn, 0, opts.fps ?? 30, opts.signal);
    },

    stop() {
      // keep the last drawn frame on screen
      if (playScene) staticFrame = playScene.fn(playScene.elapsed);
      endJob();
      playScene = null;
    },

    async transition(spec: GLTransitionSpec, signal?: AbortSignal) {
      const ingen = deps.motion() === "ingen";
      let pr = program(VS_FULL, COMPOSITE_HEAD + (ingen ? CROSSFADE : spec.fragment) + COMPOSITE_MAIN);
      if (!pr && !ingen) pr = program(VS_FULL, COMPOSITE_HEAD + CROSSFADE + COMPOSITE_MAIN);
      const duration = ingen ? 400 : spec.durationMs;
      let lastElapsed = 0;
      await run(
        duration,
        (t, elapsed) => {
          lastElapsed = elapsed;
          if (lost || !pr) return;
          size();
          show();
          const [a, b] = ensureTargets();
          renderFrame(spec.from(elapsed), a);
          renderFrame(spec.to(elapsed), b);
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.viewport(0, 0, canvas.width, canvas.height);
          gl.disable(gl.BLEND);
          bindQuad();
          gl.useProgram(pr.p);
          sampler(pr, "u_from", 0, a.tex);
          sampler(pr, "u_to", 1, b.tex);
          sampler(pr, "u_noise", 2, noise);
          u1(pr, "u_t", t);
          u1(pr, "u_seed", spec.seed ?? 0);
          u2(pr, "u_res", canvas.width, canvas.height);
          u4(pr, "u_p0", spec.p0 ?? [0, 0, 0, 0]);
          u4(pr, "u_p1", spec.p1 ?? [0, 0, 0, 0]);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        },
        () => {
          staticFrame = spec.to(lastElapsed);
          present(staticFrame);
        },
        signal,
        spec.onFrame,
      );
    },

    async animate(frame, durationMs, signal) {
      const d = deps.motion() === "ingen" ? 0 : durationMs;
      await run(
        d,
        (t) => present(frame(t)),
        () => {
          staticFrame = frame(1);
          present(staticFrame);
        },
        signal,
      );
    },

    async prepare(photos) {
      await Promise.all(photos.map(upload));
    },

    ambient(source) {
      const h = new AmbientHandle(source);
      ambients.add(h);
      return h;
    },

    probe(fragment) {
      if (lost || job || !active) return Promise.resolve(null);
      const pr = program(VS_FULL, COMPOSITE_HEAD + fragment + COMPOSITE_MAIN);
      if (!pr) return Promise.resolve(null);
      size();
      const fullPx = canvas.width * canvas.height;
      const w = Math.max(16, Math.round(canvas.width / 4));
      const h = Math.max(16, Math.round(canvas.height / 4));
      const a = makeTarget(w, h);
      const b = makeTarget(w, h);
      const out = makeTarget(w, h);
      const px = new Uint8Array(4);
      const draw = () => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, out.fb);
        gl.viewport(0, 0, w, h);
        gl.disable(gl.BLEND);
        bindQuad();
        gl.useProgram(pr.p);
        sampler(pr, "u_from", 0, a.tex);
        sampler(pr, "u_to", 1, b.tex);
        sampler(pr, "u_noise", 2, noise);
        u1(pr, "u_t", 0.5);
        u2(pr, "u_res", w, h);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      };
      let t0 = performance.now();
      draw();
      let ms = performance.now() - t0;
      if (ms < 1500) {
        t0 = performance.now();
        draw();
        ms = performance.now() - t0;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      for (const t of [a, b, out]) (gl.deleteFramebuffer(t.fb), gl.deleteTexture(t.tex));
      // + two scene renders per frame (roughly one full-screen pass each)
      const full = (ms * fullPx) / (w * h) * 1.6;
      const fps = Math.round(10000 / Math.max(0.1, full)) / 10;
      probeFps = fps;
      if (full > (1000 / SLOW_FPS) * 0.66) slow = true;
      return Promise.resolve(fps);
    },

    activate() {
      active = true;
    },
    deactivate() {
      endJob();
      active = false;
      staticFrame = null;
      playScene = null;
      freeTargets();
      for (const k of textures.keys()) textures.delete(k);
      for (const a of [...ambients]) a.dispose();
      ambients = new Set();
      canvas.style.display = "none";
    },
    setPaused(p) {
      paused = p;
      if (!p) kick();
    },
    setFrozen(f) {
      frozen = f;
      if (!f) kick();
    },
    refresh() {
      if (job || lost || !active || frozen) return;
      if (staticFrame) redrawSoon();
      else if (playScene) {
        const ps = playScene;
        requestAnimationFrame(() => {
          if (!job && playScene === ps && !lost && active && !frozen) present(ps.fn(ps.elapsed));
        });
      }
    },
    simulateContextLoss(restoreAfterMs = 300) {
      const ext = gl.getExtension("WEBGL_lose_context");
      if (!ext) return false;
      ext.loseContext();
      setTimeout(() => ext.restoreContext(), restoreAfterMs);
      return true;
    },
    dispose() {
      stage.deactivate();
      document.removeEventListener("visibilitychange", onVis);
    },
  };
  return stage;
}
