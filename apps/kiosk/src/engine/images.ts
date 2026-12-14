import type { FramePhoto } from "@frame/shared";
import { LRU } from "./util.js";

type RGB = [number, number, number];

interface Entry {
  master: Promise<HTMLImageElement>;
  color?: Promise<RGB | null>;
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

  /** Decode without creating a clone (preloading). */
  async preload(photo: FramePhoto): Promise<boolean> {
    try {
      await this.entry(photo).master;
      return true;
    } catch {
      return false;
    }
  }

  color(photo: FramePhoto): Promise<RGB | null> {
    const e = this.entry(photo);
    if (!e.color) {
      e.color = e.master.then(averageColor, () => null);
    }
    return e.color;
  }
}

let scratch: HTMLCanvasElement | null = null;
function averageColor(img: HTMLImageElement): RGB | null {
  try {
    scratch ??= document.createElement("canvas");
    scratch.width = 8;
    scratch.height = 8;
    const c = scratch.getContext("2d", { willReadFrequently: true });
    if (!c) return null;
    c.drawImage(img, 0, 0, 8, 8);
    const d = c.getImageData(0, 0, 8, 8).data;
    let r = 0,
      g = 0,
      b = 0;
    for (let i = 0; i < d.length; i += 4) {
      r += d[i]!;
      g += d[i + 1]!;
      b += d[i + 2]!;
    }
    const n = d.length / 4;
    return [r / n / 255, g / n / 255, b / n / 255];
  } catch {
    return null; // tainted canvas etc.
  }
}
