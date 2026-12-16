import { describe, expect, it } from "vitest";
import type { Chapter, FramePhoto } from "@frame/shared";
import { t } from "@frame/shared/i18n";
import { albumSpread, boundsOf, layoutAlbum, layoutEnvelope, layoutFan, layoutHero, layoutPage, layoutPair, layoutSingle, layoutStack, metrics, overlaps, type Slot } from "../src/layout.js";
import { planChapter, turnPair, type PlanData, type PlanEnv } from "../src/plan.js";

const uploader = { id: "u", name: "Marit" };
function photo(i: number, ratio = [1.55, 0.7, 1][i % 3]!, year = 2020): FramePhoto {
  return {
    id: `p${i}`, width: Math.round(ratio * 1000), height: 1000, takenAt: `${year}-12-14T10:00:00`,
    src: "", thumbhash: null, albumId: "a", albumName: "Hytta", activityEnabled: true,
    uploader, people: [], place: null, isNew: false, focus: null,
  };
}
function chapter(photos: FramePhoto[], kind: Chapter["info"]["kind"] = "mix"): Chapter {
  return { id: "c", info: { kind, title: "Hytta", subtitle: null, occasion: null, yearsAgo: [], person: null,
    uploader, album: kind === "album_story" ? { id: "a", name: "Hytta" } : null, yearRange: null }, photos, themeOverride: null };
}
function env(maxPrints = 5, spread = true): PlanEnv {
  let seed = 7;
  return { maxPrints, spread, heroPeek: maxPrints >= 4, now: new Date(2026, 11, 14, 12),
    t: (key, args) => t(key as Parameters<typeof t>[0], args),
    random: () => (seed = seed * 16807 % 2147483647) / 2147483647,
  };
}
const data = (scene: ReturnType<typeof planChapter>[number]) => scene.data as PlanData;
const ids = (xs: FramePhoto[]) => xs.map(p => p.id).sort();

describe("Kjøkkenbordet scene plan", () => {
  it.each([3, 4, 5])("covers every mix photo once without a filler label (max %i prints)", max => {
    const e = env(max);
    expect(planChapter(chapter([]), e)).toEqual([]);
    for (let n = 1; n <= 32; n++) {
      const photos = Array.from({ length: n }, (_, i) => photo(i));
      const scenes = planChapter(chapter([...photos, { ...photo(99), width: 0 }]), e);
      expect(ids(scenes.flatMap(s => s.photos))).toEqual(ids(photos));
      for (const s of scenes) {
        expect(s.photos.length).toBeGreaterThanOrEqual(Math.min(n, 2));
        expect(s.photos.length).toBeLessThanOrEqual(max);
        expect(data(s).label).toBeNull();
        if (s.kind === "bunke") expect(turnPair(s.photos)).toEqual([0, 1]);
      }
    }
    expect(data(planChapter(chapter([photo(0)], "album_story"), e)[0]!).label).toBe("Hytta");
  });

  it("deals the new prints from an envelope, then repeats only the intended close-ups", () => {
    const photos = Array.from({ length: 9 }, (_, i) => photo(i));
    const [envelope, echo, ...rest] = planChapter(chapter(photos, "new"), env());
    expect(envelope).toMatchObject({ kind: "konvolutt", photos: photos.slice(0, 5), data: { label: null } });
    expect(echo).toMatchObject({ kind: "stort", photos: photos.slice(0, 3), data: { echo: true, label: t("chapter.newFrom", { name: uploader.name }) } });
    expect(ids(rest.flatMap(s => s.photos))).toEqual(ids(photos.slice(5)));
  });

  it.each([true, false])("keeps the dates and page order in the memory album (spread=%s)", spread => {
    const photos = Array.from({ length: 18 }, (_, i) => photo(i, 1, 2016 + Math.floor(i / 3)));
    const scenes = planChapter(chapter(photos, "on_this_day"), env(5, spread));
    const pages = scenes.flatMap(s => data(s).pages!);
    expect(ids(pages.flatMap(p => p.photos))).toEqual(ids(photos));
    expect(pages.filter(p => p.title)).toEqual([pages[0]]);
    expect(pages.map(p => p.year)).toEqual([2021, 2021, 2020, 2020, 2019, 2019, 2018, 2018, 2017, 2017, 2016, 2016]);
    for (const [i, s] of scenes.entries()) {
      expect(s.kind).toBe("album");
      expect(data(s).first).toBe(i === 0);
      expect(data(s).pages!.length).toBeLessThanOrEqual(spread ? 6 : 3);
    }
    expect(planChapter(chapter(photos.slice(0, 2), "on_this_day"), env())[0]!.kind).toBe("par");
  });
});

const viewports = [[1480, 1040], [990, 690], [860, 560], [560, 560], [600, 800]] as const;

describe("Kjøkkenbordet print geometry", () => {
  it.each(viewports.map(([width, height]) => ({ width, height })))("fits every arrangement at $width×$height", ({ width, height }) => {
    const m = metrics(width, height);
    const fits = (slots: Slot[]) => {
      const r = boundsOf(slots);
      expect(r.x).toBeGreaterThanOrEqual(m.box.x - 0.1);
      expect(r.y).toBeGreaterThanOrEqual(m.box.y - 0.1);
      expect(r.x + r.w).toBeLessThanOrEqual(m.box.x + m.box.w + 0.1);
      expect(r.y + r.h).toBeLessThanOrEqual(m.box.y + m.box.h + 0.1);
    };
    for (let k = 0; k < 6; k++) {
      const [a, b, c, d, e] = Array.from({ length: 5 }, (_, i) => photo(i, [0.45, 0.72, 1, 1.55, 2.3, 1.3][(k + i) % 6]!)) as [FramePhoto, FramePhoto, FramePhoto, FramePhoto, FramePhoto];
      const pair = layoutPair(a, b, m);
      fits(pair);
      expect(overlaps(pair[0]!, pair[1]!)).toBe(false);
      fits(layoutSingle(a, m));
      fits(layoutHero(a, [b, c], m).slots);
      fits(layoutFan([a, b, c, d, e], m));
      fits(layoutEnvelope([a, b, c, d, e], m).slots);
    }
    const [a, b, c] = [photo(0), photo(1), photo(2)];
    const stack = layoutStack(a!, 1.55, [b!, c!], m);
    fits([stack.top, ...stack.smalls]);
    const album = layoutAlbum(m);
    expect(album.spread).toBe(albumSpread(m));
    const page = layoutPage({ title: true, year: 2020, years: 6, photos: [a!, b!] }, album.pw, album.ph);
    for (const r of page.photos) {
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w).toBeLessThanOrEqual(album.pw);
      expect(r.y).toBeGreaterThan(page.title!.subY);
      expect(r.y + r.h).toBeLessThan(page.label.y);
    }
  });
});
