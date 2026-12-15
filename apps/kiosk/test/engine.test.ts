import { describe, expect, it, vi } from "vitest";
import type { FramePhoto } from "@frame/shared";
import { formatDayLong, formatTakenDate, joinNames, relativeTime, t, yearsAgoLabel, yearsBetween } from "@frame/shared/i18n";
import { nn } from "@frame/shared/i18n";
import { adjustTiming, createMotion } from "../src/engine/motion.js";
import { ImageCache, statsOf } from "../src/engine/images.js";
import { base64ToBytes, thumbHashAspect, thumbHashToRGBA } from "../src/engine/thumbhash.js";
import { LRU, seededRandom } from "../src/engine/util.js";
import { inWindow } from "../src/kiosk.js";
import { tokenFromPath } from "../src/api.js";

describe("motion levels", () => {
  it("full keeps timing", () => {
    expect(adjustTiming("full", { duration: 1000, delay: 200, easing: "linear" })).toEqual({ duration: 1000, delay: 200, easing: "linear" });
  });
  it("redusert shortens and caps", () => {
    const t1 = adjustTiming("redusert", { duration: 1000, delay: 200 });
    expect(t1.duration).toBeCloseTo(550);
    expect(t1.delay).toBeCloseTo(110);
    expect(adjustTiming("redusert", { duration: 3000 }).duration).toBe(900);
  });
  it("ingen jumps to the end unless essential (crossfade ≤ 400 ms, no delay)", () => {
    expect(adjustTiming("ingen", { duration: 1000, delay: 500 })).toMatchObject({ duration: 0, delay: 0 });
    expect(adjustTiming("ingen", { duration: 1000, delay: 500, essential: true })).toMatchObject({ duration: 400, delay: 0 });
    expect(adjustTiming("ingen", { duration: 1000, essential: true })).not.toHaveProperty("essential");
  });
  it("animate() passes adjusted timing to WAAPI and resolves on finish", async () => {
    let level: "full" | "redusert" | "ingen" = "ingen";
    const m = createMotion(() => level);
    const animate = vi.fn(() => ({ finished: Promise.resolve() }));
    const el = { animate } as unknown as Element;
    await m.animate(el, [{ opacity: 0 }, { opacity: 1 }], { duration: 800, fill: "forwards" });
    expect(animate).toHaveBeenLastCalledWith([{ opacity: 0 }, { opacity: 1 }], expect.objectContaining({ duration: 0, fill: "forwards" }));
    level = "full";
    await m.animate(el, [{ opacity: 0 }], { duration: 800 });
    expect(animate).toHaveBeenLastCalledWith([{ opacity: 0 }], { duration: 800 });
  });
  it("animate() never rejects when the animation is cancelled", async () => {
    const m = createMotion(() => "full");
    const el = { animate: () => ({ finished: Promise.reject(new Error("AbortError")) }) } as unknown as Element;
    await expect(m.animate(el, [], { duration: 10 })).resolves.toBeUndefined();
  });
});

describe("LRU", () => {
  it("evicts least recently used and calls the hook", () => {
    const evicted: string[] = [];
    const l = new LRU<string, number>(2, (k) => evicted.push(k));
    l.set("a", 1);
    l.set("b", 2);
    l.get("a");
    l.set("c", 3);
    expect(l.keys()).toEqual(["a", "c"]);
    expect(evicted).toEqual(["b"]);
  });
  it("image cache stays bounded and shares one decode per photo", async () => {
    const loads: string[] = [];
    const fakeImg = (src: string) => ({ src, removeAttribute: vi.fn(), cloneNode: () => ({ src }) }) as unknown as HTMLImageElement;
    const cache = new ImageCache(3, async (src) => {
      loads.push(src);
      return fakeImg(src);
    });
    const p = (id: string) => ({ id, src: `/p/${id}` }) as FramePhoto;
    await Promise.all([cache.get(p("1")), cache.get(p("1")), cache.get(p("2"))]);
    expect(loads).toEqual(["/p/1", "/p/2"]);
    for (let i = 0; i < 50; i++) await cache.preload(p(`x${i}`));
    expect(cache.size).toBe(3);
  });
  it("forgets failed loads so they can be retried", async () => {
    let fail = true;
    const cache = new ImageCache(3, async (src) => {
      if (fail) throw new Error("nope");
      return { src, cloneNode: () => ({ src }) } as unknown as HTMLImageElement;
    });
    const ph = { id: "z", src: "/z" } as FramePhoto;
    expect(await cache.preload(ph)).toBe(false);
    await Promise.resolve();
    fail = false;
    expect(await cache.preload(ph)).toBe(true);
  });
});

describe("image measurements", () => {
  const px = (n: number, f: (i: number) => [number, number, number]) => {
    const d = new Uint8ClampedArray(n * n * 4);
    for (let i = 0; i < n * n; i++) {
      const [r, g, b] = f(i);
      d.set([r, g, b, 255], i * 4);
    }
    return d;
  };
  it("rates a flat grey frame dull and a colourful detailed one interesting", () => {
    const flat = statsOf(px(16, () => [128, 128, 128]), 16, 16);
    const dark = statsOf(px(16, (i) => (i % 2 ? [8, 8, 10] : [20, 18, 16])), 16, 16);
    const busy = statsOf(px(16, (i) => ((i + Math.floor(i / 16)) % 2 ? [240, 200, 60] : [20, 40, 140])), 16, 16);
    expect(flat.interest).toBeLessThan(0.05);
    expect(busy.interest).toBeGreaterThan(0.6);
    expect(dark.interest).toBeLessThan(busy.interest);
    expect(flat.color.map((c) => Math.round(c * 255))).toEqual([128, 128, 128]);
  });
  it("decodes a real Immich thumbhash into a small placeholder with the photo's aspect", () => {
    const h = base64ToBytes("EikKFYIpZGl0eYZAqJlWeMagZQ96"); // 2000×1333 photo
    expect(thumbHashAspect(h)).toBeGreaterThan(1.2);
    const { w, h: hh, rgba } = thumbHashToRGBA(h);
    expect(w).toBe(32);
    expect(Math.abs(w / hh - 1.5)).toBeLessThan(0.25);
    expect(rgba.length).toBe(w * hh * 4);
    expect(new Set(Array.from(rgba.filter((_, i) => i % 4 === 0))).size).toBeGreaterThan(5);
    expect(rgba[3]).toBe(255);
  });
});

describe("seeded random", () => {
  it("is deterministic per seed", () => {
    const a = seededRandom(7);
    const b = seededRandom(7);
    const xs = [a(), a(), a()];
    expect([b(), b(), b()]).toEqual(xs);
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
    expect(seededRandom(8)()).not.toBe(xs[0]);
  });
});

describe("Nynorsk formatting", () => {
  it("formats taken dates without relying on Intl locale data", () => {
    expect(formatTakenDate("2021-12-14T10:22:00")).toBe("14. desember 2021");
    expect(formatTakenDate("2025-01-27T18:23:06", { withYear: false })).toBe("27. januar");
    expect(formatTakenDate("garbage")).toBe("");
  });
  it("weekday + date for the masthead", () => {
    expect(formatDayLong(new Date(2026, 11, 14, 12))).toBe("Måndag 14. desember");
    expect(formatDayLong(new Date(2026, 11, 19, 12))).toBe("Laurdag 19. desember");
  });
  it("years ago in words", () => {
    expect(yearsAgoLabel(1)).toBe("For eitt år sidan");
    expect(yearsAgoLabel(5)).toBe("For fem år sidan");
    expect(yearsAgoLabel(14)).toBe("For 14 år sidan");
    expect(yearsAgoLabel(0)).toBe("I år");
  });
  it("calendar years between", () => {
    const now = new Date(2026, 11, 14, 12);
    expect(yearsBetween("2021-12-14T10:00:00", now)).toBe(5);
    expect(yearsBetween("2021-12-15T10:00:00", now)).toBe(4);
  });
  it("relative times", () => {
    const now = new Date("2026-12-14T12:00:00Z");
    expect(relativeTime("2026-12-14T11:59:30Z", now)).toBe("akkurat no");
    expect(relativeTime("2026-12-14T11:40:00Z", now)).toBe("for 20 minutt sidan");
    expect(relativeTime("2026-12-14T10:50:00Z", now)).toBe("for ein time sidan");
    expect(relativeTime("2026-12-14T07:00:00Z", now)).toBe("for 5 timar sidan");
    expect(relativeTime("2026-12-13T09:00:00Z", now)).toBe("i går");
    expect(relativeTime("2026-12-10T09:00:00Z", now)).toBe("for 4 dagar sidan");
  });
  it("joins names and interpolates", () => {
    expect(joinNames(["Marit"])).toBe("Marit");
    expect(joinNames(["Marit", "Ola", "Kari"])).toBe("Marit, Ola og Kari");
    expect(t("likes.youAnd", { names: "Ola" })).toBe("Du og Ola likar dette");
    expect(t("chapter.newFrom", { name: "Marit" })).toBe("Nye bilete frå Marit");
  });
  it("catalog is Nynorsk, not Bokmål", () => {
    const all = Object.values(nn).join(" ").toLowerCase();
    for (const bm of [/\bbilder\b/, /\bsiden\b/, /\bikke\b/, /\bhva\b/, /\ben kommentar\b/, /\bfra\b/]) expect(all).not.toMatch(bm);
  });
});

describe("misc", () => {
  it("reads the token from /f/{token}", () => {
    expect(tokenFromPath("/f/abc123")).toBe("abc123");
    expect(tokenFromPath("/prefix/f/x%20y/")).toBe("x y");
    expect(tokenFromPath("/")).toBeNull();
  });
  it("evening window crosses midnight", () => {
    expect(inWindow("21:00", "20:00", "07:00")).toBe(true);
    expect(inWindow("06:59", "20:00", "07:00")).toBe(true);
    expect(inWindow("12:00", "20:00", "07:00")).toBe(false);
    expect(inWindow("13:00", "12:00", "14:00")).toBe(true);
  });
});
