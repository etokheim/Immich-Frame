import { describe, expect, it } from "vitest";
import type { Chapter, ChapterInfo, FramePhoto } from "@frame/shared";
import { formatTakenDate, t } from "@frame/shared/i18n";
import { adventCandles, chunkSizes, christmasLine, planChapter, type PlanData } from "../src/plan.js";
import { cardLayout, contentBox, hangRows, metrics, partitions, threadY } from "../src/layout.js";
import theme from "../src/index.js";

let seed = 11;
const rnd = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};
const env = (now = "2026-12-14T12:00:00") => ({
  random: rnd,
  t: (k: string, p?: Record<string, string | number>) => t(k as never, p),
  now: () => new Date(now),
  formatTakenDate: (iso: string, o?: { withYear?: boolean }) => formatTakenDate(iso, o),
});

function ph(id: string, width: number, height: number, takenAt = "2019-12-24T10:00:00", people = 0): FramePhoto {
  return {
    id, src: "", width, height, takenAt, thumbhash: null, albumId: "a", albumName: "Jul på hytta", activityEnabled: true, uploader: null,
    people: Array.from({ length: people }, (_, i) => ({ id: `p${i}`, name: `P${i}` })), place: null, isNew: false, focus: null,
  };
}
function chapter(photos: FramePhoto[], info: Partial<ChapterInfo>): Chapter {
  return {
    id: "c",
    info: { kind: "occasion", title: null, subtitle: null, occasion: null, yearsAgo: [], person: null, uploader: null, album: null, yearRange: null, ...info },
    photos,
    themeOverride: null,
  };
}
const xmas = (photos: FramePhoto[]) => chapter(photos, { kind: "occasion", occasion: "christmas", title: "God jul" });

describe("jul manifest", () => {
  it("is a dark DOM main theme made for Christmas", () => {
    expect(theme.manifest).toMatchObject({ id: "jul", backend: "dom", role: "main", tone: "dark", affinities: [{ occasion: "christmas", score: 1 }] });
    expect(theme.manifest.scenes).toEqual(["kort", "snor", "ein"]);
  });
});

describe("calendar lines", () => {
  it("counts down to Christmas Eve in Nynorsk", () => {
    expect(christmasLine(new Date("2026-12-14T12:00:00"))).toBe("10 dagar att til julaftan");
    expect(christmasLine(new Date("2026-12-23T12:00:00"))).toBe("I morgon er det julaftan");
    expect(christmasLine(new Date("2026-12-24T12:00:00"))).toBe("I dag er det julaftan");
    expect(christmasLine(new Date("2026-12-25T12:00:00"))).toBe("Første juledag");
    expect(christmasLine(new Date("2026-12-28T12:00:00"))).toBe("");
    expect(christmasLine(new Date("2026-11-30T12:00:00"))).toBe("");
  });
  it("lights one advent candle per Advent Sunday, all four until Epiphany", () => {
    // 2026: Christmas Eve is a Thursday, so the Advent Sundays are 29 Nov, 6, 13 and 20 Dec
    expect(adventCandles(new Date("2026-11-28T12:00:00"))).toBe(0);
    expect(adventCandles(new Date("2026-11-29T08:00:00"))).toBe(1);
    expect(adventCandles(new Date("2026-12-14T12:00:00"))).toBe(3);
    expect(adventCandles(new Date("2026-12-20T12:00:00"))).toBe(4);
    expect(adventCandles(new Date("2026-12-31T12:00:00"))).toBe(4);
    expect(adventCandles(new Date("2027-01-06T12:00:00"))).toBe(4);
    expect(adventCandles(new Date("2027-01-07T12:00:00"))).toBe(0);
    expect(adventCandles(new Date("2026-06-01T12:00:00"))).toBe(0);
    // 2023: Christmas Eve on a Sunday is the fourth Sunday of Advent
    expect(adventCandles(new Date("2023-12-03T12:00:00"))).toBe(1);
    expect(adventCandles(new Date("2023-12-24T12:00:00"))).toBe(4);
  });
});

describe("planChapter", () => {
  it("opens a Christmas chapter with the card on a photo of people, then hangs the rest", () => {
    const photos = [ph("a", 4, 3), ph("b", 4, 3, undefined, 2), ph("c", 3, 4), ph("d", 3, 2), ph("e", 1, 1), ph("f", 3, 2), ph("g", 3, 4)];
    const plans = planChapter(xmas(photos), env());
    expect(plans[0]!.kind).toBe("kort");
    expect(plans[0]!.photos.map((p) => p.id)).toEqual(["b"]);
    const card = (plans[0]!.data as PlanData).card!;
    expect(card).toMatchObject({ title: "God jul", line: "10 dagar att til julaftan" });
    // every photo appears exactly once
    expect(plans.flatMap((p) => p.photos.map((x) => x.id)).sort()).toEqual(photos.map((p) => p.id).sort());
    for (const p of plans.slice(1)) {
      expect(["snor", "ein"]).toContain(p.kind);
      expect(p.photos.length).toBeLessThanOrEqual(4);
      expect((p.data as PlanData).placard).toMatchObject({ title: "God jul" });
      expect((p.data as PlanData).rots).toHaveLength(p.photos.length);
      for (const r of (p.data as PlanData).rots) expect(Math.abs(r)).toBeLessThanOrEqual(1.6);
    }
  });

  it("gives a generic mix no card and no masthead", () => {
    const plans = planChapter(chapter([ph("a", 4, 3), ph("b", 3, 4), ph("c", 3, 2)], { kind: "mix" }), env());
    expect(plans.map((p) => p.kind)).toEqual(["snor"]);
    expect((plans[0]!.data as PlanData).placard).toBeNull();
  });

  it("splits a panorama from a tall portrait instead of a sliver", () => {
    const plans = planChapter(chapter([ph("a", 27, 10), ph("b", 2, 3)], { kind: "mix" }), env());
    expect(plans.map((p) => p.kind)).toEqual(["ein", "ein"]);
  });

  it("never strands a single print", () => {
    for (let n = 2; n < 14; n++) for (const max of [4, 5]) for (const s of chunkSizes(n, rnd, max)) expect(s).toBeGreaterThanOrEqual(2);
  });
});

describe("layout", () => {
  const VPS: Array<[number, number]> = [[1480, 1040], [990, 690], [860, 560], [560, 560], [600, 800]];
  const asps = [[1.5], [0.75, 1.33], [1.5, 0.75, 1], [1.33, 0.66, 1.5, 0.75], [1.5, 1.5, 0.75, 1, 1.33]];

  it("enumerates ordered row splits", () => {
    expect(partitions(3, 2)).toEqual([[1, 2], [2, 1], [3]]);
    expect(partitions(4, 1)).toEqual([[4]]);
  });

  for (const [W, H] of VPS) {
    it(`keeps every print inside the wall, under the masthead and apart at ${W}×${H}`, () => {
      const m = metrics(W, H);
      const box = contentBox(m);
      for (const a of asps) {
        const l = hangRows(a, box, { gap: 26 * m.u + 14, cap: m.cap, hang: m.hang, sag: m.sag, maxRows: 2, maxPh: box.h * 0.84, wallW: W, rots: a.map(() => 1.5) });
        expect(l.prints).toHaveLength(a.length);
        for (const p of l.prints) {
          expect(p.x).toBeGreaterThanOrEqual(m.pad - 0.5);
          expect(p.x + p.w).toBeLessThanOrEqual(W - m.pad + 0.5);
          expect(p.y).toBeGreaterThanOrEqual(m.head - 0.5);
          expect(p.y + p.h).toBeLessThanOrEqual(H - m.pad * 0.8 + 0.5);
          expect(p.pw / p.ph).toBeCloseTo(a[p.i]!, 3);
          // photos stay large enough to see faces across a room
          expect(p.ph).toBeGreaterThan(H * 0.16);
        }
        for (const p of l.prints)
          for (const q of l.prints) {
            if (p === q || p.row !== q.row) continue;
            if (p.x < q.x) expect(p.x + p.w + p.ph * 0.03).toBeLessThanOrEqual(q.x + 0.5);
          }
        // each clip sits on its thread
        for (const p of l.prints) {
          const th = l.threads[p.row]!;
          expect(Math.abs(threadY(th, p.x + p.w / 2) + 6 - p.y)).toBeLessThan(0.01);
        }
      }
    });

    it(`fits the opening card and its greeting at ${W}×${H}`, () => {
      const m = metrics(W, H);
      for (const a of [1.33, 0.75, 1]) {
        const c = cardLayout(a, m, 170);
        const p = c.layout.prints[0]!;
        expect(p.x).toBeGreaterThanOrEqual(m.pad - 0.5);
        expect(p.y + p.h).toBeLessThanOrEqual(H);
        if (c.side === "right") expect(c.text.x).toBeGreaterThanOrEqual(p.x + p.w);
        else {
          expect(c.text.y).toBeGreaterThanOrEqual(p.y + p.h);
          expect(c.text.y + 170).toBeLessThanOrEqual(H - m.pad * 0.8 + 1);
          // the clock band stays clear
          expect(p.y - m.hang).toBeGreaterThanOrEqual(m.head - m.hang - 1);
        }
        // the nail ribbon sits above the print, below the top edge of the frame
        const nail = c.layout.threads[0]!;
        expect(nail.kind).toBe("nail");
        expect(nail.cy).toBeGreaterThan(0);
        expect(nail.cy).toBeLessThan(p.y);
      }
    });
  }
});
