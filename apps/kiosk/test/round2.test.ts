import { describe, expect, it, vi } from "vitest";
import type { Chapter, FramePhoto, FrameSettings, KioskConfig, ProgrammePage } from "@frame/shared";
import { DEFAULT_FRAME_SETTINGS } from "@frame/shared";
import type { SceneHandle, ThemeInstance } from "@frame/theme-api";
import { ControlState, haSchemeMessage, haScreenPausedMessage, schemeParam } from "../src/engine/control.js";
import { Director, type ThemeHost } from "../src/engine/director.js";

const oslo = (hh: number, mm = 0) => new Date(Date.UTC(2026, 11, 14, hh - 1, mm));
const withMode = (mode: FrameSettings["evening"]["mode"]): FrameSettings => ({ ...DEFAULT_FRAME_SETTINGS, evening: { ...DEFAULT_FRAME_SETTINGS.evening, mode } });

describe("evening resolution in the kiosk", () => {
  it("follows the device colour scheme in system mode, falling back to the schedule while unknown", () => {
    let now = oslo(12);
    const c = new ControlState(undefined, () => withMode("system"), () => now);
    expect(c.isEvening()).toBe(false);
    c.systemDark = true;
    expect(c.isEvening()).toBe(true);
    now = oslo(22);
    c.systemDark = false;
    expect(c.isEvening()).toBe(false);
    c.systemDark = null;
    expect(c.isEvening()).toBe(true);
  });

  it("follows Home Assistant's scheme in HA mode and ignores the device scheme", () => {
    const c = new ControlState(undefined, () => withMode("home_assistant"), () => oslo(12));
    c.systemDark = true;
    expect(c.isEvening()).toBe(false);
    c.haScheme = "dark";
    expect(c.isEvening()).toBe(true);
    c.haScheme = "light";
    expect(c.isEvening()).toBe(false);
  });

  it("lets the persisted HA override win over every mode, and the preview force win over both", () => {
    const c = new ControlState({ evening: false, theme: null, dim: null, paused: false }, () => withMode("always"), () => oslo(12));
    expect(c.isEvening()).toBe(false);
    c.apply({ cmd: "evening", value: null });
    expect(c.isEvening()).toBe(true);
    c.previewEvening = false;
    expect(c.isEvening()).toBe(false);
    const never = new ControlState({ evening: true, theme: null, dim: null, paused: false }, () => withMode("never"), () => oslo(12));
    expect(never.isEvening()).toBe(true);
  });

  it("reads ?scheme= and validates HA messages by origin and shape", () => {
    expect(schemeParam("?scheme=dark")).toBe("dark");
    expect(schemeParam("?preview=1&scheme=light")).toBe("light");
    expect(schemeParam("?scheme=auto")).toBeNull();
    const allowed = ["https://ha.example.invalid"];
    const msg = (origin: string, data: unknown) => haSchemeMessage({ origin, data }, allowed);
    expect(msg("https://ha.example.invalid", { type: "immich-family-frame:scheme", scheme: "dark" })).toBe("dark");
    expect(msg("https://evil.example.invalid", { type: "immich-family-frame:scheme", scheme: "dark" })).toBeNull();
    expect(msg("https://ha.example.invalid", { type: "other", scheme: "dark" })).toBeNull();
    expect(msg("https://ha.example.invalid", { type: "immich-family-frame:scheme", scheme: "dim" })).toBeNull();
    expect(msg("https://ha.example.invalid", "dark")).toBeNull();
  });
  it("accepts explicit screen pause values only from the allowlisted parent", () => {
    const parent = {} as Window;
    const origin = "https://ha.example.invalid";
    const event = { source: parent, origin, data: { type: "immich-family-frame:screen-pause", paused: true } };
    expect(haScreenPausedMessage(event, parent, [origin])).toBe(true);
    expect(haScreenPausedMessage({ ...event, data: { ...event.data, paused: false } }, parent, [origin])).toBe(false);
    expect(haScreenPausedMessage({ ...event, source: {} as Window }, parent, [origin])).toBeNull();
    expect(haScreenPausedMessage({ ...event, origin: "https://another.example.invalid" }, parent, [origin])).toBeNull();
    expect(haScreenPausedMessage({ ...event, data: { ...event.data, paused: "false" } }, parent, [origin])).toBeNull();
  });
});

function photo(id: string): FramePhoto {
  return { id, src: `/p/${id}`, width: 4, height: 3, takenAt: null, thumbhash: null, albumId: "a", albumName: "A", activityEnabled: false,
    uploader: null, people: [], place: null, isNew: false, focus: null };
}
function chapter(id: string, ids: string[]): Chapter {
  return { id, info: { kind: "mix", title: null, subtitle: null, occasion: null, yearsAgo: [], person: null, uploader: null, album: null, yearRange: null },
    photos: ids.map(photo), themeOverride: null };
}

describe("hidden photos in the director", () => {
  it("drops hidden photos from queued chapters and skips a scene that shows one", async () => {
    vi.useFakeTimers();
    try {
      const entered: string[][] = [];
      const instance: ThemeInstance = {
        planScenes: (c) => c.photos.map((p) => ({ kind: "k", photos: [p], dwell: 1 })),
        enter: async (plan) => {
          entered.push(plan.photos.map((p) => p.id));
          return { plan, photoElements: () => plan.photos.map((p) => ({ photo: p, el: {} as HTMLElement })), destroy: () => {} } satisfies SceneHandle;
        },
        resize: () => {}, chromeVars: () => ({}), dispose: () => {},
      };
      const host: ThemeHost & { currentId: string | null; instance: ThemeInstance | null } = {
        currentId: null, instance: null, animationRoot: null,
        select: () => "t",
        async switchTo(id) { host.currentId = id; host.instance = instance; return instance; },
        preload: async () => {},
      };
      const page: ProgrammePage = { chapters: [chapter("c1", ["a", "b", "c"]), chapter("c2", ["d", "e"]), chapter("c3", ["f"])], empty: false };
      const config = { settings: DEFAULT_FRAME_SETTINGS } as KioskConfig;
      const d = new Director({ api: { programme: vi.fn().mockResolvedValueOnce(page).mockResolvedValue({ chapters: [], empty: false }), shown: vi.fn(async () => {}) }, host, config, now: () => Date.now() });
      d.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(entered).toEqual([["a"]]);
      // "a" is on screen, "b" is planned next and "e" is queued in the next chapter.
      expect(d.dropAssets(["a", "b", "e"])).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(60_000);
      d.stop();
      const shown = entered.flat();
      expect(shown.slice(0, 4)).toEqual(["a", "c", "d", "f"]);
      expect(shown).not.toContain("b");
      expect(shown).not.toContain("e");
      expect(d.dropAssets([])).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
