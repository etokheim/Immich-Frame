import { describe, expect, it } from "vitest";
import { DEFAULT_FRAME_SETTINGS, type AdminFrame, type ImmichKey } from "@frame/shared";
import { nnAdmin } from "../src/i18n";
import { albumSummary, hostOf, initiallyCollapsed, keyLabel, overrideFromForm, overrideToForm, parseAppearance, PREVIEW_SIZES, previewScale, resolveAppearance } from "../src/logic";

const key = (frameCount: number): ImmichKey => ({ id: "k", immichUrl: "https://immich.example.no", frameUser: { id: "u", name: "Bileteramme" },
  createdAt: "2026-12-15T10:00:00Z", frameCount, frames: [] });
const frame = (over: Partial<AdminFrame> = {}): AdminFrame => ({
  id: "f", ownerId: "o", name: "Stova", settings: DEFAULT_FRAME_SETTINGS, immichUrl: "https://immich.example.no", configured: true,
  frameUser: { id: "u", name: "Bileteramme" }, credentialId: "k", albumMode: "all", albums: { total: 6, included: 4, excluded: 2, selected: 0 }, hiddenCount: 0,
  displayToken: "d", displayUrl: "https://frame.example.no/f/d", controlToken: "c", controlYaml: "", syncedAt: "2026-12-15T10:00:00Z", syncError: null,
  lastSync: { at: "2026-12-15T10:00:00Z", result: { assets: 40, added: 0 }, error: null }, devices: [],
  status: { receivedAt: "2026-12-15T10:00:00Z", viewport: { width: 1, height: 1, dpr: 1 }, themeId: "galleriveggen", chapterId: null, visibleAssetIds: [], fps: null, userAgent: "", evening: false },
  ...over,
});

describe("saved key labels", () => {
  it("shows the Immich user, host and usage, never a secret", () => {
    expect(keyLabel(key(0))).toBe("Bileteramme · immich.example.no · ikkje i bruk");
    expect(keyLabel(key(1))).toBe("Bileteramme · immich.example.no · brukt av 1 ramme");
    expect(keyLabel(key(3))).toBe("Bileteramme · immich.example.no · brukt av 3 rammer");
    expect(hostOf("not a url")).toBe("not a url");
  });
});

describe("album summary", () => {
  it("describes all-with-exclusions and explicit selection", () => {
    expect(albumSummary(frame())).toBe("Alle album unnateke 2");
    expect(albumSummary(frame({ albums: { total: 6, included: 6, excluded: 0, selected: 0 } }))).toBe("Alle album");
    expect(albumSummary(frame({ albumMode: "selected", albums: { total: 6, included: 3, excluded: 0, selected: 3 } }))).toBe("3 valde album");
    expect(albumSummary(frame({ albumMode: "selected", albums: { total: 6, included: 1, excluded: 0, selected: 1 } }))).toBe("1 valt album");
  });
});

describe("collapsed sections", () => {
  it("collapses settled sections on a fully set-up frame", () => {
    expect(initiallyCollapsed(frame())).toEqual({ immich: true, album: true, "home-assistant": true });
  });
  it("keeps everything open during setup", () => {
    expect(initiallyCollapsed(frame({ status: null }))).toEqual({ immich: false, album: false, "home-assistant": false });
    expect(initiallyCollapsed(frame({ configured: false, syncedAt: null }))).toEqual({ immich: false, album: false, "home-assistant": false });
  });
  it("keeps a section with a problem open", () => {
    expect(initiallyCollapsed(frame({ lastSync: { at: "x", result: null, error: "Immich returned HTTP 401" } }))).toMatchObject({ immich: false, album: false });
    expect(initiallyCollapsed(frame({ albums: { total: 6, included: 0, excluded: 6, selected: 0 } }))).toMatchObject({ immich: true, album: false });
  });
});

describe("appearance", () => {
  it("defaults to the system and resolves it", () => {
    expect(parseAppearance(null)).toBe("system");
    expect(parseAppearance("dark")).toBe("dark");
    expect(parseAppearance("purple")).toBe("system");
    expect(resolveAppearance("system", true)).toBe("dark");
    expect(resolveAppearance("system", false)).toBe("light");
    expect(resolveAppearance("light", true)).toBe("light");
  });
});

describe("preview sizes", () => {
  it("fits the width and caps the height", () => {
    const [surface, wide, portrait] = PREVIEW_SIZES;
    expect(previewScale(surface!, 720, 1000)).toBe(0.5);
    expect(previewScale(wide!, 2560, 2000)).toBe(1);
    expect(previewScale(portrait!, 800, 512)).toBe(0.5);
    expect(previewScale(portrait!, 0, 512)).toBe(0);
  });
});

describe("catalog", () => {
  it("has a label and hint for every evening mode", () => {
    for (const m of ["schedule", "system", "home_assistant", "always", "never"]) {
      expect(nnAdmin).toHaveProperty(`theme.eveningMode.${m}`);
      expect(nnAdmin).toHaveProperty(`theme.eveningHint.${m}`);
    }
  });
});

describe("device overrides in the form", () => {
  it("keeps «Av» for live photos apart from «Standard»", () => {
    expect(overrideToForm(undefined)).toBe("");
    expect(overrideToForm(false)).toBe("false");
    expect(overrideFromForm("livePhotos", "false")).toBe(false);
    expect(overrideFromForm("livePhotos", "true")).toBe(true);
    expect(overrideFromForm("livePhotos", "")).toBeNull();
  });
  it("sends the other overrides as numbers and strings as before", () => {
    expect(overrideFromForm("dim", "0.8")).toBe(0.8);
    expect(overrideFromForm("tempo", "roleg")).toBe("roleg");
    expect(overrideToForm(0.8)).toBe("0.8");
  });
});
