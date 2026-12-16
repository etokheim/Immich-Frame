import { describe, expect, it } from "vitest";
import type { Chapter, FrameSettings, KioskDevice } from "@frame/shared";
import {
  DEFAULT_FRAME_SETTINGS, effectiveSettings, patchOverrides, resolveAppearance, resolveEvening, themeScheme, upgradeSettings,
} from "@frame/shared";
import { bestMatch } from "../src/engine/affinity.js";
import { ControlState, dimLayers, statusReport } from "../src/engine/control.js";
import { deviceId, loadDevice, mergeDevice, saveDevice } from "../src/engine/device.js";
import { themeCss } from "../src/engine/stage.js";

/** 2026-12-14 at local Oslo time hh:mm (UTC+1 in December). */
const oslo = (hh: number, mm: number) => new Date(Date.UTC(2026, 11, 14, hh - 1, mm));
const frame: FrameSettings = { ...DEFAULT_FRAME_SETTINGS, themeId: "galleriveggen", evening: { ...DEFAULT_FRAME_SETTINGS.evening, themeId: "kino" } };

class MemStore {
  m = new Map<string, string>();
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
}

describe("per-device settings: inheritance and precedence (decision 0019)", () => {
  it("unset overrides inherit the frame's shared defaults", () => {
    const eff = effectiveSettings(frame, {});
    expect(eff).toEqual(upgradeSettings(frame));
    expect(effectiveSettings(frame, null)).toEqual(upgradeSettings(frame));
  });

  it("set overrides win for this device only, and the frame object is untouched", () => {
    const before = structuredClone(frame);
    const a = effectiveSettings(frame, { themeId: "stille", tempo: "roleg", motion: "ingen", appearance: "dark", evening: "never", dim: 0.5, timeZone: "Europe/Stockholm" });
    const b = effectiveSettings(frame, {});
    expect(a).toMatchObject({ themeId: "stille", tempo: "roleg", motion: "ingen", timeZone: "Europe/Stockholm", appearance: { mode: "dark" }, evening: { mode: "never", dim: 0.5 } });
    expect(b).toMatchObject({ themeId: "galleriveggen", tempo: "normal", motion: "full", timeZone: "Europe/Oslo", appearance: { mode: "schedule" } });
    expect(frame).toEqual(before);
  });

  it("a device theme override drops the frame-wide evening theme on that device only", () => {
    expect(effectiveSettings(frame, { themeId: "stille" }).evening.themeId).toBeNull();
    expect(effectiveSettings(frame, { tempo: "livleg" }).evening.themeId).toBe("kino");
  });

  it("patches: null clears (back to inherit), undefined keeps, unknown keys are dropped", () => {
    const cur = { themeId: "stille", tempo: "roleg" as const };
    expect(patchOverrides(cur, { tempo: null, motion: "ingen" })).toEqual({ themeId: "stille", motion: "ingen" });
    expect(patchOverrides(cur, { bogus: 1 } as never)).toEqual(cur);
  });

  it("a device time zone moves its schedules", () => {
    const eff = effectiveSettings(frame, { timeZone: "UTC" });
    // 20:30 in Oslo is 19:30 UTC: evening in Oslo, not yet on the UTC device
    expect(resolveEvening(upgradeSettings(frame), oslo(20, 30))).toBe(true);
    expect(resolveEvening(eff, oslo(20, 30))).toBe(false);
  });
});

describe("appearance is separate from evening", () => {
  const s = (mode: NonNullable<FrameSettings["appearance"]>["mode"], evening: FrameSettings["evening"]["mode"] = "never") =>
    upgradeSettings({ ...frame, appearance: { mode }, evening: { ...frame.evening, mode: evening } });

  it("resolves each source, falling back to the evening window while a signal is unknown", () => {
    expect(resolveAppearance(s("light"), oslo(23, 0))).toBe("light");
    expect(resolveAppearance(s("dark"), oslo(12, 0))).toBe("dark");
    expect(resolveAppearance(s("schedule"), oslo(12, 0))).toBe("light");
    expect(resolveAppearance(s("schedule"), oslo(21, 0))).toBe("dark");
    expect(resolveAppearance(s("system"), oslo(12, 0), { systemDark: true })).toBe("dark");
    expect(resolveAppearance(s("system"), oslo(21, 0), { systemDark: false })).toBe("light");
    expect(resolveAppearance(s("system"), oslo(21, 0))).toBe("dark");
    expect(resolveAppearance(s("home_assistant"), oslo(12, 0), { haScheme: "dark" })).toBe("dark");
    expect(resolveAppearance(s("home_assistant"), oslo(12, 0), { haScheme: null })).toBe("light");
    expect(resolveAppearance(s("light"), oslo(12, 0), { preview: "dark" })).toBe("dark");
  });

  it("HA's evening command dims but does not change the appearance", () => {
    const settings = s("light", "schedule");
    const c = new ControlState({ evening: true }, () => settings, () => oslo(12, 0));
    expect(c.isEvening()).toBe(true);
    expect(c.wantedScheme()).toBe("light");
  });

  it("a theme with one scheme keeps it", () => {
    expect(themeScheme(["light", "dark"], "light", "dark")).toBe("dark");
    expect(themeScheme(["dark"], "dark", "light")).toBe("dark");
    expect(themeScheme(undefined, "light", "dark")).toBe("light");
  });

  it("settings stored before the split follow their evening mode", () => {
    for (const [evening, mode] of [["schedule", "schedule"], ["system", "system"], ["home_assistant", "home_assistant"], ["always", "dark"], ["never", "light"]] as const) {
      const old: Partial<FrameSettings> = { ...frame, evening: { ...frame.evening, mode: evening } };
      delete old.appearance;
      expect(upgradeSettings(old).appearance).toEqual({ mode });
    }
    // evening.enabled from before modes existed
    expect(upgradeSettings({ evening: { enabled: false } } as never).appearance).toEqual({ mode: "light" });
  });

  it("evening dims photos and paper, never a dark wall; a light wall takes half", () => {
    expect(dimLayers(1, "light")).toEqual({ overlay: 0, photo: 1 });
    expect(dimLayers(0.6, "dark")).toEqual({ overlay: 0, photo: 0.6 });
    const light = dimLayers(0.6, "light");
    expect(light.overlay).toBeCloseTo(0.2);
    // photos still end at the level: overlay × filter
    expect((1 - light.overlay) * light.photo).toBeCloseTo(0.6);
  });

  it("injects the dim rule for the theme's paper only", () => {
    const css = themeCss("galleriveggen", ".x{}", ".gv-print");
    expect(css).toContain('.k-root[data-dimmed] [data-theme="galleriveggen"] :is(.gv-print) { filter: brightness(var(--k-photo-dim, 1)); }');
    expect(themeCss("kino", undefined, undefined)).toContain(":is(img)");
  });

  it("a dark appearance only hands chapters to themes that can be dark", () => {
    const ms = [
      { id: "bursdag", tone: "light" as const, schemes: ["light" as const], affinities: [{ collection: "birthday" as const, score: 1 }] },
      { id: "galleriveggen", tone: "light" as const, schemes: ["light" as const, "dark" as const], affinities: [{ collection: "on_this_day" as const, score: 1 }] },
    ];
    const ch = (kind: Chapter["info"]["kind"]) => ({ id: "c", info: { kind, title: "t" }, photos: [] }) as unknown as Chapter;
    expect(bestMatch(ms, ch("birthday"), "stille", { darkOnly: true })).toBeNull();
    expect(bestMatch(ms, ch("on_this_day"), "stille", { darkOnly: true })).toBe("galleriveggen");
    expect(bestMatch(ms, ch("birthday"), "stille")).toBe("bursdag");
  });
});

describe("device identity and the local cache", () => {
  it("creates one stable id per browser", () => {
    const store = new MemStore();
    const id = deviceId(store);
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(deviceId(store)).toBe(id);
    expect(deviceId(null)).toBeNull();
  });

  it("keeps offline changes until the server has them, else takes the newer record", () => {
    const store = new MemStore();
    const server: KioskDevice = { id: "dev12345", name: "Eining 1", overrides: { tempo: "livleg" }, updatedAt: "2026-12-14T10:00:00Z" };
    saveDevice("f", { device: { ...server, overrides: { tempo: "roleg", motion: "ingen" } }, pending: { tempo: "roleg", motion: "ingen" } }, store);
    const merged = mergeDevice(server, loadDevice("f", store));
    expect(merged!.device.overrides).toEqual({ tempo: "roleg", motion: "ingen" });
    expect(merged!.pending).toEqual({ tempo: "roleg", motion: "ingen" });
    // no pending: the newer copy wins (offline boot from an older SW config snapshot)
    const local = { device: { ...server, overrides: { motion: "redusert" as const }, updatedAt: "2026-12-14T11:00:00Z" }, pending: null };
    expect(mergeDevice(server, local)!.device.overrides).toEqual({ motion: "redusert" });
    expect(mergeDevice({ ...server, updatedAt: "2026-12-14T12:00:00Z" }, local)!.device.overrides).toEqual({ tempo: "livleg" });
    // without a server record (offline) the local copy holds
    expect(mergeDevice(undefined, local)).toBe(local);
  });

  it("reports the device and its scheme", () => {
    const r = statusReport({ viewport: { width: 1, height: 1, dpr: 1 }, themeId: "stille", chapter: null, visibleAssetIds: [], fps: null, userAgent: "", evening: true, deviceId: "dev12345", scheme: "dark" });
    expect(r).toMatchObject({ deviceId: "dev12345", scheme: "dark", evening: true });
  });
});
