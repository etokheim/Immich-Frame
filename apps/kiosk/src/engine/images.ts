import type { FramePhoto } from "@frame/shared";
import { LRU } from "./util.js";

type RGB = [number, number, number];

/** Tiny per-image measurements, computed once from a 16×16 downsample and cached with the image. */
export interface ImageStats {
  color: RGB;
  /** 0..1 visual interest: contrast, colourfulness and detail, damped for badly exposed frames. */
  interest: number;
}

interface Entry {
  master: Promise<HTMLImageElement>;
  stats?: Promise<ImageStats | null>;
}

export type ImageLoader = (src: string) => Promise<HTMLImageElement>;

export const browserImageLoader: ImageLoader = async (src) => {
  const img = new Image();
  img.decoding = "async";
  img.draggable = false;
  img.alt = "";
  img.src = src;
  if (typeof img.decode === "function") await img.decode();
  else
    await new Promise<void>((res, rej) => {
      img.onload = () => res();
      img.onerror = () => rej(new Error("image"));
    });
  return img;
};

/**
 * Decoded-image LRU (decision 0006). Holds the decoded "master" element per photo; `get()` hands out
 * clones, which share the browser's decoded bitmap, so the same photo can appear twice during a re-hang.
 * Evicted masters drop their src so the bitmap can be released.
 */
export class ImageCache {
  private lru: LRU<string, Entry>;
  constructor(
    capacity = 36,
    private loader: ImageLoader = browserImageLoader,
  ) {
    this.lru = new LRU(capacity, (_k, e) => {
      e.master.then(
        (img) => {
          img.removeAttribute("src");
        },
        () => {},
      );
    });
  }

  get size(): number {
    return this.lru.size;
  }

  keys(): string[] {
    return this.lru.keys();
  }

  private entry(photo: FramePhoto): Entry {
    let e = this.lru.get(photo.id);
    if (!e) {
      const master = this.loader(photo.src);
      e = { master };
      this.lru.set(photo.id, e);
      master.catch(() => {
        // allow a retry later
        if (this.lru.peek(photo.id) === e) this.lru.delete(photo.id);
      });
    }
    return e;
  }

  /** Decoded clone ready to insert into the DOM. */
  async get(photo: FramePhoto): Promise<HTMLImageElement> {
    const master = await this.entry(photo).master;
    const img = master.cloneNode(false) as HTMLImageElement;
    img.decoding = "sync";
    return img;
  }

  /** Decoded master (never insert it into the DOM): the GL backend uploads textures from it. */
  decoded(photo: FramePhoto): Promise<HTMLImageElement> {
    return this.entry(photo).master;
  }

  /** Decode without creating a clone (preloading). */
  async preload(photo: FramePhoto): Promise<boolean> {
    try {
      await this.entry(photo).master;
      return true;
    } catch {
      return false;
    }
  }

  stats(photo: FramePhoto): Promise<ImageStats | null> {
    const e = this.entry(photo);
    if (!e.stats) {
      e.stats = e.master.then(measure, () => null);
    }
    return e.stats;
  }

  color(photo: FramePhoto): Promise<RGB | null> {
    return this.stats(photo).then((s) => s?.color ?? null);
  }

  interest(photo: FramePhoto): Promise<number | null> {
    return this.stats(photo).then((s) => s?.interest ?? null);
  }
}

let scratch: HTMLCanvasElement | null = null;
const N = 16;
function measure(img: HTMLImageElement): ImageStats | null {
  try {
    scratch ??= document.createElement("canvas");
    scratch.width = N;
    scratch.height = N;
    const c = scratch.getContext("2d", { willReadFrequently: true });
    if (!c) return null;
    c.drawImage(img, 0, 0, N, N);
    return statsOf(c.getImageData(0, 0, N, N).data, N, N);
  } catch {
    return null; // tainted canvas etc.
  }
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/**
 * Average colour and a cheap "interest" score from RGBA pixels (0..255); 256 pixels, a few µs.
 * interest = contrast (luma σ) + colourfulness (Hasler–Süsstrunk) + detail (mean luma gradient),
 * damped when the frame is very dark or very bright.
 */
export function statsOf(d: ArrayLike<number>, w: number, h: number): ImageStats {
  const n = w * h;
  const Y = new Float32Array(n);
  let r = 0,
    g = 0,
    b = 0,
    sy = 0,
    syy = 0,
    srg = 0,
    srg2 = 0,
    syb = 0,
    syb2 = 0;
  for (let i = 0; i < n; i++) {
    const R = d[i * 4]! / 255;
    const G = d[i * 4 + 1]! / 255;
    const B = d[i * 4 + 2]! / 255;
    r += R;
    g += G;
    b += B;
    const y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
    Y[i] = y;
    sy += y;
    syy += y * y;
    const rg = R - G;
    const yb = 0.5 * (R + G) - B;
    srg += rg;
    srg2 += rg * rg;
    syb += yb;
    syb2 += yb * yb;
  }
  const my = sy / n;
  const sdY = Math.sqrt(Math.max(0, syy / n - my * my));
  const mrg = srg / n;
  const myb = syb / n;
  const sdrg = Math.sqrt(Math.max(0, srg2 / n - mrg * mrg));
  const sdyb = Math.sqrt(Math.max(0, syb2 / n - myb * myb));
  const colourful = Math.hypot(sdrg, sdyb) + 0.3 * Math.hypot(mrg, myb);
  let grad = 0;
  let pairs = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (x + 1 < w) (grad += Math.abs(Y[i + 1]! - Y[i]!)), pairs++;
      if (y + 1 < h) (grad += Math.abs(Y[i + w]! - Y[i]!)), pairs++;
    }
  grad /= Math.max(1, pairs);
  const exposure = my < 0.12 ? my / 0.12 : my > 0.88 ? (1 - my) / 0.12 : 1;
  const raw = 0.38 * clamp01(sdY / 0.24) + 0.34 * clamp01(colourful / 0.42) + 0.28 * clamp01(grad / 0.1);
  return { color: [r / n, g / n, b / n], interest: clamp01(raw * (0.5 + 0.5 * clamp01(exposure))) };
}
