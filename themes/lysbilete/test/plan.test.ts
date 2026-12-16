import { describe, expect, it } from "vitest";
import type { Chapter, FramePhoto } from "@frame/shared";
import { t } from "@frame/shared/i18n";
import { planChapter, tableCount, type PlanData } from "../src/plan.js";
import { metrics, projLayout, tableLayout } from "../src/layout.js";

const env = (wide = true) => ({
  t: (k: string, p?: Record<string, string | number>) => t(k as never, p),
  yearsAgoLabel: (n: number) => `For ${n} år sidan`,
  formatTakenDate: (iso: string) => iso.slice(0, 10),
  now: () => new Date("2026-12-14T12:00:00"),
  wide,
});
function ph(id: string, width: number, height: number, takenAt: string | null = "1985-07-01T10:00:00"): FramePhoto {
  return { id, src: "", width, height, takenAt, thumbhash: null, albumId: "a", albumName: "Gamle", activityEnabled: true, uploader: { id: "u", name: "Marit" }, people: [], place: null, isNew: false, focus: null };
}
function chapter(photos: FramePhoto[], kind: Chapter["info"]["kind"] = "vintage", title: string | null = "Gamle bilete"): Chapter {
  return {
    id: "c",
    info: { kind, title, subtitle: null, occasion: null, yearsAgo: [], person: null, uploader: null, album: null, yearRange: kind === "vintage" ? [1978, 1994] : null },
    photos,
    themeOverride: null,
  };
}
const many = (n: number) => Array.from({ length: n }, (_, i) => ph(`p${i}`, i % 3 === 1 ? 768 : 1400, i % 3 === 1 ? 1024 : 933, `${1978 + i}-06-01T10:00:00`));

describe("lysbilete plan", () => {
  it("opens a vintage chapter on the light table, then projects every slide in order with a count", () => {
    const ps = many(7);
    const plans = planChapter(chapter(ps), env());
    expect(plans[0]!.kind).toBe("lysbord");
    const head = (plans[0]!.data as PlanData).head!;
    expect(head).toEqual({ kicker: "1978–1994", title: "Gamle bilete", sub: "7 lysbilete" });
    expect((plans[0]!.data as PlanData).labels).toEqual(["1978", "1979", "1980", "1981"]);
    const proj = plans.slice(1);
    expect(proj.every((p) => p.kind === "projeksjon" && p.photos.length === 1)).toBe(true);
    expect(proj.map((p) => p.photos[0]!.id)).toEqual(ps.map((p) => p.id));
    expect(proj.map((p) => `${(p.data as PlanData).n}/${(p.data as PlanData).total}`)).toEqual(["1/7", "2/7", "3/7", "4/7", "5/7", "6/7", "7/7"]);
  });

  it("fills the table's grid: one row of up to four when wide, two or four otherwise", () => {
    expect([1, 2, 3, 4, 9].map((n) => tableCount(n, true))).toEqual([1, 2, 3, 4, 4]);
    expect([1, 2, 3, 4, 9].map((n) => tableCount(n, false))).toEqual([1, 2, 2, 4, 4]);
    expect(planChapter(chapter(many(3)), env(false))[0]!.photos).toHaveLength(2);
  });

  it("gives a generic mix no title and no count, and shows each photo once", () => {
    const ps = many(12);
    const plans = planChapter(chapter(ps, "mix", null), env());
    expect(plans.every((p) => (p.data as PlanData).head === null && (p.data as PlanData).total === 0)).toBe(true);
    expect(plans.flatMap((p) => p.photos.map((x) => x.id))).toEqual(ps.map((p) => p.id));
    expect(plans.some((p) => p.kind === "lysbord")).toBe(true);
  });

  it("labels memories with years ago", () => {
    const plans = planChapter(chapter([ph("a", 10, 10, "2016-12-14T10:00:00"), ph("b", 10, 10, "2021-12-14T10:00:00")], "on_this_day", "Ein dag som i dag"), env());
    expect((plans[0]!.data as PlanData).head!.title).toBe("Ein dag som i dag");
    expect((plans[1]!.data as PlanData).caption).toEqual({ date: "For 10 år sidan", meta: "2016-12-14" });
  });
});

describe("lysbilete layout", () => {
  const VPS = [
    [1480, 1040],
    [990, 690],
    [860, 560],
    [560, 560],
    [600, 800],
  ] as const;
  const inside = (r: { x: number; y: number; w: number; h: number }, W: number, H: number) => r.x >= -0.5 && r.y >= -0.5 && r.x + r.w <= W + 0.5 && r.y + r.h <= H + 0.5;
  it("keeps the projected slide whole, below the clock band, with its caption inside the frame", () => {
    for (const [W, H] of VPS) {
      const M = metrics(W, H);
      for (const a of [1.5, 0.75, 1, 2.7]) {
        const L = projLayout(a, M, true);
        expect(inside(L.photo, W, H)).toBe(true);
        expect(L.photo.y).toBeGreaterThanOrEqual(M.top);
        expect(inside(L.caption!, W, H)).toBe(true);
        expect(L.caption!.y).toBeGreaterThanOrEqual(L.photo.y + L.photo.h);
        expect(Math.abs(L.photo.w / L.photo.h - a) / a).toBeLessThan(0.02);
      }
    }
  });
  it("lays mounts on the table without overlap, with legible labels, under the head", () => {
    for (const [W, H] of VPS) {
      const M = metrics(W, H);
      for (const n of [2, 3, 4]) {
        const L = tableLayout(Array.from({ length: n }, (_, i) => (i % 2 ? 0.75 : 1.5)), M, { lines: 1 });
        expect(inside(L.table, W, H)).toBe(true);
        expect(L.labelFs).toBeGreaterThanOrEqual(16);
        for (const [i, m] of L.mounts.entries()) {
          const r = m.rect;
          expect(r.x).toBeGreaterThanOrEqual(L.table.x);
          expect(r.x + r.w).toBeLessThanOrEqual(L.table.x + L.table.w);
          expect(r.y).toBeGreaterThanOrEqual(L.head!.y + L.head!.h);
          expect(r.y + r.h).toBeLessThanOrEqual(L.table.y + L.table.h);
          // the label band under the window holds the pencilled year
          expect(m.label.h).toBeGreaterThanOrEqual(L.labelFs);
          for (const o of L.mounts.slice(i + 1)) {
            const ix = Math.min(r.x + r.w, o.rect.x + o.rect.w) - Math.max(r.x, o.rect.x);
            const iy = Math.min(r.y + r.h, o.rect.y + o.rect.h) - Math.max(r.y, o.rect.y);
            expect(ix > 0 && iy > 0).toBe(false);
          }
        }
      }
    }
  });
});
