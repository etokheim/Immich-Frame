import { describe, expect, it } from "vitest";
import type { Chapter, ChapterInfo, FramePhoto } from "@frame/shared";
import { formatTakenDate, t } from "@frame/shared/i18n";
import { countdown, isShowTime, newYear, newYearLine, planChapter, type PlanData } from "../src/plan.js";
import { cardLayout, contentBox, hangRows, metrics } from "../src/layout.js";
import theme from "../src/index.js";

let seed = 11;
const env = (now: string) => ({
  random: () => (seed = (seed * 16807) % 2147483647) / 2147483647,
  t: (k: string, p?: Record<string, string | number>) => t(k as never, p),
  now: () => new Date(now),
  formatTakenDate: (iso: string, o?: { withYear?: boolean }) => formatTakenDate(iso, o),
});
const ph = (id: string, width: number, height: number, takenAt: string): FramePhoto => ({
  id, src: "", width, height, takenAt, thumbhash: null, albumId: "a", albumName: "Familien", activityEnabled: true, uploader: null, people: [], place: null, isNew: false, focus: null,
});
const chapter = (photos: FramePhoto[], info: Partial<ChapterInfo>): Chapter => ({
  id: "c",
  info: { kind: "occasion", title: null, subtitle: null, occasion: null, yearsAgo: [], person: null, uploader: null, album: null, yearRange: null, ...info },
  photos,
  themeOverride: null,
});

it("is a dark DOM main theme made for New Year", () => {
  expect(theme.manifest).toMatchObject({ id: "nyttar", backend: "dom", role: "main", tone: "dark", affinities: [{ occasion: "new_year", score: 1 }] });
});

describe("calendar lines", () => {
  it.each([
    ["2026-12-14T12:00:00", "18 dagar til 2027", ""],
    ["2026-12-30T23:59:00", "2 dagar til 2027", "I morgon er det nyttårsaftan"],
    ["2026-12-31T00:00:00", "24 timar til 2027", "I dag er det nyttårsaftan"],
    ["2026-12-31T18:48:00", "5 t 12 min til 2027", "I dag er det nyttårsaftan"],
    ["2026-12-31T23:00:00", "1 time til 2027", "I dag er det nyttårsaftan"],
    ["2026-12-31T23:59:30", "1 minutt til 2027", "I dag er det nyttårsaftan"],
    ["2027-01-01T00:00:00", "Godt nytt år!", "Første nyttårsdag"],
    ["2027-01-03T23:59:00", "Godt nytt år!", ""],
    ["2027-01-04T00:00:00", "", ""],
    ["2026-11-30T12:00:00", "", ""],
  ])("%s", (at, count, line) => {
    expect(countdown(new Date(at))).toBe(count);
    expect(newYearLine(new Date(at))).toBe(line);
  });
  it("celebrates the coming year, and the new one on its first day", () => {
    expect(newYear(new Date("2026-12-27T12:00:00"))).toBe(2027);
    expect(newYear(new Date("2027-01-01T12:00:00"))).toBe(2027);
  });
});

it("opens with the year in numerals and shows every photo once; other chapters get no numerals", () => {
  const photos = [ph("a", 4, 3, "2025-12-31T22:00:00"), ph("b", 3, 4, "2019-12-31T23:59:00"), ph("c", 3, 2, "2022-01-01T00:10:00"), ph("d", 1, 1, "2023-12-31T20:00:00")];
  const plans = planChapter(chapter(photos, { occasion: "new_year", title: "Godt nyttår" }), env("2026-12-30T12:00:00"));
  expect(plans[0]!.kind).toBe("kort");
  expect((plans[0]!.data as PlanData).card).toEqual({ kicker: "Frå nyttår · 2019 – 2025", title: "Godt nyttår", line: "I morgon er det nyttårsaftan", year: 2027 });
  expect(plans.flatMap((p) => p.photos.map((x) => x.id)).sort()).toEqual(["a", "b", "c", "d"]);
  const other = planChapter(chapter(photos, { kind: "on_this_day", title: "Ein dag som i dag" }), env("2026-12-30T12:00:00"));
  expect((other[0]!.data as PlanData).card!.year).toBeNull();
});

it("keeps the title of newly shared photos from the night", () => {
  const c = chapter([ph("a", 4, 3, "2026-12-31T23:30:00")], { kind: "new", occasion: "new_year", title: "Nye bilete frå Marit", uploader: { id: "m", name: "Marit" } });
  expect((planChapter(c, env("2027-01-01T12:00:00"))[0]!.data as PlanData).card).toMatchObject({ title: "Nye bilete", year: null });
});

it("has its big show for one hour", () => {
  expect(["2026-12-31T23:59:59", "2027-01-01T00:00:00", "2027-01-01T00:59:59", "2027-01-01T01:00:00"].map((d) => isShowTime(new Date(d)))).toEqual([false, true, true, false]);
});

describe.each([[1480, 1040], [990, 690], [860, 560], [560, 560], [600, 800]])("layout at %i×%i", (W, H) => {
  const m = metrics(W, H);
  it("keeps every print on the wall, under the masthead and apart", () => {
    const box = contentBox(m);
    for (const a of [[0.75, 1.33], [1.5, 0.75, 1], [1.33, 0.66, 1.5, 0.75], [1.5, 1.5, 0.75, 1, 1.33]]) {
      const l = hangRows(a, box, { gap: 26 * m.u + 14, cap: m.cap, hang: m.hang, maxRows: 2, maxPh: box.h * 0.84 });
      expect(l.prints).toHaveLength(a.length);
      for (const p of l.prints) {
        expect(p.x).toBeGreaterThanOrEqual(m.pad - 0.5);
        expect(p.x + p.w).toBeLessThanOrEqual(W - m.pad + 0.5);
        expect(p.y).toBeGreaterThanOrEqual(m.head - 0.5);
        expect(p.y + p.h).toBeLessThanOrEqual(H - m.pad * 0.8 + 0.5);
        expect(p.ph).toBeGreaterThan(H * 0.16);
        for (const q of l.prints) if (q.row === p.row && p.x < q.x) expect(p.x + p.w).toBeLessThan(q.x);
      }
    }
  });
  it("fits the opening card beside or above its greeting", () => {
    const c = cardLayout(1.33, m, 200);
    const p = c.layout.prints[0]!;
    if (c.side === "right") expect(c.text.x).toBeGreaterThanOrEqual(p.x + p.w);
    else {
      expect(c.text.y).toBeGreaterThanOrEqual(p.y + p.h);
      expect(c.text.y + 200).toBeLessThanOrEqual(H);
    }
  });
});
