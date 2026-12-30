import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Chapter, FramePhoto, KioskConfig, ProgrammePage } from "@frame/shared";
import { DEFAULT_FRAME_SETTINGS } from "@frame/shared";
import type { SceneHandle, ScenePlan, ThemeInstance } from "@frame/theme-api";
import { ApiError } from "../src/api.js";
import { Director, TEMPO_MS, type ThemeHost } from "../src/engine/director.js";

function photo(id: string): FramePhoto {
  return {
    id,
    src: `/p/${id}`,
    width: 4,
    height: 3,
    takenAt: "2020-01-01T10:00:00",
    thumbhash: null,
    albumId: "a",
    albumName: "A",
    activityEnabled: true,
    uploader: null,
    people: [],
    place: null,
    isNew: false,
    focus: null,
  };
}

function chapter(id: string, n: number, kind: Chapter["info"]["kind"] = "mix"): Chapter {
  return {
    id,
    info: { kind, title: null, subtitle: null, occasion: null, yearsAgo: [], person: null, uploader: null, album: null, yearRange: null },
    photos: Array.from({ length: n }, (_, i) => photo(`${id}-${i}`)),
    themeOverride: null,
  };
}

const config: KioskConfig = {
  frameId: "f",
  name: "F",
  locale: "nn",
  settings: { ...DEFAULT_FRAME_SETTINGS },
  frameUser: { id: "u", name: "U" },
  buildId: "b",
  albumThemes: {},
  now: new Date().toISOString(),
};

/** Theme that makes one scene per 2 photos and enters instantly. */
function makeHost() {
  const entered: ScenePlan[] = [];
  const instance: ThemeInstance = {
    planScenes: (c) => {
      const out: ScenePlan[] = [];
      for (let i = 0; i < c.photos.length; i += 2) out.push({ kind: "k", photos: c.photos.slice(i, i + 2), dwell: 1 });
      return out;
    },
    enter: async (plan) => {
      entered.push(plan);
      const h: SceneHandle = { plan, photoElements: () => [], destroy: () => {} };
      return h;
    },
    resize: () => {},
    chromeVars: () => ({}),
    dispose: () => {},
  };
  const host: ThemeHost = {
    currentId: null,
    instance: null,
    animationRoot: null,
    select: () => "t",
    async switchTo() {
      (host as { currentId: string | null }).currentId = "t";
      (host as { instance: ThemeInstance | null }).instance = instance;
      return instance;
    },
    preload: async () => {},
  };
  return { host, entered };
}

function makeApi(pages: Array<ProgrammePage | Error>) {
  const calls: Array<string | null> = [];
  const shown: string[][] = [];
  let i = 0;
  return {
    calls,
    shown,
    api: {
      programme: vi.fn(async (after: string | null) => {
        calls.push(after);
        const p = pages[Math.min(i++, pages.length - 1)]!;
        if (p instanceof Error) throw p;
        return p;
      }),
      shown: vi.fn(async (r: { assetIds: string[] }) => {
        shown.push(r.assetIds);
      }),
    },
  };
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe("Director scheduling", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("enters the first scene, holds dwell × tempo, then advances", async () => {
    const { host, entered } = makeHost();
    const { api, shown } = makeApi([{ chapters: [chapter("c1", 4), chapter("c2", 2)], empty: false }]);
    const d = new Director({ api, host, config, now: () => Date.now() });
    d.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(entered).toHaveLength(1);
    expect(shown[0]).toEqual(["c1-0", "c1-1"]);
    await vi.advanceTimersByTimeAsync(TEMPO_MS.normal - 10);
    expect(entered).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(20);
    expect(entered).toHaveLength(2);
    expect(entered[1]!.photos.map((p) => p.id)).toEqual(["c1-2", "c1-3"]);
    d.stop();
  });

  it.each([
    ["with a full queue", 3],
    ["when the next page is fetched just after the hour", 1],
  ])("drops what is queued when the page's time is up: %s", async (_name, queued) => {
    const edge = Date.parse("2026-12-31T22:00:00Z");
    vi.setSystemTime(edge - 10_000);
    const { host, entered } = makeHost();
    let page = 0;
    const api = {
      shown: vi.fn(async () => {}),
      // the server's answer depends on when it is asked
      programme: vi.fn(async (): Promise<ProgrammePage> => {
        const night = Date.now() >= edge;
        const id = `${night ? "night" : "before"}${page++}`;
        return {
          chapters: Array.from({ length: night ? 4 : queued }, (_, i) => chapter(`${id}-${i}`, 8)),
          empty: false,
          until: new Date(night ? edge + 3 * 3_600_000 : edge).toISOString(),
        };
      }),
    };
    const d = new Director({ api, host, config, now: () => Date.now() });
    d.start();
    for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(TEMPO_MS.normal);
    const names = entered.map((p) => p.photos[0]!.id.slice(0, 5));
    expect(names.slice(0, 2)).toEqual(["befor", "befor"]);
    expect(new Set(names.slice(2))).toEqual(new Set(["night"]));
    expect(new Set(entered.slice(2).map((p) => p.photos[0]!.id)).size).toBe(entered.length - 2);
    d.stop();
  });

  it("pauses the dwell and resumes with the remaining time", async () => {
    const { host, entered } = makeHost();
    const { api } = makeApi([{ chapters: [chapter("c1", 6)], empty: false }]);
    const d = new Director({ api, host, config, now: () => Date.now() });
    d.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(4000);
    d.pause("focus");
    await vi.advanceTimersByTimeAsync(60000);
    expect(entered).toHaveLength(1);
    d.resume("focus");
    await vi.advanceTimersByTimeAsync(TEMPO_MS.normal - 4000 - 10);
    expect(entered).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(20);
    expect(entered).toHaveLength(2);
    d.stop();
  });

  it("needs every pause reason released before resuming", async () => {
    const { host, entered } = makeHost();
    const { api } = makeApi([{ chapters: [chapter("c1", 6)], empty: false }]);
    const d = new Director({ api, host, config, now: () => Date.now() });
    d.start();
    await vi.advanceTimersByTimeAsync(0);
    d.pause("hidden");
    d.pause("user");
    d.resume("hidden");
    await vi.advanceTimersByTimeAsync(TEMPO_MS.normal * 3);
    expect(entered).toHaveLength(1);
    expect(d.pauseReasons).toEqual(["user"]);
    d.resume("user");
    await vi.advanceTimersByTimeAsync(TEMPO_MS.normal + 10);
    expect(entered).toHaveLength(2);
    d.stop();
  });

  it("next() skips the dwell; while paused it advances exactly one scene", async () => {
    const { host, entered } = makeHost();
    const { api } = makeApi([{ chapters: [chapter("c1", 8)], empty: false }]);
    const d = new Director({ api, host, config, now: () => Date.now() });
    d.start();
    await vi.advanceTimersByTimeAsync(0);
    d.next();
    await vi.advanceTimersByTimeAsync(0);
    expect(entered).toHaveLength(2);
    d.pause("user");
    d.next();
    await vi.advanceTimersByTimeAsync(0);
    expect(entered).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(TEMPO_MS.normal * 4);
    expect(entered).toHaveLength(3);
    d.stop();
  });

  it("prev() re-enters the previous scene and next() returns to where the viewer was", async () => {
    const { host, entered } = makeHost();
    const { api } = makeApi([{ chapters: [chapter("c1", 4), chapter("c2", 4)], empty: false }]);
    const d = new Director({ api, host, config, now: () => Date.now() });
    const ids = () => entered[entered.length - 1]!.photos.map((p) => p.id).join(",");
    d.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(d.canGoBack).toBe(false);
    expect(d.prev()).toBe(false);
    d.next();
    await vi.advanceTimersByTimeAsync(0);
    d.next();
    await vi.advanceTimersByTimeAsync(0);
    expect(ids()).toBe("c2-0,c2-1");
    expect(d.canGoBack).toBe(true);
    // back across the chapter boundary, then once more
    expect(d.prev()).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(ids()).toBe("c1-2,c1-3");
    d.prev();
    await vi.advanceTimersByTimeAsync(0);
    expect(ids()).toBe("c1-0,c1-1");
    expect(d.canGoBack).toBe(false);
    // forward again replays the same scenes in order, then continues with new ones
    d.next();
    await vi.advanceTimersByTimeAsync(0);
    expect(ids()).toBe("c1-2,c1-3");
    d.next();
    await vi.advanceTimersByTimeAsync(0);
    expect(ids()).toBe("c2-0,c2-1");
    d.next();
    await vi.advanceTimersByTimeAsync(0);
    expect(ids()).toBe("c2-2,c2-3");
    // autoplay keeps going from there after a dwell
    d.prev();
    await vi.advanceTimersByTimeAsync(0);
    expect(ids()).toBe("c2-0,c2-1");
    await vi.advanceTimersByTimeAsync(TEMPO_MS.normal + 10);
    expect(ids()).toBe("c2-2,c2-3");
    d.stop();
  });

  it("prev() while paused moves one scene and stays paused; history is bounded", async () => {
    const { host, entered } = makeHost();
    const { api } = makeApi([{ chapters: [chapter("c1", 80)], empty: false }]);
    const d = new Director({ api, host, config, now: () => Date.now() });
    d.start();
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 30; i++) {
      d.next();
      await vi.advanceTimersByTimeAsync(0);
    }
    d.pause("user");
    let backs = 0;
    while (d.prev()) {
      await vi.advanceTimersByTimeAsync(0);
      backs++;
    }
    expect(backs).toBe(24);
    const n = entered.length;
    await vi.advanceTimersByTimeAsync(TEMPO_MS.normal * 3);
    expect(entered).toHaveLength(n);
    expect(d.pauseReasons).toEqual(["user"]);
    d.stop();
  });

  it("screen wake leaves this display's own pause in place", async () => {
    const { host, entered } = makeHost();
    const { api } = makeApi([{ chapters: [chapter("c1", 8)], empty: false }]);
    const renderingPaused = vi.fn();
    const d = new Director({ api, host, config, now: () => Date.now(), onPause: renderingPaused });
    try {
      d.start();
      await vi.advanceTimersByTimeAsync(0);
      d.pause("screen");
      d.pause("user");
      d.resume("screen");
      expect(d.pauseReasons).toEqual(["user"]);
      expect(renderingPaused.mock.calls).toEqual([[true]]);
      await vi.advanceTimersByTimeAsync(TEMPO_MS.normal * 2);
      expect(entered).toHaveLength(1);
      d.resume("user");
      await vi.advanceTimersByTimeAsync(TEMPO_MS.normal + 10);
      expect(entered).toHaveLength(2);
      expect(renderingPaused.mock.calls).toEqual([[true], [false]]);
    } finally { d.stop(); }
  });

  it("applies tempo and plan dwell weight", async () => {
    const { host, entered } = makeHost();
    const { api } = makeApi([{ chapters: [chapter("c1", 10)], empty: false }]);
    const d = new Director({ api, host, config: { ...config, settings: { ...config.settings, tempo: "livleg" } }, now: () => Date.now() });
    d.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(TEMPO_MS.livleg + 5);
    expect(entered).toHaveLength(2);
    // a tempo change applies from the next scene on
    d.updateSettings({ ...config.settings, tempo: "roleg" });
    await vi.advanceTimersByTimeAsync(TEMPO_MS.livleg + 5);
    expect(entered).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(TEMPO_MS.roleg - 100);
    expect(entered).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(200);
    expect(entered).toHaveLength(4);
    d.stop();
  });

  it("pages the programme with ?after= the last chapter id", async () => {
    const { host } = makeHost();
    const { api, calls } = makeApi([
      { chapters: [chapter("c1", 2)], empty: false },
      { chapters: [chapter("c2", 2)], empty: false },
      { chapters: [chapter("c3", 2)], empty: false },
    ]);
    const d = new Director({ api, host, config, now: () => Date.now() });
    d.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(TEMPO_MS.normal * 2 + 50);
    expect(calls.slice(0, 3)).toEqual([null, "c1", "c2"]);
    d.stop();
  });

  it("shows the empty state", async () => {
    const { host } = makeHost();
    const { api } = makeApi([{ chapters: [], empty: true }]);
    const states: string[] = [];
    const d = new Director({ api, host, config, now: () => Date.now(), onState: (s) => states.push(s) });
    d.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(states).toContain("empty");
    d.stop();
  });

  it("stops on an unknown frame", async () => {
    const { host, entered } = makeHost();
    const { api } = makeApi([new ApiError(404, "unknown_frame")]);
    const states: string[] = [];
    const d = new Director({ api, host, config, now: () => Date.now(), onState: (s) => states.push(s) });
    d.start();
    await vi.advanceTimersByTimeAsync(120000);
    expect(states).toEqual(["unknown_frame"]);
    expect(entered).toHaveLength(0);
  });

  it("keeps playing recent chapters when offline", async () => {
    const { host, entered } = makeHost();
    const { api } = makeApi([{ chapters: [chapter("c1", 2)], empty: false }, new ApiError(0, null)]);
    const states: string[] = [];
    const d = new Director({ api, host, config, now: () => Date.now(), onState: (s) => states.push(s) });
    d.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(TEMPO_MS.normal * 3 + 100);
    expect(states).toContain("offline");
    expect(entered.length).toBeGreaterThanOrEqual(3);
    expect(entered.every((p) => p.photos[0]!.id.startsWith("c1"))).toBe(true);
    d.stop();
  });

  it("show_new jumps to the newest 'new' chapter", async () => {
    const { host, entered } = makeHost();
    const { api } = makeApi([
      { chapters: [chapter("c1", 8)], empty: false },
      { chapters: [chapter("m1", 2), chapter("n1", 2, "new")], empty: false },
    ]);
    const d = new Director({ api, host, config, now: () => Date.now() });
    d.start();
    await vi.advanceTimersByTimeAsync(0);
    d.showNew();
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(entered[entered.length - 1]!.photos[0]!.id).toBe("n1-0");
    d.stop();
  });

  it("manual mode (autoplay off) only advances on next()", async () => {
    const { host, entered } = makeHost();
    const { api } = makeApi([{ chapters: [chapter("c1", 6)], empty: false }]);
    const d = new Director({ api, host, config, autoplay: false, now: () => Date.now() });
    d.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(TEMPO_MS.roleg * 5);
    expect(entered).toHaveLength(1);
    const p = d.advance("cut");
    await vi.advanceTimersByTimeAsync(0);
    await p;
    expect(entered).toHaveLength(2);
    d.stop();
  });
});
