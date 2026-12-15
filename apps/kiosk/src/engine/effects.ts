import type { EffectOverlay, EffectSpec } from "@frame/theme-api";

const VERT = `attribute vec2 a_pos;varying vec2 v_uv;void main(){v_uv=a_pos*.5+.5;gl_Position=vec4(a_pos,0.,1.);}`;
const HEADER = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 v_uv;
uniform float u_t;
uniform vec2 u_res;
uniform float u_seed;
uniform vec3 u_color0;
uniform vec3 u_color1;
uniform vec3 u_color2;
`;

interface Program {
  prog: WebGLProgram;
  u: Record<string, WebGLUniformLocation | null>;
}

export interface EffectHost extends EffectOverlay {
  /** Freeze effect time (harness mid-transition captures). */
  setFrozen(frozen: boolean): void;
  readonly running: boolean;
  /** Progress (0..1) of the current/last run and the number of runs started (harness sync). */
  readonly progress: number;
  readonly runs: number;
  dispose(): void;
}

/**
 * The single WebGL canvas of the DOM backend (decision 0006): created lazily, drawn only while an
 * effect runs, `display:none` otherwise. Backing store ≤ 1.6 MP at ≤ 0.75 of the device pixel ratio
 * (the wash is soft, half resolution is invisible).
 */
export function createEffectHost(canvas: HTMLCanvasElement): EffectHost | null {
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = canvas.getContext("webgl", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: "low-power",
    });
  } catch {
    gl = null;
  }
  if (!gl) return null;
  const g = gl;
  let lost = false;
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    lost = true;
  });
  canvas.addEventListener("webglcontextrestored", () => {
    lost = false;
    programs.clear();
    setupBuffer();
  });

  const programs = new Map<string, Program | null>();
  let frozen = false;
  let running = false;
  let cancelCurrent: (() => void) | null = null;
  let progress = 0;
  let runs = 0;

  function setupBuffer() {
    const b = g.createBuffer();
    g.bindBuffer(g.ARRAY_BUFFER, b);
    g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW);
  }
  setupBuffer();

  function compile(fragment: string): Program | null {
    if (programs.has(fragment)) return programs.get(fragment)!;
    const sh = (type: number, src: string) => {
      const s = g.createShader(type)!;
      g.shaderSource(s, src);
      g.compileShader(s);
      if (!g.getShaderParameter(s, g.COMPILE_STATUS)) throw new Error(g.getShaderInfoLog(s) ?? "shader");
      return s;
    };
    let out: Program | null = null;
    try {
      const prog = g.createProgram()!;
      g.attachShader(prog, sh(g.VERTEX_SHADER, VERT));
      g.attachShader(prog, sh(g.FRAGMENT_SHADER, HEADER + fragment));
      g.bindAttribLocation(prog, 0, "a_pos");
      g.linkProgram(prog);
      if (!g.getProgramParameter(prog, g.LINK_STATUS)) throw new Error(g.getProgramInfoLog(prog) ?? "link");
      const u: Program["u"] = {};
      for (const n of ["u_t", "u_res", "u_seed", "u_color0", "u_color1", "u_color2"]) u[n] = g.getUniformLocation(prog, n);
      out = { prog, u };
    } catch (err) {
      console.warn("[effects] shader failed", err);
      out = null;
    }
    programs.set(fragment, out);
    return out;
  }

  function size() {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    let scale = Math.min(0.75, (window.devicePixelRatio || 1) * 0.5 + 0.25);
    const maxPx = 1.6e6;
    if (w * h * scale * scale > maxPx) scale = Math.sqrt(maxPx / (w * h));
    const bw = Math.max(2, Math.round(w * scale));
    const bh = Math.max(2, Math.round(h * scale));
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    g.viewport(0, 0, bw, bh);
  }

  async function run(spec: EffectSpec, signal?: AbortSignal): Promise<void> {
    const mid = spec.midpoint ?? 0.5;
    let midDone = false;
    const fireMid = () => {
      if (!midDone) {
        midDone = true;
        try {
          spec.onMidpoint?.();
        } catch (err) {
          console.error(err);
        }
      }
    };
    if (lost || signal?.aborted) {
      fireMid();
      return;
    }
    const p = compile(spec.fragment);
    if (!p) {
      fireMid();
      return;
    }
    // A new run supersedes any run still in flight (e.g. show_new during a wash): finish it first so
    // the two frame loops never share the `running` flag (a superseded run used to stop the new one's
    // loop, leaving its promise pending forever).
    cancelCurrent?.();
    running = true;
    runs++;
    progress = 0;
    size();
    canvas.style.display = "block";
    g.useProgram(p.prog);
    g.enableVertexAttribArray(0);
    g.vertexAttribPointer(0, 2, g.FLOAT, false, 0, 0);
    g.uniform2f(p.u.u_res!, canvas.width, canvas.height);
    g.uniform1f(p.u.u_seed!, spec.seed ?? Math.random() * 100);
    const cols = spec.colors ?? [
      [0.96, 0.94, 0.9],
      [0.91, 0.88, 0.83],
      [0.84, 0.8, 0.73],
    ];
    cols.slice(0, 3).forEach((c, i) => g.uniform3f(p.u[`u_color${i}`]!, c[0], c[1], c[2]));
    g.enable(g.BLEND);
    g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA);

    await new Promise<void>((resolve) => {
      let elapsed = 0;
      let last = performance.now();
      let active = true;
      const finish = () => {
        if (!active) return;
        active = false;
        if (cancelCurrent === finish) cancelCurrent = null;
        fireMid();
        canvas.style.display = "none";
        g.clearColor(0, 0, 0, 0);
        g.clear(g.COLOR_BUFFER_BIT);
        running = false;
        signal?.removeEventListener("abort", finish);
        resolve();
      };
      cancelCurrent = finish;
      signal?.addEventListener("abort", finish, { once: true });
      const frame = (now: number) => {
        if (!active) return;
        // cap the step so a stalled tab does not jump straight to the end
        if (!frozen) elapsed += Math.min(250, now - last);
        last = now;
        const t = Math.min(1, elapsed / spec.durationMs);
        progress = t;
        g.uniform1f(p.u.u_t!, t);
        g.drawArrays(g.TRIANGLES, 0, 3);
        if (t >= mid) fireMid();
        try {
          spec.onFrame?.(t);
        } catch (err) {
          console.error(err);
        }
        if (t >= 1 || lost) finish();
        else requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
  }

  return {
    run,
    setFrozen(f: boolean) {
      frozen = f;
    },
    get running() {
      return running;
    },
    get progress() {
      return progress;
    },
    get runs() {
      return runs;
    },
    dispose() {
      programs.forEach((p) => p && g.deleteProgram(p.prog));
      programs.clear();
      g.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
