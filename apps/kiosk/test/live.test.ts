import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Chapter, FramePhoto, FrameSettings, KioskConfig, MotionLevel } from "@frame/shared";
import { DEFAULT_FRAME_SETTINGS, effectiveSettings, patchOverrides } from "@frame/shared";
import type { SceneHandle, ThemeInstance } from "@frame/theme-api";
import { Director, type PauseReason, type ThemeHost } from "../src/engine/director.js";
import { FADE_OUT_MS, LiveHost, MARGIN_MS, needMs, RETRY_FAILED_MS, SETTLE_MS, stillOf, type FocusLiveState, type LiveMode } from "../src/engine/live.js";
import { Sound, SOUND_MS } from "../src/engine/sound.js";

// ---------------------------------------------------------------- a small DOM: what live.ts touches, no more

/** Everything in the "document". */
let doc: Set<unknown>;
/** Clips the fake server cannot deliver, how long a request takes and how long each clip lasts (s). */
let broken: Set<string>;
let loadMs: number;
let seconds: Record<string, number>;
let videos: FakeVideo[];
let rejectPlay: string | null;

class FakeVideo extends EventTarget {
  style: Record<string, string> = {};
  classList = { add() {} };
  className = "";
  src = "";
  duration = NaN;
  paused = true;
  released = false;
  muted = false;
  videoWidth = 0;
  tabIndex = 0;
  private from = 0;
  private at = 0;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private endTimer: ReturnType<typeof setTimeout> | null = null;
  constructor() {
    super();
    videos.push(this);
  }
  get isConnected() {
    return doc.has(this);
  }
  set currentTime(at: number) {
    this.at = at;
    this.from = Date.now();
    if (this.paused) return;
    clearTimeout(this.endTimer!);
    this.paused = true;
    void this.play();
  }
  get currentTime() {
    return this.at + (this.paused ? 0 : (Date.now() - this.from) / 1000);
  }
  setAttribute() {}
  removeAttribute(n: string) {
    if (n === "src") this.src = "";
  }
  later(ms: number, fn: () => void) {
    const t = setTimeout(() => (this.timers.delete(t), fn()), ms);
    this.timers.add(t);
    return t;
  }
  load() {
    if (!this.src) {
      this.released = this.paused;
      for (const t of this.timers) clearTimeout(t);
      return;
    }
    const src = this.src;
    this.later(loadMs, () => {
      if (broken.has(src)) return void this.dispatchEvent(new Event("error"));
      this.duration = seconds[src] ?? 2;
      this.dispatchEvent(new Event("canplaythrough"));
    });
  }
  play() {
    if (rejectPlay) return Promise.reject(Object.assign(new Error("no"), { name: rejectPlay }));
    if (!this.paused) return Promise.resolve();
    this.paused = false;
    this.from = Date.now();
    this.later(20, () => this.dispatchEvent(new Event("playing")));
    this.endTimer = this.later((this.duration - this.at) * 1000, () => {
      this.at = this.duration;
      this.paused = true;
      this.dispatchEvent(new Event("ended"));
    });
    return Promise.resolve();
  }
  pause() {
    if (this.paused) return;
    this.at = this.currentTime;
    this.paused = true;
    if (this.endTimer) clearTimeout(this.endTimer);
    this.dispatchEvent(new Event("pause"));
  }
  remove() {
    doc.delete(this);
  }
  animate(_k: unknown, o: { duration: number }) {
    const a = { playState: "running", onfinish: null as null | (() => void), cancel: () => clearTimeout(t), pause() {}, play() {} };
    const t = this.later(o.duration, () => ((a.playState = "finished"), a.onfinish?.()));
    return a;
  }
}

function fakeImg(src: string, w: number, h: number, x = 0) {
  const img = {
    src, complete: true, offsetWidth: w, offsetHeight: h, offsetLeft: 0, offsetTop: 0, parentElement: null as unknown,
    getAttribute: () => src,
    getBoundingClientRect: () => ({ left: x, top: 0, right: x + w, bottom: h, width: w, height: h }),
    getAnimations: () => [],
    matches: () => false,
    after: (v: unknown) => doc.add(v),
  };
  return img as unknown as HTMLImageElement;
}
const fakeEl = (...imgs: HTMLImageElement[]) =>
  ({ isConnected: true, querySelector: () => imgs[0] ?? null, querySelectorAll: () => imgs }) as unknown as HTMLElement;

const photo = (id: string, live = true): FramePhoto => ({
  id, src: `/p/${id}`, width: 4, height: 3, takenAt: null, thumbhash: null, albumId: "a", albumName: "A", activityEnabled: false,
  uploader: null, people: [], place: null, isNew: false, focus: null, motion: live ? { src: `/m/${id}` } : null,
});

/** `sizes`: photo id → width of its print (a leading "-" means an ordinary photo). */
function scene(sizes: Record<string, number>, over: Partial<SceneHandle> = {}): SceneHandle {
  const els = Object.entries(sizes).map(([k, w]) => {
    const p = photo(k.replace("-", ""), !k.startsWith("-"));
    return { photo: p, el: fakeEl(fakeImg(p.src, w, w)) };
  });
  return { plan: { kind: "k", photos: els.map((e) => e.photo), dwell: 1 }, photoElements: () => els, destroy() {}, ...over };
}

function setup() {
  const st = { enabled: true, motion: "full" as MotionLevel, wall: true, online: true, end: Infinity, focus: [] as FocusLiveState[], mode: "live" as LiveMode };
  const sound = new Sound();
  const live = new LiveHost({
    enabled: () => st.enabled,
    motion: () => st.motion,
    wall: () => st.wall,
    online: () => st.online,
    holdLeft: () => st.end - Date.now(),
    paper: () => "img",
    bounds: () => ({ left: 0, top: 0, right: 1000, bottom: 1000 }),
    onFocusState: (s) => st.focus.push(s),
    mode: () => st.mode,
    sound: () => sound.on,
    onSoundRefused: () => sound.set(false),
    createVideo: () => new FakeVideo() as unknown as HTMLVideoElement,
  });
  sound.subscribe(() => live.soundChanged());
  return { st, live, sound };
}

const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const inDoc = () => videos.filter((v) => v.isConnected).length;
/** Every element ever made has given its decoder back. */
const allReleased = () => videos.every((v) => v.released && !v.isConnected && v.src === "");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  doc = new Set();
  broken = new Set();
  loadMs = 100;
  seconds = {};
  videos = [];
  rejectPlay = null;
  vi.stubGlobal("getComputedStyle", () => ({ position: "absolute", left: "0px", top: "0px", width: "10px", height: "10px", objectFit: "cover", filter: "none", opacity: "0.5" }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("live photos on the wall", () => {
  it("plays each live photo once, largest first, one at a time, and leaves nothing behind", async () => {
    const { live } = setup();
    live.enter(scene({ small: 100, big: 500, "-plain": 900, mid: 300 }));
    await run(SETTLE_MS - 1);
    expect(videos).toHaveLength(0);
    let most = 0;
    for (let i = 0; i < 400; i++) {
      await run(50);
      most = Math.max(most, inDoc());
    }
    expect(live.stats.finished).toEqual(["big", "mid", "small"]);
    expect(most).toBe(1);
    expect(videos).toHaveLength(3);
    expect(allReleased()).toBe(true);
    expect(live.state().waiting).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("fetches at most one clip ahead, outside the document", async () => {
    const { live } = setup();
    live.enter(scene({ a: 500, b: 400, c: 300 }));
    await run(SETTLE_MS + loadMs + 400);
    expect(live.state()).toMatchObject({ photo: "a", visible: true, ahead: "b" });
    expect(videos).toHaveLength(2);
    expect(inDoc()).toBe(1);
  });

  it("a scene without live photos costs no timer and no element", async () => {
    const { live } = setup();
    live.enter(scene({ "-a": 500 }));
    expect(vi.getTimerCount()).toBe(0);
    await run(20000);
    expect(videos).toHaveLength(0);
  });

  it("skips prints that are mostly off the stage, and photos still showing a placeholder", async () => {
    const { live } = setup();
    const off = photo("off"), thumb = photo("thumb"), ok = photo("ok");
    const els = [
      { photo: off, el: fakeEl(fakeImg(off.src, 500, 500, 900)) },
      { photo: thumb, el: fakeEl(fakeImg("data:image/png;base64,x", 400, 400)) },
      { photo: ok, el: fakeEl(fakeImg(ok.src, 100, 100)) },
    ];
    live.enter({ plan: { kind: "k", photos: [off, thumb, ok], dwell: 1 }, photoElements: () => els, destroy() {} });
    await run(8000);
    expect(live.stats.finished).toEqual(["ok"]);
    // the preview has arrived: its turn now
    els[1] = { photo: thumb, el: fakeEl(fakeImg("data:image/png;base64,x", 400, 400), fakeImg(thumb.src, 400, 400)) };
    await run(8000);
    expect(live.stats.finished).toEqual(["ok", "thumb"]);
    live.leave();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not take the back of a two-sided print for the photo", () => {
    const p = photo("a");
    const front = fakeImg(p.src, 10, 10), back = fakeImg("/p/b", 10, 10);
    (front as { parentElement: unknown }).parentElement = "front";
    (back as { parentElement: unknown }).parentElement = "back";
    expect(stillOf(fakeEl(front, back), p)).toBe(front);
  });

  it("never starts a clip that cannot finish before the scene ends", async () => {
    const { st, live } = setup();
    seconds["/m/a"] = 4;
    st.end = Date.now() + SETTLE_MS + loadMs + needMs(4) - 50;
    live.enter(scene({ a: 500 }));
    await run(30000);
    expect(videos).toHaveLength(1); // fetched (its length was unknown), found too long, dropped
    expect(live.stats.finished).toEqual([]);
    expect(allReleased()).toBe(true);
    // its length is known now: with the same time left it is not even requested
    st.end = Date.now() + SETTLE_MS + needMs(4) - 50;
    live.enter(scene({ a: 500 }));
    await run(30000);
    expect(videos).toHaveLength(1);
    // enough time: it plays, and the still is back with the margin to spare
    st.end = Date.now() + SETTLE_MS + loadMs + needMs(4) + 50;
    live.enter(scene({ a: 500 }));
    await run(SETTLE_MS + loadMs + needMs(4) + 50 - MARGIN_MS);
    expect(live.stats.finished).toEqual(["a"]);
  });

  it("a slow clip does not hold up the others, and is not counted as failed", async () => {
    const { live } = setup();
    loadMs = 6000;
    live.enter(scene({ slow: 500, quick: 100 }));
    await run(SETTLE_MS + 2900);
    expect(live.state().photo).toBe("slow");
    loadMs = 100;
    await run(6000);
    expect(live.stats.finished).toEqual(["quick"]);
    live.enter(scene({ slow: 500 }));
    await run(5000);
    expect(live.stats.finished).toEqual(["quick", "slow"]);
  });

  it("remembers a failed clip for some hours; others go on", async () => {
    const { live } = setup();
    broken.add("/m/bad");
    live.enter(scene({ bad: 500, good: 100 }));
    await run(8000);
    expect(live.stats.finished).toEqual(["bad", "good"]);
    const made = videos.length;
    live.enter(scene({ bad: 500 }));
    await run(8000);
    expect(videos).toHaveLength(made);
    // Immich has converted it since
    broken.clear();
    vi.setSystemTime(Date.now() + RETRY_FAILED_MS);
    live.enter(scene({ bad: 500 }));
    await run(8000);
    expect(live.stats.finished).toEqual(["bad", "good", "bad"]);
    expect(allReleased()).toBe(true);
  });

  it("does not ask while offline, nor remember a failure then", async () => {
    const { st, live } = setup();
    st.online = false;
    live.enter(scene({ a: 500 }));
    await run(8000);
    expect(videos).toHaveLength(0);
    st.online = true;
    broken.add("/m/a");
    live.enter(scene({ a: 500 }));
    await run(SETTLE_MS + 50);
    st.online = false; // the connection goes while it loads
    await run(1000);
    st.online = true;
    broken.clear();
    live.enter(scene({ a: 500 }));
    await run(8000);
    expect(videos).toHaveLength(2);
  });

  it("swallows a refused play()", async () => {
    const { live } = setup();
    rejectPlay = "NotAllowedError";
    live.enter(scene({ a: 500 }));
    await run(5000);
    expect(allReleased()).toBe(true);
    rejectPlay = null;
    live.enter(scene({ a: 500 }));
    await run(5000);
    expect(videos).toHaveLength(1);
  });

  it("fades back to the still when playback stalls", async () => {
    const { live } = setup();
    live.enter(scene({ a: 500 }));
    await run(SETTLE_MS + loadMs + 500);
    const v = videos[0]!;
    // never gets to "ended"
    v.addEventListener("ended", (e) => e.stopImmediatePropagation(), { capture: true });
    Object.defineProperty(v, "currentTime", { get: () => 0.5 });
    vi.spyOn(v, "dispatchEvent").mockReturnValue(true);
    await run(4000);
    expect(allReleased()).toBe(true);
  });

  it("cuts a clip that is too slow to end before its print moves", async () => {
    const { live } = setup();
    const p = photo("a"), turnAt = Date.now() + 5000;
    const els = [{ photo: p, el: fakeEl(fakeImg(p.src, 500, 500)) }];
    live.enter({ plan: { kind: "album", photos: [p], dwell: 1 }, photoElements: () => els, nextMove: () => ({ inMs: turnAt - Date.now(), lastsMs: 1000 }), destroy() {} });
    await run(SETTLE_MS + loadMs + 500);
    // timers of the element itself never fire: neither "ended" nor the end of a fade
    vi.spyOn(videos[0]!, "later").mockReturnValue(0 as never);
    vi.spyOn(videos[0]!, "dispatchEvent").mockReturnValue(true);
    await run(turnAt - Date.now() - 1);
    expect(allReleased()).toBe(true);
    live.dispose();
  });

  it("holds for every pause reason and goes on where it was", async () => {
    for (const reason of ["user", "screen", "hidden"] as PauseReason[]) {
      const { live } = setup();
      videos = [];
      live.enter(scene({ a: 500 }));
      await run(SETTLE_MS + loadMs + 1000);
      const v = videos[0]!;
      live.setPauses([reason]);
      const at = v.currentTime;
      await run(60000);
      expect(v.currentTime).toBe(at);
      expect(v.isConnected).toBe(true);
      expect(live.stats.finished).toEqual([]);
      live.setPauses([]);
      await run(2000 - at * 1000 + FADE_OUT_MS + 50);
      expect(live.stats.finished).toEqual(["a"]);
      expect(allReleased()).toBe(true);
    }
  });

  it("starts nothing while paused, and waits its turn again afterwards", async () => {
    const { live } = setup();
    live.setPauses(["user"]);
    live.enter(scene({ a: 500 }));
    await run(20000);
    expect(videos).toHaveLength(0);
    live.setPauses([]);
    await run(SETTLE_MS + loadMs + 100);
    expect(live.state()).toMatchObject({ photo: "a", started: true });
    live.dispose();
  });

  it("a clip that finishes loading while paused starts on resume", async () => {
    const { live } = setup();
    live.enter(scene({ a: 500 }));
    await run(SETTLE_MS + 50);
    live.setPauses(["user"]);
    await run(5000);
    expect(live.state()).toMatchObject({ ready: true, started: false });
    live.setPauses([]);
    expect(live.state().started).toBe(true);
    live.dispose();
  });

  const exits: Array<[string, (x: ReturnType<typeof setup>) => void]> = [
    ["the scene leaves", ({ live }) => live.leave()],
    ["a new scene enters", ({ live }) => live.enter(scene({ "-x": 1 }))],
    ["resize", ({ live }) => live.resize()],
    ["the overview opens", ({ live }) => live.setPauses(["overview"])],
    ["focus mode opens", ({ live }) => live.setPauses(["user", "focus"])],
    ["the settings page opens", ({ live }) => live.setPauses(["settings"])],
    ["the photo is hidden", ({ live }) => live.forget(["a"])],
    ["the setting is turned off", ({ st, live }) => ((st.enabled = false), live.settingsChanged())],
    ["dispose", ({ live }) => live.dispose()],
  ];
  it.each(exits)("stops and releases at once when %s", async (_name, exit) => {
    for (const when of [SETTLE_MS + 50, SETTLE_MS + loadMs + 5, SETTLE_MS + loadMs + 900, SETTLE_MS + loadMs + 2100]) {
      videos = [];
      const x = setup();
      x.live.enter(scene({ a: 500 }));
      await run(when);
      expect(videos).toHaveLength(1);
      exit(x);
      expect(allReleased()).toBe(true);
      await run(10000);
      expect(videos).toHaveLength(1); // once per scene: cut short is played
      x.live.dispose();
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it("goes on with the scene's other photos after the overview closes", async () => {
    const { live } = setup();
    live.enter(scene({ a: 500, b: 100 }));
    await run(SETTLE_MS + loadMs + 500);
    live.setPauses(["overview"]);
    await run(5000);
    live.setPauses([]);
    await run(5000);
    expect(live.stats.finished).toEqual(["b"]);
  });

  it("releases the clip when the theme takes its print away", async () => {
    const { live } = setup();
    live.enter(scene({ a: 500 }));
    await run(SETTLE_MS + loadMs + 500);
    doc.clear();
    videos[0]!.pause(); // what browsers do on removal
    expect(allReleased()).toBe(true);
    live.dispose();
  });

  it("plays the same under motion «ingen»: that is a separate choice", async () => {
    const { st, live } = setup();
    live.enter(scene({ a: 500 }));
    await run(SETTLE_MS + loadMs + 500);
    st.motion = "ingen";
    live.settingsChanged();
    expect(inDoc()).toBe(1);
    await run(5000);
    live.enter(scene({ b: 500 }));
    await run(5000);
    expect(live.stats.finished).toEqual(["a", "b"]);
  });

  it("the setting off and GL themes play nothing on the wall", async () => {
    for (const off of [{ enabled: false }, { wall: false }]) {
      const { st, live } = setup();
      Object.assign(st, off);
      live.enter(scene({ a: 500 }));
      expect(vi.getTimerCount()).toBe(0);
      await run(20000);
      expect(videos).toHaveLength(0);
    }
  });

  it("starts in the scene on show when the setting is turned on", async () => {
    const { st, live } = setup();
    st.enabled = false;
    live.settingsChanged();
    live.enter(scene({ a: 500 }));
    await run(5000);
    st.enabled = true;
    live.settingsChanged();
    await run(5000);
    expect(live.stats.finished).toEqual(["a"]);
  });

  it("is back to the still before a print moves, and plays what the move brings", async () => {
    const { live } = setup();
    const t0 = Date.now();
    const turnAt = t0 + 5000, turnMs = 1000;
    const before = photo("before"), late = photo("late"), after = photo("after");
    const el = (p: FramePhoto, w: number) => ({ photo: p, el: fakeEl(fakeImg(p.src, w, w)) });
    live.enter({
      plan: { kind: "album", photos: [before, late, after], dwell: 1 },
      photoElements: () => (Date.now() < turnAt + turnMs ? [el(before, 500), el(late, 400)] : [el(late, 400), el(after, 600)]),
      nextMove: () => (Date.now() < turnAt + turnMs ? { inMs: turnAt - Date.now(), lastsMs: turnMs } : null),
      destroy() {},
    });
    const during: number[] = [];
    for (let i = 0; i < 200; i++) {
      await run(100);
      if (Date.now() >= turnAt && Date.now() < turnAt + turnMs) during.push(inDoc());
    }
    expect(Math.max(...during)).toBe(0);
    expect(live.stats.finished).toEqual(["before", "after", "late"]);
  });
});

describe("live photos in focus mode", () => {
  const open = (live: LiveHost, id = "a") => live.focusOpen(photo(id), fakeImg(`/p/${id}`, 800, 600));

  it("fetches during the flight, plays once on landing, then offers a replay", async () => {
    const { st, live } = setup();
    live.setPauses(["focus"]);
    open(live);
    await run(700);
    expect(live.state()).toMatchObject({ ready: true, started: false });
    expect(st.focus.at(-1)!.available).toBe(false);
    live.focusLanded();
    await run(500);
    expect(st.focus.at(-1)).toEqual({ available: true, busy: false, playing: true, mode: "live" });
    await run(5000);
    expect(st.focus.at(-1)).toEqual({ available: true, busy: false, playing: false, mode: "live" });
    expect(live.stats.finished).toEqual(["a"]);
    live.modeChanged(); // «Levande» again
    await run(5000);
    expect(live.stats.finished).toEqual(["a", "a"]);
    expect(videos).toHaveLength(2);
    live.focusClose();
    expect(allReleased()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("plays when the photo opens under «ingen» too", async () => {
    const { st, live } = setup();
    st.motion = "ingen";
    open(live);
    live.focusLanded();
    await run(5000);
    expect(live.stats.finished).toEqual(["a"]);
  });

  it("offers nothing for an ordinary photo, with the setting off, or after a failure", async () => {
    const { st, live } = setup();
    live.focusOpen(photo("p", false), fakeImg("/p/p", 8, 8));
    live.focusLanded();
    expect(st.focus.at(-1)!.available).toBe(false);
    live.focusClose();
    broken.add("/m/a");
    open(live);
    live.focusLanded();
    expect(st.focus.at(-1)!.available).toBe(true);
    await run(500);
    expect(st.focus.at(-1)!.available).toBe(false);
    live.focusClose();
    open(live, "b");
    live.focusLanded();
    st.enabled = false;
    live.settingsChanged();
    expect(st.focus.at(-1)!.available).toBe(false);
    expect(allReleased()).toBe(true);
  });

  it("holds for a hidden page and the screen pause, not for the pause button", async () => {
    const { live } = setup();
    live.setPauses(["user", "focus"]);
    open(live);
    live.focusLanded();
    await run(700);
    expect(videos[0]!.paused).toBe(false);
    live.setPauses(["user", "focus", "hidden"]);
    expect(videos[0]!.paused).toBe(true);
    live.setPauses(["user", "focus"]);
    expect(videos[0]!.paused).toBe(false);
    live.focusClose();
    expect(allReleased()).toBe(true);
  });

  it("replaces the wall's clip, and the wall does not repeat the photo afterwards", async () => {
    const { live } = setup();
    live.enter(scene({ a: 500, b: 100 }));
    await run(SETTLE_MS + 50);
    live.setPauses(["focus"]);
    open(live, "b");
    live.focusLanded();
    await run(400);
    expect(inDoc()).toBe(1);
    live.focusClose();
    live.setPauses([]);
    await run(20000);
    expect(live.stats.finished).toEqual([]);
    expect(allReleased()).toBe(true);
  });
});

describe("sound", () => {
  const clip = () => videos.at(-1)!;
  const open = async (live: LiveHost, id = "a") => {
    live.setPauses(["focus"]);
    live.focusOpen(photo(id), fakeImg(`/p/${id}`, 800, 600));
    live.focusLanded();
    await run(loadMs + 500);
  };

  it("never comes from the wall, also when the switch is on", async () => {
    const { live, sound } = setup();
    sound.set(true);
    live.enter(scene({ a: 500 }));
    await run(SETTLE_MS + loadMs + 500);
    expect(clip().muted).toBe(true);
    sound.set(false);
    sound.set(true);
    expect(clip().muted).toBe(true);
    expect(clip().currentTime).toBeGreaterThan(0.4); // not started over either
    sound.dispose();
  });

  it("comes with an opened photo when the switch is on, and only then", async () => {
    const { live, sound } = setup();
    await open(live);
    expect(clip().muted).toBe(true);
    live.focusClose();
    sound.set(true);
    await open(live, "b");
    expect(clip()).toMatchObject({ muted: false, paused: false });
    live.focusClose();
    expect(allReleased()).toBe(true);
    sound.dispose();
  });

  it("turned on while the photo is open, the clip starts over: while playing, fading out or over", async () => {
    for (const late of [0, 1600, 5000]) {
      const { live, sound } = setup();
      await open(live);
      await run(late);
      sound.set(true);
      await run(loadMs + 100);
      expect(clip()).toMatchObject({ muted: false, paused: false });
      expect(clip().currentTime).toBeLessThan(0.3);
      sound.set(false);
      expect(clip().muted).toBe(true);
      await run(5000);
      expect(live.stats.finished.at(-1)).toBe("a");
      live.focusClose();
      expect(allReleased()).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it("goes off by itself after 15 minutes, counted from when it was turned on", async () => {
    const { sound } = setup();
    const heard: boolean[] = [];
    sound.subscribe((on) => heard.push(on));
    expect(sound.on).toBe(false);
    sound.toggle();
    await run(SOUND_MS - 1);
    expect(sound.on).toBe(true);
    await run(1);
    expect(heard).toEqual([true, false]);
    expect(SOUND_MS).toBe(15 * 60_000);
  });

  it("goes on muted, and turns the switch off, when the browser refuses", async () => {
    const { live, sound } = setup();
    sound.set(true);
    live.setPauses(["focus"]);
    live.focusOpen(photo("a"), fakeImg("/p/a", 800, 600));
    const v = clip(), play = v.play.bind(v);
    v.play = () => (v.muted ? play() : Promise.reject(Object.assign(new Error("no"), { name: "NotAllowedError" })));
    live.focusLanded();
    await run(5000);
    expect(live.stats.finished).toEqual(["a"]);
    expect(sound.on).toBe(false);
  });
});

describe("how an opened live photo is shown", () => {
  const open = (live: LiveHost) => (live.focusOpen(photo("a"), fakeImg("/p/a", 800, 600)), live.focusLanded());

  it("«Stillbilete» plays nothing until another mode is chosen, and takes a playing clip away", async () => {
    const { st, live } = setup();
    st.mode = "still";
    open(live);
    await run(3000);
    expect(videos).toHaveLength(0);
    expect(st.focus.at(-1)).toMatchObject({ available: true, mode: "still" });
    st.mode = "live";
    live.modeChanged();
    await run(500);
    expect(inDoc()).toBe(1);
    st.mode = "still";
    live.modeChanged();
    expect(allReleased()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("boomerang goes on until the photo closes, silent, and holds with the page", async () => {
    // a canvas that only counts what is drawn, and frames on the fake clock
    let draws = 0;
    const canvas = () => ({ width: 0, height: 0, className: "", remove() { doc.delete(this); }, getContext: () => ({ drawImage: () => draws++ }) });
    vi.stubGlobal("document", { createElement: () => canvas() });
    vi.stubGlobal("requestAnimationFrame", (fn: (t: number) => void) => setTimeout(() => fn(Date.now()), 16));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
    const { st, live, sound } = setup();
    sound.set(true);
    st.mode = "boomerang";
    open(live);
    await run(150);
    const v = videos[0]!;
    v.videoWidth = 4;
    Object.assign(v, { videoHeight: 3, after: (c: unknown) => doc.add(c) });
    expect(v.muted).toBe(true);
    await run(20000);
    expect(st.focus.at(-1)).toMatchObject({ playing: true, mode: "boomerang" });
    expect(live.stats.finished).toEqual([]);
    expect(draws).toBeGreaterThan(500);
    live.setPauses(["hidden"]);
    const at = draws;
    await run(5000);
    expect(draws).toBe(at);
    live.setPauses([]);
    await run(100);
    expect(draws).toBeGreaterThan(at);
    live.focusClose();
    sound.dispose();
    expect(doc.size).toBe(0);
    expect(allReleased()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("live photos with the director", () => {
  const chapter = (id: string, ids: string[]): Chapter => ({
    id, photos: ids.map((i) => photo(i)), themeOverride: null,
    info: { kind: "mix", title: null, subtitle: null, occasion: null, yearsAgo: [], person: null, uploader: null, album: null, yearRange: null },
  });

  function wired() {
    const entered: Array<{ id: string; at: number }> = [];
    /** What was in the document when a theme began to replace the scene. */
    const atEnter: number[] = [];
    const instance: ThemeInstance = {
      planScenes: (c) => c.photos.map((p) => ({ kind: "k", photos: [p], dwell: 1 })),
      enter: async (plan) => {
        atEnter.push(inDoc());
        entered.push({ id: plan.photos[0]!.id, at: Date.now() });
        return scene({ [plan.photos[0]!.id]: 500 });
      },
      resize() {}, chromeVars: () => ({}), dispose() {},
    };
    const host: ThemeHost & { currentId: string | null; instance: ThemeInstance | null } = {
      currentId: null, instance: null, animationRoot: null, select: (c) => c.id,
      async switchTo(id) {
        atEnter.push(inDoc());
        host.currentId = id;
        host.instance = instance;
        return instance;
      },
      preload: async () => {},
    };
    const live = new LiveHost({
      enabled: () => true, motion: () => "full", wall: () => true, online: () => true, holdLeft: () => d.dwellLeft, paper: () => "img",
      bounds: () => ({ left: 0, top: 0, right: 1000, bottom: 1000 }), onFocusState() {}, mode: () => "live", sound: () => false, onSoundRefused() {}, createVideo: () => new FakeVideo() as unknown as HTMLVideoElement,
    });
    const page = { chapters: [chapter("c1", ["a", "b", "c"]), chapter("c2", ["d", "e"])], empty: false };
    const d: Director = new Director({
      api: { programme: vi.fn().mockResolvedValueOnce(page).mockResolvedValue({ chapters: [], empty: false }), shown: async () => {} },
      host, config: { settings: DEFAULT_FRAME_SETTINGS } as KioskConfig, now: () => Date.now(),
      onLeave: () => live.leave(), onEntered: (_s, sc) => live.enter(sc), onPauseReasons: (r) => live.setPauses(r),
    });
    return { d, live, entered, atEnter };
  }

  it("never changes the dwell, and the clip is gone before each change of scene or theme", async () => {
    const { d, live, entered, atEnter } = wired();
    d.start();
    await run(9000 * 4 + 100);
    d.stop();
    expect(entered.map((e) => e.id)).toEqual(["a", "b", "c", "d", "e"]);
    for (let i = 1; i < entered.length; i++) expect(entered[i]!.at - entered[i - 1]!.at).toBe(9000);
    expect(live.stats.finished).toEqual(["a", "b", "c", "d"]);
    expect(Math.max(...atEnter)).toBe(0);
    live.dispose();
  });

  it("next, prev and a hidden photo take the clip away in the same call", async () => {
    for (const go of [(d: Director) => d.next(), (d: Director) => void d.prev(), (d: Director) => void d.dropAssets(["b"])]) {
      const { d, live } = wired();
      videos = [];
      d.start();
      await run(9000 + SETTLE_MS + loadMs + 500);
      expect(inDoc()).toBe(1);
      go(d);
      expect(allReleased()).toBe(true);
      d.stop();
      live.dispose();
    }
  });

  it("dwellLeft stands still while paused", async () => {
    const { d } = wired();
    d.start();
    await run(2000);
    expect(d.dwellLeft).toBe(7000);
    d.pause("user");
    await run(5000);
    expect(d.dwellLeft).toBe(7000);
    d.stop();
  });
});

describe("live photo settings", () => {
  const frame: FrameSettings = { ...DEFAULT_FRAME_SETTINGS, livePhotos: true };
  it("a display that turned them off keeps them off; cleared, it follows the frame", () => {
    const off = patchOverrides({}, { livePhotos: false });
    expect(off).toEqual({ livePhotos: false });
    expect(effectiveSettings(frame, off).livePhotos).toBe(false);
    expect(effectiveSettings({ ...frame, livePhotos: false }, { livePhotos: true }).livePhotos).toBe(true);
    expect(effectiveSettings(frame, patchOverrides(off, { livePhotos: null })).livePhotos).toBe(true);
  });
});

describe("service worker", () => {
  it("leaves clips and byte ranges to the browser", () => {
    const on: Record<string, (e: unknown) => void> = {};
    const origin = "https://frame.example.invalid";
    const self = { location: { origin }, addEventListener: (t: string, fn: (e: unknown) => void) => (on[t] = fn), clients: { get: async () => null } };
    const source = readFileSync(new URL("../src/engine/service-worker.js", import.meta.url), "utf8");
    runInNewContext(`const VERSION = "t", SHELL = [];\n${source}`, { self, URL, Response, caches: {}, fetch: async () => new Response() });
    const handled = (path: string, destination: string, headers: Record<string, string> = {}) => {
      const respondWith = vi.fn();
      on.fetch!({ request: { method: "GET", url: origin + path, mode: "no-cors", destination, headers: new Headers(headers) }, clientId: "c", respondWith });
      return respondWith.mock.calls.length > 0;
    };
    expect(handled("/api/f/tok/photo/abc", "image")).toBe(true);
    for (const path of ["/api/f/tok/photo/abc/motion", "/api/f/tok/motion/abc", "/api/f/tok/photo/abc"]) {
      expect(handled(path, "video")).toBe(false);
      expect(handled(path, "", { range: "bytes=0-" })).toBe(false);
    }
  });
});
