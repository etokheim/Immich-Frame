/** Small engine utilities: clock, seeded RNG, LRU, timing helpers. */

/** Time source for the engine. The harness supplies a fixed wall clock; timers stay real. */
export interface Clock {
  /** Wall-clock time in ms since epoch (server-corrected). */
  now(): number;
}

export function realClock(offsetMs = 0): Clock & { setOffset(ms: number): void } {
  let off = offsetMs;
  return {
    now: () => Date.now() + off,
    setOffset(ms: number) {
      off = ms;
    },
  };
}

export function fixedClock(iso: string): Clock {
  const base = new Date(iso).getTime();
  const start = performance.now();
  // Fixed date, but minutes still pass so relative times work during long harness runs.
  return { now: () => base + (performance.now() - start) };
}

/** mulberry32: small, fast, good enough for layout jitter. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0 || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Least-recently-used map with a fixed capacity and an eviction hook. */
export class LRU<K, V> {
  private map = new Map<K, V>();
  constructor(
    readonly capacity: number,
    private onEvict?: (key: K, value: V) => void,
  ) {}
  get size(): number {
    return this.map.size;
  }
  has(key: K): boolean {
    return this.map.has(key);
  }
  get(key: K): V | undefined {
    const v = this.map.get(key);
    if (v !== undefined) {
      this.map.delete(key);
      this.map.set(key, v);
    }
    return v;
  }
  /** Read without touching recency. */
  peek(key: K): V | undefined {
    return this.map.get(key);
  }
  set(key: K, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.capacity) {
      const oldest = this.map.keys().next().value as K;
      const ov = this.map.get(oldest) as V;
      this.map.delete(oldest);
      this.onEvict?.(oldest, ov);
    }
  }
  delete(key: K): boolean {
    return this.map.delete(key);
  }
  keys(): K[] {
    return [...this.map.keys()];
  }
  clear(): void {
    for (const [k, v] of this.map) this.onEvict?.(k, v);
    this.map.clear();
  }
}

export function timeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      () => {
        clearTimeout(t);
        resolve(fallback);
      },
    );
  });
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Stable warm avatar colour for a user id. */
export function avatarColor(id: string): string {
  const palette = ["#a4502b", "#4d6878", "#7a7444", "#8a5a7a", "#5d7a5a", "#9a6a3a", "#5a6390"];
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return palette[Math.abs(h) % palette.length]!;
}

export function initials(name: string): string {
  return (name.trim()[0] ?? "?").toUpperCase();
}
