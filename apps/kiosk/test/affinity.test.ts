import { describe, expect, it } from "vitest";
import type { Chapter, ChapterInfo, FrameSettings, KioskConfig } from "@frame/shared";
import { DEFAULT_FRAME_SETTINGS } from "@frame/shared";
import type { ThemeInstance, ThemeManifest, ThemeModule } from "@frame/theme-api";
import galleriveggen from "@frame/theme-galleriveggen";
import kino from "@frame/theme-kino";
import jul from "@frame/theme-jul";
import { affinityFit, bestMatch, MATCH_GAP_MS, MatchLimiter, themeScore } from "../src/engine/affinity.js";
import { ThemeRuntime, type Stage } from "../src/engine/stage.js";
import { builtinThemes } from "../src/themes.js";

function chapter(id: string, info: Partial<ChapterInfo> = {}): Chapter {
  return {
    id,
    info: { kind: "mix", title: null, subtitle: null, occasion: null, yearsAgo: [], person: null, uploader: null, album: null, yearRange: null, ...info },
    photos: [],
    themeOverride: null,
  };
}
const christmas = (id = "jul") => chapter(id, { kind: "occasion", occasion: "christmas", title: "God jul" });
const birthday = (id = "bd") => chapter(id, { kind: "birthday", occasion: "birthday", title: "Ingrid fyller 7", person: { id: "b", name: "Ingrid" } });
const constitution = chapter("17mai", { kind: "occasion", occasion: "constitution_day", title: "Gratulerer med dagen" });

const manifest = (id: string, affinities: ThemeManifest["affinities"], tone: "light" | "dark" = "light") => ({ id, affinities, tone });

describe("affinity matching", () => {
  it("fits an affinity only when every condition it names holds", () => {
    expect(affinityFit({ occasion: "christmas", score: 1 }, christmas())).toBe(1);
    expect(affinityFit({ occasion: "christmas", score: 1 }, constitution)).toBe(0);
    expect(affinityFit({ collection: "birthday", score: 0.9 }, birthday())).toBe(0.9);
    expect(affinityFit({ collection: "occasion", occasion: "constitution_day", score: 1 }, christmas())).toBe(0);
    expect(affinityFit({ takenBefore: 2000, score: 1 }, chapter("v", { kind: "vintage", yearRange: [1971, 1989] }))).toBe(1);
    expect(affinityFit({ takenBefore: 2000, score: 1 }, chapter("v", { kind: "vintage", yearRange: [1971, 2004] }))).toBe(0);
    expect(affinityFit({ score: 1 }, christmas())).toBe(0);
  });

  it("hands Christmas to Jul, birthdays to Bursdag, and nothing else to either", () => {
    const ms = [manifest("galleriveggen", galleriveggen.manifest.affinities), manifest("kino", kino.manifest.affinities, "dark"), manifest("jul", [{ occasion: "christmas", score: 1 }], "dark"), manifest("bursdag", [{ occasion: "birthday", score: 1 }, { collection: "birthday", score: 1 }])];
    expect(bestMatch(ms, christmas(), "galleriveggen")).toBe("jul");
    expect(bestMatch(ms, birthday(), "galleriveggen")).toBe("bursdag");
    expect(bestMatch(ms, constitution, "galleriveggen")).toBeNull();
    expect(bestMatch(ms, chapter("m"), "galleriveggen")).toBeNull();
    // a generic affinity of another main theme never takes a chapter from the owner's choice
    expect(bestMatch(ms, chapter("otd", { kind: "on_this_day", title: "Ein dag som i dag" }), "kino")).toBeNull();
    // already the main theme: nothing to hand over
    expect(bestMatch(ms, christmas(), "jul")).toBeNull();
    // evening: only a dark matched theme may take over
    expect(bestMatch(ms, christmas(), "kino", { darkOnly: true })).toBe("jul");
    expect(bestMatch(ms, birthday(), "kino", { darkOnly: true })).toBeNull();
  });

  it("uses the built-in manifests", () => {
    expect(themeScore(builtinThemes.jul!.manifest, christmas())).toBe(1);
    expect(themeScore(builtinThemes.jul!.manifest, birthday())).toBe(0);
    const ny = chapter("ny", { kind: "occasion", occasion: "new_year", title: "Godt nyttår" });
    const all = Object.values(builtinThemes).map((m) => m.manifest);
    expect(bestMatch(all, ny, "galleriveggen")).toBe("nyttar");
    expect(bestMatch(all, ny, "kino", { darkOnly: true })).toBe("nyttar");
    expect(bestMatch(all, christmas(), "galleriveggen")).toBe("jul");
    if (builtinThemes.bursdag) {
      expect(themeScore(builtinThemes.bursdag.manifest, birthday())).toBe(1);
      expect(themeScore(builtinThemes.bursdag.manifest, christmas())).toBe(0);
    }
    for (const m of Object.values(builtinThemes)) expect(themeScore(m.manifest, chapter("mix"))).toBeLessThan(0.95);
  });

  it("hands vintage and pre-2000 chapters to Lysbilete, keeps it out of new ones and lets Jul win Christmas", () => {
    const ms = Object.values(builtinThemes).map((m) => m.manifest);
    const old = chapter("v", { kind: "vintage", yearRange: [1979, 1988] });
    expect(bestMatch(ms, old, "galleriveggen")).toBe("lysbilete");
    // an on-this-day chapter of only pre-2000 photos is projected too (Galleriveggen's own 0.9 is a preference)
    const oldOtd = chapter("otd", { kind: "on_this_day", yearRange: [1984, 1996] });
    expect(bestMatch(ms, oldOtd, "galleriveggen")).toBe("lysbilete");
    expect(bestMatch(ms, oldOtd, "stille")).toBe("lysbilete");
    expect(bestMatch(ms, chapter("otd", { kind: "on_this_day", yearRange: [1994, 2019] }), "galleriveggen")).toBeNull();
    expect(bestMatch(ms, chapter("mix", { yearRange: [1979, 1988] }), "galleriveggen")).toBeNull();
    // Lysbilete is dark: it may take an old chapter in the evening too
    expect(bestMatch(ms, old, "kino", { darkOnly: true })).toBe("lysbilete");
    // an old Christmas chapter is Jul's
    expect(bestMatch(ms, chapter("oldjul", { kind: "occasion", occasion: "christmas", yearRange: [1985, 1990] }), "galleriveggen")).toBe("jul");
    // Stille is a main theme with no affinities: never content-matched
    expect(themeScore(builtinThemes.stille!.manifest, old)).toBe(0);
  });

  it("rate-limits hand-offs but keeps a run of matching chapters together", () => {
    const l = new MatchLimiter();
    expect(l.allow("jul", 0, "galleriveggen")).toBe(true);
    // the next chapter also matches while Jul has the wall
    expect(l.allow("jul", 30_000, "jul")).toBe(true);
    l.release();
    expect(l.allow("jul", 60_000, "galleriveggen")).toBe(false);
    expect(l.allow("jul", MATCH_GAP_MS + 1, "galleriveggen")).toBe(true);
  });
});

describe("ThemeRuntime.select with content matching", () => {
  const fake = (m: ThemeModule["manifest"]): ThemeModule => ({ manifest: m, create: () => ({}) as ThemeInstance });
  function runtime(settings: Partial<FrameSettings>, o: { evening?: string | null; forced?: string | null; albumThemes?: Record<string, string>; now?: () => number } = {}) {
    const config: KioskConfig = {
      frameId: "f", name: "F", locale: "nn", settings: { ...DEFAULT_FRAME_SETTINGS, ...settings }, frameUser: { id: "u", name: "U" }, buildId: "b",
      albumThemes: o.albumThemes ?? {}, now: new Date().toISOString(),
    };
    const modules = { galleriveggen: fake(galleriveggen.manifest), kino: fake(kino.manifest), jul: fake(jul.manifest) };
    return new ThemeRuntime({
      stage: {} as Stage, modules, services: {} as never, settings: { tempo: "normal", motion: "full", captions: true }, images: {} as never,
      config: () => config, forcedTheme: () => o.forced ?? null, eveningTheme: () => o.evening ?? null, now: o.now ?? (() => 0),
    });
  }

  it("matches only with «Tilpass tema til bileta» on", () => {
    expect(runtime({ matchContent: true }).select(christmas())).toBe("jul");
    expect(runtime({ matchContent: false }).select(christmas())).toBe("galleriveggen");
  });

  it("album overrides and the HA theme command win over a match", () => {
    const c = { ...christmas(), info: { ...christmas().info, album: { id: "a1", name: "Jul" } } };
    expect(runtime({}, { albumThemes: { a1: "kino" } }).select(c)).toBe("kino");
    expect(runtime({}, { forced: "galleriveggen" }).select(christmas())).toBe("galleriveggen");
    expect(runtime({}).select({ ...christmas(), themeOverride: "kino" })).toBe("kino");
  });

  it("in the evening a dark matched theme still takes the chapter", () => {
    expect(runtime({}, { evening: "kino" }).select(christmas())).toBe("jul");
    expect(runtime({}, { evening: "kino" }).select(chapter("mix"))).toBe("kino");
  });

  it("goes back to the main theme after the matched chapter and waits before the next hand-off", () => {
    let t = 0;
    const r = runtime({}, { now: () => t });
    expect(r.select(christmas("j1"))).toBe("jul");
    r.currentId = "jul";
    t = 20_000;
    expect(r.select(christmas("j2"))).toBe("jul");
    t = 40_000;
    expect(r.select(chapter("mix"))).toBe("galleriveggen");
    r.currentId = "galleriveggen";
    t = 60_000;
    expect(r.select(christmas("j3"))).toBe("galleriveggen");
    t = MATCH_GAP_MS + 1;
    expect(r.select(christmas("j4"))).toBe("jul");
  });
});
