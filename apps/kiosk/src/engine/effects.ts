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
  readonly slow: boolean;
  readonly lastFps: number | null;
  /** Result of the idle probe (fps; null before it ran). */
  readonly probeFps: number | null;
  probe(fragment: string, resolution?: number): Promise<number | null>;
  release(): void;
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
export function createEffectHost(canvas: HTMLCanvasElement, context?: () => WebGLRenderingContext | null): EffectHost | null {
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = context
      ? context()
      : canvas.getContext("webgl", {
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

  let buf: WebGLBuffer | null = null;
  function setupBuffer() {
    buf = g.createBuffer();
    g.bindBuffer(g.ARRAY_BUFFER, buf);
    g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW);
  }
  setupBuffer();
  /** The context is shared with the GL backend: rebind our state before drawing. */
  function bindState() {
    g.bindFramebuffer(g.FRAMEBUFFER, null);
    g.bindBuffer(g.ARRAY_BUFFER, buf);
  }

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

  /** Below this a run is "slow" (sticky for the session): themes then fall back to DOM transitions. */
  const SLOW_FPS = 24;
  let slow = false;
  let lastFps: number | null = null;
  let probeFps: number | null = null;

  function size(resolution = 1) {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    let scale = Math.min(0.75, (window.devicePixelRatio || 1) * 0.5 + 0.25) * Math.max(0.2, Math.min(1, resolution));
    const maxPx = 1.2e6;
    if (w * h * scale * scale > maxPx) scale = Math.sqrt(maxPx / (w * h));
    const bw = Math.max(2, Math.round(w * scale));
    const bh = Math.max(2, Math.round(h * scale));
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    g.viewport(0, 0, bw, bh);
  }

  function setup(p: Program, resolution: number | undefined, seed: number, colors: EffectSpec["colors"]) {
    size(resolution);
    bindState();
    g.useProgram(p.prog);
    g.enableVertexAttribArray(0);
    g.vertexAttribPointer(0, 2, g.FLOAT, false, 0, 0);
    g.uniform2f(p.u.u_res!, canvas.width, canvas.height);
    g.uniform1f(p.u.u_seed!, seed);
    const cols = colors ?? [
      [0.96, 0.94, 0.9],
      [0.91, 0.88, 0.83],
      [0.84, 0.8, 0.73],
    ];
    cols.slice(0, 3).forEach((c, i) => g.uniform3f(p.u[`u_color${i}`]!, c[0], c[1], c[2]));
    g.enable(g.BLEND);
    g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA);
  }

  function hide() {
    canvas.style.display = "none";
    g.bindFramebuffer(g.FRAMEBUFFER, null);
    g.clearColor(0, 0, 0, 0);
    g.clear(g.COLOR_BUFFER_BIT);
  }

  /**
   * Speed probe: times `fragment` on a small backing store (1/16 of the pixels a run would use) with
   * readPixels forcing each frame to finish, and extrapolates to the run's size. rAF cadence cannot
   * measure this (GL work is queued asynchronously), and timing at full size blocked software GL for
   * tens of seconds; at 1/16 the block is a few ms on a real GPU and bounded on a slow one.
   * Records frames per second (shader cost only) and marks the overlay slow below SLOW_FPS (with a
   * third of the frame left for compositing).
   */
  function probe(fragment: string, resolution?: number): Promise<number | null> {
    if (lost || running) return Promise.resolve(null);
    const p = compile(fragment);
    if (!p) return Promise.resolve(null);
    size(resolution);
    const fullPx = canvas.width * canvas.height;
    const w = Math.max(16, Math.round(canvas.width / 4));
    const h = Math.max(16, Math.round(canvas.height / 4));
    canvas.width = w;
    canvas.height = h;
    g.viewport(0, 0, w, h);
    bindState();
    g.useProgram(p.prog);
    g.enableVertexAttribArray(0);
    g.vertexAttribPointer(0, 2, g.FLOAT, false, 0, 0);
    g.uniform2f(p.u.u_res!, w, h);
    g.uniform1f(p.u.u_seed!, 1);
    g.uniform1f(p.u.u_t!, 0);
    const px = new Uint8Array(4);
    const draw = () => {
      g.drawArrays(g.TRIANGLES, 0, 3);
      g.readPixels(0, 0, 1, 1, g.RGBA, g.UNSIGNED_BYTE, px);
    };
    let t0 = performance.now();
    draw(); // warm-up (compile, allocation; software GL JIT-compiles the shader here)
    let ms = performance.now() - t0;
    if (ms < 1500) {
      t0 = performance.now();
      draw();
      ms = performance.now() - t0;
    }
    hide();
    const full = (ms * fullPx) / (w * h);
    const fps = Math.round(10000 / Math.max(0.1, full)) / 10;
    probeFps = fps;
    if (full > (1000 / SLOW_FPS) * 0.66) slow = true;
    return Promise.resolve(fps);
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
      hide();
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
    setup(p, spec.resolution, spec.seed ?? Math.random() * 100, spec.colors);
    canvas.style.display = "block";

    await new Promise<void>((resolve) => {
      let elapsed = 0;
      let last = performance.now();
      let active = true;
      // frame-rate guard: real frames over real (unfrozen) time
      let frames = 0;
      let realMs = 0;
      const finish = () => {
        if (!active) return;
        active = false;
        if (cancelCurrent === finish) cancelCurrent = null;
        fireMid();
        const keep = !!spec.hold && progress >= 1 && !signal?.aborted && !lost;
        if (!keep) hide();
        running = false;
        signal?.removeEventListener("abort", finish);
        if (frames >= 4 && realMs > 0) {
          lastFps = Math.round((frames * 10000) / realMs) / 10;
          if (lastFps < SLOW_FPS) slow = true;
        }
        resolve();
      };
      cancelCurrent = finish;
      signal?.addEventListener("abort", finish, { once: true });
      let first = true;
      const frame = (now: number) => {
        if (!active) return;
        if (!frozen && !first) {
          frames++;
          realMs += now - last;
        }
        first = false;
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
    probe,
    release() {
      if (!running) hide();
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
