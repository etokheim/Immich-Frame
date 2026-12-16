import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Chapter, FramePhoto, FrameSettings, KioskConfig, ProgrammePage } from "@frame/shared";
import { DEFAULT_FRAME_SETTINGS } from "@frame/shared";
import type { SceneHandle, ScenePlan, ThemeInstance, ThemeModule } from "@frame/theme-api";
import { ControlState, statusReport } from "../src/engine/control.js";
import { Director, TEMPO_MS, type ThemeHost } from "../src/engine/director.js";
import { ThemeRuntime, type Stage } from "../src/engine/stage.js";

// a frame that switches to Kino in the evening (Kveldstema; new frames default to none, decision 0019)
const settings: FrameSettings = { ...DEFAULT_FRAME_SETTINGS, evening: { ...DEFAULT_FRAME_SETTINGS.evening, themeId: "kino" } };
/** 2026-12-14 at local Oslo time hh:mm (UTC+1 in December). */
const oslo = (hh: number, mm: number, ss = 0) => new Date(Date.UTC(2026, 11, 14, hh - 1, mm, ss));

describe("ControlState (HA overrides)", () => {
  it("follows the schedule without overrides", () => {
    let now = oslo(19, 59);
    const c = new ControlState(undefined, () => settings, () => now);
    expect(c.isEvening()).toBe(false);
    expect(c.brightness(false)).toBe(1);
    now = oslo(20, 0);
    expect(c.isEvening()).toBe(true);
    expect(c.brightness(true)).toBe(settings.evening.dim);
    now = oslo(6, 59);
    expect(c.isEvening()).toBe(true);
    now = oslo(7, 0);
    expect(c.isEvening()).toBe(false);
    expect(c.paused).toBe(false);
    expect(c.forcedTheme).toBeNull();
  });

  it("seeds from persisted overrides at boot", () => {
    const now = oslo(12, 0);
    const c = new ControlState({ evening: true, theme: "kino", dim: 0.4, paused: true }, () => settings, () => now);
    expect(c.isEvening()).toBe(true);
    expect(c.forcedTheme).toBe("kino");
    expect(c.brightness(true)).toBe(0.4);
    expect(c.paused).toBe(true);
    const off = new ControlState({ evening: false, theme: null, dim: null, paused: false }, () => settings, () => oslo(22, 0));
    expect(off.isEvening()).toBe(false);
    expect(off.brightness(false)).toBe(1);
  });

  it("ignores malformed overrides and clamps dim", () => {
    const c = new ControlState({ evening: "yes" as unknown as boolean, theme: "", dim: 7, paused: 1 as unknown as boolean }, () => settings, () => oslo(12, 0));
    expect(c.eveningOverride).toBeNull();
    expect(c.forcedTheme).toBeNull();
    expect(c.dim).toBe(1);
    expect(c.paused).toBe(false);
  });

  it("applies commands; evening null returns to the schedule", () => {
    const c = new ControlState(undefined, () => settings, () => oslo(12, 0));
    expect(c.apply({ cmd: "evening", value: true })).toMatchObject({ evening: true, dim: true });
    expect(c.isEvening()).toBe(true);
    c.apply({ cmd: "evening", value: null });
    expect(c.isEvening()).toBe(false);
    c.apply({ cmd: "theme", value: "kino" });
    expect(c.forcedTheme).toBe("kino");
    c.apply({ cmd: "theme", value: null });
    expect(c.forcedTheme).toBeNull();
    c.apply({ cmd: "dim", value: -2 });
    expect(c.dim).toBe(0);
    c.apply({ cmd: "pause" });
    expect(c.paused).toBe(true);
    c.apply({ cmd: "resume" });
    expect(c.paused).toBe(false);
  });
});

describe("status report", () => {
  it("includes the chapter kind and title", () => {
    const r = statusReport({
      viewport: { width: 1, height: 2, dpr: 1 },
      themeId: "kino",
      chapter: { id: "c1", info: { kind: "on_this_day", title: "Ein dag som i dag" } },
      visibleAssetIds: ["a"],
      fps: 50,
      userAgent: "ua",
      evening: true,
    });
    expect(r).toMatchObject({ chapterId: "c1", chapter: { kind: "on_this_day", title: "Ein dag som i dag" }, themeId: "kino", evening: true });
  });
  it("omits the chapter before the first scene", () => {
    const r = statusReport({ viewport: { width: 1, height: 2, dpr: 1 }, themeId: "g", chapter: null, visibleAssetIds: [], fps: null, userAgent: "", evening: false });
    expect(r.chapterId).toBeNull();
    expect(r).not.toHaveProperty("chapter");
  });
});

// ---------------------------------------------------------------- evening switch at a chapter boundary
function photo(id: string): FramePhoto {
  return {
    id, src: `/p/${id}`, width: 4, height: 3, takenAt: null, thumbhash: null, albumId: "a", albumName: "A", activityEnabled: false,
    uploader: null, people: [], place: null, isNew: false, focus: null,
  };
}
function chapter(id: string, n: number): Chapter {
  return {
    id,
    info: { kind: "mix", title: null, subtitle: null, occasion: null, yearsAgo: [], person: null, uploader: null, album: null, yearRange: null },
    photos: Array.from({ length: n }, (_, i) => photo(`${id}-${i}`)),
    themeOverride: null,
  };
}
function fakeTheme(id: string): ThemeModule {
  return {
    manifest: { id, name: id, description: "", version: "1", apiVersion: 1, backend: id === "kino" ? "gl" : "dom", role: "main", affinities: [], tone: id === "kino" ? "dark" : "light", verified: true },
    create: () => ({}) as ThemeInstance,
  };
}

describe("evening switch", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function run(overrides: KioskConfig["overrides"], command?: (c: ControlState) => void) {
    vi.setSystemTime(oslo(19, 59, 50));
    const config: KioskConfig = {
      frameId: "f", name: "F", locale: "nn", settings, overrides, frameUser: { id: "u", name: "U" }, buildId: "b", albumThemes: {}, now: new Date().toISOString(),
    };
    const ctl = new ControlState(config.overrides, () => config.settings, () => new Date());
    const runtime = new ThemeRuntime({
      stage: {} as Stage,
      modules: { galleriveggen: fakeTheme("galleriveggen"), kino: fakeTheme("kino") },
      services: {} as never,
      settings: { tempo: "normal", motion: "full", captions: true, scheme: "light" },
      images: {} as never,
      config: () => config,
      forcedTheme: () => ctl.forcedTheme,
      eveningTheme: () => (ctl.isEvening() ? config.settings.evening.themeId : null),
    });
    const entered: Array<{ theme: string; plan: ScenePlan }> = [];
    const instanceFor = (id: string): ThemeInstance => ({
      planScenes: (c) => c.photos.map((p) => ({ kind: "k", photos: [p], dwell: 1 })),
      enter: async (plan) => {
        entered.push({ theme: id, plan });
        return { plan, photoElements: () => [], destroy: () => {} } satisfies SceneHandle;
      },
      resize: () => {},
      chromeVars: () => ({}),
      dispose: () => {},
    });
    const host: ThemeHost & { currentId: string | null; instance: ThemeInstance | null } = {
      currentId: null,
      instance: null,
      animationRoot: null,
      select: (c) => runtime.select(c),
      async switchTo(id) {
        host.currentId = id;
        host.instance = instanceFor(id);
        return host.instance;
      },
      preload: async () => {},
    };
    const page: ProgrammePage = { chapters: [chapter("c1", 3), chapter("c2", 2), chapter("c3", 2)], empty: false };
    const api = { programme: vi.fn(async () => page), shown: vi.fn(async () => {}) };
    const d = new Director({ api, host, config, now: () => Date.now() });
    d.start();
    await vi.advanceTimersByTimeAsync(0);
    command?.(ctl);
    // c1 has 3 scenes; 20:00 passes during its second scene
    await vi.advanceTimersByTimeAsync(TEMPO_MS.normal * 3 + 50);
    d.stop();
    return entered.map((e) => `${e.theme}:${e.plan.photos[0]!.id}`);
  }

  it("switches Galleriveggen → Kino at the first chapter boundary after 20:00", async () => {
    const seq = await run(undefined);
    expect(seq.slice(0, 4)).toEqual(["galleriveggen:c1-0", "galleriveggen:c1-1", "galleriveggen:c1-2", "kino:c2-0"]);
  });

  it("a persisted HA evening=false override keeps the day theme", async () => {
    const seq = await run({ evening: false, theme: null, dim: null, paused: false });
    expect(seq[3]).toBe("galleriveggen:c2-0");
  });

  it("an HA evening=true command switches at the next chapter boundary, not mid-chapter", async () => {
    vi.setSystemTime(oslo(12, 0));
    const seq = await run({ evening: false, theme: null, dim: null, paused: false }, (c) => c.apply({ cmd: "evening", value: true }));
    expect(seq.slice(0, 4)).toEqual(["galleriveggen:c1-0", "galleriveggen:c1-1", "galleriveggen:c1-2", "kino:c2-0"]);
  });

  it("a persisted theme override wins from the first scene", async () => {
    const seq = await run({ evening: null, theme: "kino", dim: null, paused: false });
    expect(seq[0]).toBe("kino:c1-0");
  });
});
