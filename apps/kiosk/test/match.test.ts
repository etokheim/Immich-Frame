import { describe, expect, it } from "vitest";
import type { Chapter, FramePhoto } from "@frame/shared";
import type { ThemeModule } from "@frame/theme-api";
import { affinityScore, matchTheme } from "../src/engine/match.js";
import { ThemeRuntime } from "../src/engine/stage.js";
import { builtinThemes } from "../src/themes.js";

function ph(id: string, takenAt: string | null): FramePhoto {
  return { id, src: "", width: 3, height: 2, takenAt, thumbhash: null, albumId: "a", albumName: "A", activityEnabled: true, uploader: null, people: [], place: null, isNew: false, focus: null };
}
function chapter(kind: Chapter["info"]["kind"], years: Array<number | null>, id = "c"): Chapter {
  return {
    id,
    info: { kind, title: kind === "mix" ? null : "T", subtitle: null, occasion: null, yearsAgo: [], person: null, uploader: null, album: null, yearRange: null },
    photos: years.map((y, i) => ph(`${id}-${i}`, y === null ? null : `${y}-05-01T10:00:00`)),
    themeOverride: null,
  };
}
const theme = (id: string, role: "main" | "chapter", tone: "light" | "dark", affinities: ThemeModule["manifest"]["affinities"]): ThemeModule => ({
  manifest: { id, name: id, description: "", version: "1", apiVersion: 1, backend: "dom", role, affinities, tone, verified: true },
  create: () => ({}) as never,
});

describe("content matching («Tilpass tema til bileta»)", () => {
  it("scores collection and «mostly older than» affinities", () => {
    expect(affinityScore({ collection: "vintage", score: 0.9 }, chapter("vintage", [1980]))).toBe(0.9);
    expect(affinityScore({ collection: "vintage", score: 0.9 }, chapter("mix", [1980]))).toBe(0);
    expect(affinityScore({ takenBefore: 2000, score: 0.8 }, chapter("mix", [1980, 1985, 1990, 2010]))).toBe(0.8);
    expect(affinityScore({ takenBefore: 2000, score: 0.8 }, chapter("mix", [1980, 2005, 2010, null]))).toBe(0);
    expect(affinityScore({ takenBefore: 2000, score: 0.8 }, chapter("mix", [null]))).toBe(0);
  });

  it("hands old photos to Lysbilete but never swaps one main theme for another", () => {
    expect(matchTheme(chapter("vintage", [1979, 1988]), builtinThemes)).toBe("lysbilete");
    expect(matchTheme(chapter("mix", [1979, 1988, 1992]), builtinThemes)).toBe("lysbilete");
    // Galleriveggen and Kino have affinities too, but they are main themes: no match
    expect(matchTheme(chapter("on_this_day", [2019]), builtinThemes)).toBeNull();
    expect(matchTheme(chapter("mix", [2019, 2020]), builtinThemes)).toBeNull();
    // in the evening only dark chapter themes may take over
    const light = { jul: theme("jul", "chapter", "light", [{ collection: "vintage", score: 1 }]) };
    expect(matchTheme(chapter("vintage", [1980]), light)).toBe("jul");
    expect(matchTheme(chapter("vintage", [1980]), light, { dark: true })).toBeNull();
  });

  it("selects the matched theme only with matchContent on, below overrides, and at most every few minutes", () => {
    let now = Date.parse("2026-12-14T12:00:00Z");
    const settings = { themeId: "stille", matchContent: true };
    let forced: string | null = null;
    const rt = new ThemeRuntime({
      stage: {} as never,
      modules: builtinThemes,
      services: { now: () => new Date(now) } as never,
      settings: { tempo: "normal", motion: "full", captions: true },
      images: {} as never,
      config: () => ({ albumThemes: {}, settings }) as never,
      forcedTheme: () => forced,
      eveningTheme: () => null,
    });
    expect(rt.select(chapter("mix", [2020]))).toBe("stille");
    expect(rt.select(chapter("vintage", [1980], "v1"))).toBe("lysbilete");
    // the same chapter again (history) keeps its match; a second vintage chapter one minute later does not
    expect(rt.select(chapter("vintage", [1980], "v1"))).toBe("lysbilete");
    now += 60_000;
    expect(rt.select(chapter("vintage", [1980], "v2"))).toBe("stille");
    now += 2 * 60_000;
    expect(rt.select(chapter("vintage", [1980], "v1"))).toBe("lysbilete");
    now += 60_000;
    expect(rt.select(chapter("vintage", [1980], "v2"))).toBe("lysbilete");
    // an HA theme command wins; switching matchContent off keeps the main theme
    forced = "kino";
    now += 10 * 60_000;
    expect(rt.select(chapter("vintage", [1980], "v4"))).toBe("kino");
    forced = null;
    settings.matchContent = false;
    expect(rt.select(chapter("vintage", [1980], "v5"))).toBe("stille");
  });
});
