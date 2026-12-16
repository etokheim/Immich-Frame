import { describe, expect, it } from "vitest";
import type { Chapter, ChapterInfo, FramePhoto } from "@frame/shared";
import { formatTakenDate, t } from "@frame/shared/i18n";
import { ageOf, chunkSizes, greetingFor, planChapter, type PlanData } from "../src/plan.js";
import { cardLayout, contentBox, garland, hangRows, heroColumn, metrics, photoArea } from "../src/layout.js";
import theme from "../src/index.js";

let seed = 5;
const rnd = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};
const env = {
  random: rnd,
  t: (k: string, p?: Record<string, string | number>) => t(k as never, p),
  now: () => new Date("2026-12-14T12:00:00"),
  formatTakenDate: (iso: string, o?: { withYear?: boolean }) => formatTakenDate(iso, o),
};

function ph(id: string, width: number, height: number, people = 0): FramePhoto {
  return {
    id, src: "", width, height, takenAt: "2023-12-12T15:00:00", thumbhash: null, albumId: "a", albumName: "Bursdagar", activityEnabled: true, uploader: null,
    people: Array.from({ length: people }, (_, i) => ({ id: `p${i}`, name: `P${i}` })), place: null, isNew: false, focus: null,
  };
}
function chapter(photos: FramePhoto[], info: Partial<ChapterInfo>): Chapter {
  return {
    id: "c",
    info: { kind: "mix", title: null, subtitle: null, occasion: null, yearsAgo: [], person: null, uploader: null, album: null, yearRange: null, ...info },
    photos,
    themeOverride: null,
  };
}
const bd = (photos: FramePhoto[], title = "Ingrid fyller 7") => chapter(photos, { kind: "birthday", occasion: "birthday", title, person: { id: "b", name: "Ingrid" } });

describe("bursdag manifest", () => {
  it("is a light DOM main theme made for birthdays", () => {
    expect(theme.manifest).toMatchObject({ id: "bursdag", backend: "dom", role: "main", tone: "light" });
    expect(theme.manifest.affinities).toEqual([{ occasion: "birthday", score: 1 }, { collection: "birthday", score: 1 }]);
    expect(theme.manifest.scenes).toEqual(["helsing", "bord", "ein"]);
  });
});

describe("greeting", () => {
  it("reads the turning age from the server title", () => {
    expect(ageOf(bd([]))).toBe(7);
    expect(ageOf(bd([], "Ingrid har bursdag"))).toBeNull();
    expect(greetingFor(bd([]), env)).toEqual({ kicker: "Gratulerer med dagen", title: "Ingrid", line: "fyller 7 år", age: 7 });
    expect(greetingFor(bd([], "Ingrid har bursdag"), env)).toMatchObject({ title: "Ingrid", line: "har bursdag", age: null });
  });
  it("uses the chapter's own title when Bursdag is the main theme", () => {
    const g = greetingFor(chapter([ph("a", 4, 3)], { kind: "album_story", title: "Hytta", album: { id: "h", name: "Hytta" } }), env);
    expect(g).toMatchObject({ title: "«Hytta»", age: null });
  });
});

describe("planChapter", () => {
  it("opens a birthday with the greeting on a photo of people and pins the rest", () => {
    const photos = [ph("a", 3, 4), ph("b", 4, 3, 3), ph("c", 1, 1), ph("d", 3, 2), ph("e", 3, 4), ph("f", 3, 2)];
    const plans = planChapter(bd(photos), env);
    expect(plans[0]).toMatchObject({ kind: "helsing", photos: [{ id: "b" }] });
    expect(plans.flatMap((p) => p.photos.map((x) => x.id)).sort()).toEqual(photos.map((p) => p.id).sort());
    for (const p of plans.slice(1)) {
      const d = p.data as PlanData;
      expect(["bord", "ein"]).toContain(p.kind);
      expect(d.placard).toEqual({ kicker: "Bursdag · Ingrid", title: "Ingrid fyller 7" });
      expect(d.rots).toHaveLength(p.photos.length);
      for (const r of d.rots) expect(Math.abs(r)).toBeLessThanOrEqual(2.2);
      for (let i = 1; i < d.pins.length; i++) expect(d.pins[i]).not.toBe(d.pins[i - 1]);
    }
  });
  it("gives a mix no greeting and no masthead", () => {
    const plans = planChapter(chapter([ph("a", 4, 3), ph("b", 3, 4)], {}), env);
    expect(plans.map((p) => p.kind)).toEqual(["bord"]);
    expect((plans[0]!.data as PlanData).placard).toBeNull();
  });
  it("never strands a single print", () => {
    for (let n = 2; n < 14; n++) for (const s of chunkSizes(n, rnd, 4)) expect(s).toBeGreaterThanOrEqual(2);
  });
});

describe("layout", () => {
  const VPS: Array<[number, number]> = [[1480, 1040], [990, 690], [860, 560], [560, 560], [600, 800]];
  const sets = [[0.75, 1.33], [1.5, 0.75, 1], [1.33, 0.66, 1.5, 0.75]];
  for (const [W, H] of VPS) {
    it(`keeps prints inside the wall, under the garland and masthead, apart at ${W}×${H}`, () => {
      const m = metrics(W, H);
      const g = garland(W, m.u);
      expect(g.h).toBeLessThan(m.head);
      for (const p of g.pennants) expect(p.y + p.h).toBeLessThanOrEqual(g.h);
      const box = contentBox(m);
      for (const a of sets) {
        const opts = { gap: 30 * m.u + 16, cap: m.cap, hang: m.hang, sag: 0, maxRows: 2, maxPh: box.h * 0.8, wallW: W, rots: a.map(() => 2.2) };
        const layouts = [hangRows(a, box, opts)];
        const hero = heroColumn(a, box, opts);
        if (hero) layouts.push(hero);
        for (const l of layouts) {
          for (const p of l.prints) {
            expect(p.x).toBeGreaterThanOrEqual(m.pad - 0.5);
            expect(p.x + p.w).toBeLessThanOrEqual(W - m.pad + 0.5);
            expect(p.y).toBeGreaterThanOrEqual(m.head);
            expect(p.y + p.h).toBeLessThanOrEqual(H - m.pad * 0.8 + 0.5);
            expect(p.pw / p.ph).toBeCloseTo(a[p.i]!, 3);
          }
          // tilted prints (±2.2°) keep clear of each other
          for (const p of l.prints)
            for (const q of l.prints) {
              if (p === q) continue;
              const sep = p.x + p.w + p.ph * 0.04 <= q.x || q.x + q.w + q.ph * 0.04 <= p.x || p.y + p.h <= q.y || q.y + q.h <= p.y;
              expect(sep).toBe(true);
            }
        }
      }
    });
    it(`fits the greeting with its print at ${W}×${H}`, () => {
      const m = metrics(W, H);
      const c = cardLayout(4 / 3, m, 160, 0.42, -2);
      const p = c.layout.prints[0]!;
      expect(p.y).toBeGreaterThan(garland(W, m.u).h);
      if (c.side === "below") expect(c.text.y + 160).toBeLessThanOrEqual(H);
      else expect(c.text.x).toBeGreaterThanOrEqual(p.x + p.w);
    });
  }
  it("prefers one large print beside a column on a wide wall", () => {
    const m = metrics(1480, 1040);
    const box = contentBox(m);
    const a = [1.33, 0.75, 1];
    const opts = { gap: 46, cap: m.cap, hang: m.hang, sag: 0, maxRows: 2, maxPh: box.h * 0.8, wallW: 1480 };
    expect(photoArea(heroColumn(a, box, opts)!)).toBeGreaterThan(photoArea(hangRows(a, box, opts)) * 1.08);
  });
});
