import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Music, MUSIC_MS } from "../src/engine/music.js";

class FakeAudio extends EventTarget {
  volume = 1;
  paused = true;
  currentTime = 0;
  preload = "";
  private url: string | null = null;
  refuse: string | null = null;
  played: string[] = [];
  set src(v: string) { this.url = v; }
  getAttribute() { return this.url; }
  removeAttribute() { this.url = null; }
  load() {}
  pause() { this.paused = true; }
  play() {
    if (this.refuse) return Promise.reject(Object.assign(new Error("no"), { name: this.refuse }));
    this.paused = false;
    this.played.push(this.url!);
    return Promise.resolve();
  }
}
const tracks = { a: ["a1", "a2"], b: ["b1"] };
let el: FakeAudio;
let theme: string;
let made: number;
let music: Music;
const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
  el = new FakeAudio();
  theme = "a";
  made = 0;
  music = new Music({ tracks, theme: () => theme, createAudio: () => (made++, el as unknown as HTMLAudioElement) });
});
afterEach(() => {
  music.dispose();
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("music", () => {
  it("is off until turned on, then fades in; no fade timer is left running", async () => {
    music.themeChanged();
    music.duck(true);
    music.duck(false);
    await run(5000);
    expect(made).toBe(0);
    music.power.set(true);
    expect(el).toMatchObject({ paused: false, volume: 0 }); // play() in the tap itself
    await run(2000);
    expect(el.volume).toBeCloseTo(0.6);
    expect(vi.getTimerCount()).toBe(1); // only the switch's own
  });

  it("goes off by itself after an hour, fading out", async () => {
    music.power.set(true);
    await run(MUSIC_MS + 600);
    expect(music.power.on).toBe(false);
    expect(el.paused).toBe(false);
    expect(el.volume).toBeLessThan(0.6);
    await run(1000);
    expect(el).toMatchObject({ paused: true, volume: 0 });
    expect(el.getAttribute()).toBe(null);
  });

  it("follows the theme on the same element, and takes turns on the tracks", async () => {
    music.power.set(true);
    await run(2000);
    theme = "b";
    music.themeChanged();
    await run(600);
    expect(el.played).toEqual(["a1"]);
    await run(3000);
    expect(el.played).toEqual(["a1", "b1"]);
    el.dispatchEvent(new Event("ended"));
    theme = "a";
    music.themeChanged();
    await run(3000);
    el.dispatchEvent(new Event("ended"));
    await run(2000);
    expect(el.played).toEqual(["a1", "b1", "b1", "a2", "a1"]);
    expect(made).toBe(1);
  });

  it("goes on when the theme is back before the fade is over", async () => {
    music.power.set(true);
    await run(2000);
    theme = "b";
    music.themeChanged();
    await run(500);
    theme = "a";
    music.themeChanged();
    await run(3000);
    expect(el.played).toEqual(["a1"]);
    expect(el.volume).toBeCloseTo(0.6);
  });

  it("is silent in a theme without tracks, and starts again after it", async () => {
    music.power.set(true);
    await run(2000);
    theme = "none";
    music.themeChanged();
    await run(3000);
    expect(el.paused).toBe(true);
    expect(music.power.on).toBe(true);
    theme = "b";
    music.themeChanged();
    await run(3000);
    expect(el).toMatchObject({ paused: false });
    expect(el.played.at(-1)).toBe("b1");
  });

  it("makes room for a live photo, also across a new track", async () => {
    music.power.set(true);
    await run(2000);
    music.duck(true);
    await run(500);
    expect(el.volume).toBeCloseTo(0.07);
    el.dispatchEvent(new Event("ended"));
    await run(2000);
    expect(el.volume).toBeCloseTo(0.07);
    music.duck(false);
    await run(2000);
    expect(el.volume).toBeCloseTo(0.6);
  });

  it("turned on again while fading out, it plays", async () => {
    music.power.set(true);
    await run(2000);
    music.power.set(false);
    await run(400);
    music.power.set(true);
    await run(3000);
    expect(el.paused).toBe(false);
    expect(el.volume).toBeCloseTo(0.6);
  });

  it("the switch goes off when the browser refuses; a broken file is tried again later", async () => {
    el.refuse = "NotAllowedError";
    music.power.set(true);
    await run(2000);
    expect(music.power.on).toBe(false);
    el.refuse = null;
    music.power.set(true);
    await run(100);
    el.dispatchEvent(new Event("error"));
    await run(29_000);
    const n = el.played.length;
    await run(2000);
    expect(el.played.length).toBe(n + 1);
  });
});
