import { describe, expect, it } from "vitest";
import type { Chapter, FramePhoto } from "@frame/shared";
import { t } from "@frame/shared/i18n";
import { planChapter, type PlanData } from "../src/plan.js";
import { BADGE_ROOM, layout, metrics, type Words } from "../src/layout.js";

const env = {
  t: (k: string, p?: Record<string, string | number>) => t(k as never, p),
  yearsAgoLabel: (n: number) => `For ${n} år sidan`,
  formatTakenDate: (iso: string) => iso.slice(0, 10),
  now: () => new Date("2026-12-14T12:00:00"),
};

function ph(id: string, width: number, height: number, takenAt: string | null = "2019-12-14T10:00:00", extra: Partial<FramePhoto> = {}): FramePhoto {
  return { id, src: "", width, height, takenAt, thumbhash: null, albumId: "a", albumName: "Hytta", activityEnabled: true, uploader: { id: "u", name: "Marit" }, people: [], place: null, isNew: false, focus: null, ...extra };
}
function chapter(photos: FramePhoto[], kind: Chapter["info"]["kind"] = "album_story", title: string | null = "Hytta"): Chapter {
  return {
    id: "c",
    info: { kind, title, subtitle: null, occasion: null, yearsAgo: [], person: null, uploader: { id: "u", name: "Marit" }, album: kind === "mix" ? null : { id: "a", name: "Hytta" }, yearRange: null },
    photos,
    themeOverride: null,
  };
}
const many = (n: number) => Array.from({ length: n }, (_, i) => ph(`p${i}`, i % 2 ? 768 : 1400, i % 2 ? 1024 : 933));

describe("stille plan", () => {
  it("shows one photo per scene, every photo exactly once, in order", () => {
    for (const kind of ["album_story", "mix", "new", "vintage", "trip"] as const) {
      const ps = many(7);
      const plans = planChapter(chapter(ps, kind, kind === "mix" ? null : "Hytta"), env);
      expect(plans.every((p) => p.photos.length === 1)).toBe(true);
      expect(plans.map((p) => p.photos[0]!.id)).toEqual(ps.map((p) => p.id));
    }
  });

  it("opens a meaningful chapter with its words; a mix never gets a title", () => {
    const story = planChapter(chapter(many(4)), env);
    expect(story[0]!.kind).toBe("kapittel");
    expect((story[0]!.data as PlanData).words).toMatchObject({ kicker: "Frå albumet", title: "Hytta" });
    expect(story.slice(1).every((p) => p.kind === "bilete")).toBe(true);
    const mix = planChapter(chapter(many(4), "mix", null), env);
    expect(mix.every((p) => p.kind === "bilete" && (p.data as PlanData).words === null)).toBe(true);
  });

  it("names new photos by their uploader and dates every memory", () => {
    const n = planChapter(chapter(many(3), "new", null), env);
    expect(n[0]!.kind).toBe("nye-bilete");
    expect((n[0]!.data as PlanData).words!.title).toBe("Nye bilete frå Marit");
    const otd = planChapter(chapter([ph("a", 10, 10, "2021-12-14T10:00:00"), ph("b", 10, 10, "2025-12-14T10:00:00")], "on_this_day", "Ein dag som i dag"), env);
    expect(otd.map((p) => p.photos[0]!.id)).toEqual(["b", "a"]);
    expect(otd.map((p) => (p.data as PlanData).words!.title)).toEqual(["For 1 år sidan", "For 5 år sidan"]);
  });

  it("captions use the description as title, then date and place (or sharer)", () => {
    const [p] = planChapter(chapter([ph("a", 10, 10, "2020-01-02T00:00:00", { description: "  Snø! ", place: { city: "Molde", country: "Noreg" } })], "mix", null), env);
    expect((p!.data as PlanData).caption).toEqual({ title: "Snø!", line: "2020-01-02 · Molde" });
    const [q] = planChapter(chapter([ph("b", 10, 10)], "mix", null), env);
    expect((q!.data as PlanData).caption).toEqual({ title: null, line: "2019-12-14 · Delt av Marit" });
  });
});

describe("stille layout", () => {
  const VPS = [
    [1480, 1040],
    [990, 690],
    [860, 560],
    [560, 560],
    [600, 800],
  ] as const;
  const WORDS: Words[] = [
    { kind: "none", titleLen: 0, lineLen: 0 },
    { kind: "caption", titleLen: 24, lineLen: 30, hasTitle: true },
    { kind: "words", titleLen: 22, lineLen: 40, hasKicker: true, hasTitle: true },
  ];
  const inside = (r: { x: number; y: number; w: number; h: number }, W: number, H: number) => r.x >= 0 && r.y >= 0 && r.x + r.w <= W + 0.5 && r.y + r.h <= H + 0.5;
  const overlap = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) =>
    Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1;

  it("keeps the photo whole, inside the frame and clear of words and clock at every test size", () => {
    for (const [W, H] of VPS) {
      const M = metrics(W, H);
      for (const a of [1.5, 0.75, 1, 2.7, 0.66]) {
        for (const w of WORDS) {
          const L = layout(a, M, w);
          expect(inside(L.photo, W, H), `${W}x${H} a=${a}`).toBe(true);
          expect(Math.abs(L.photo.w / L.photo.h - a) / a).toBeLessThan(0.02);
          // a real presence: at least ~30 % of the frame's short side
          expect(Math.min(L.photo.w, L.photo.h)).toBeGreaterThan(Math.min(W, H) * 0.3);
          if (L.text) {
            expect(inside(L.text, W, H), `text ${W}x${H} a=${a} ${w.kind}`).toBe(true);
            expect(overlap(L.text, L.photo), `text/photo ${W}x${H} a=${a}`).toBe(false);
          }
          const cr = M.clock;
          expect(inside(cr, W, H), `clock ${W}x${H}`).toBe(true);
          expect(overlap(cr, L.photo), `clock/photo ${W}x${H} a=${a} ${w.kind}`).toBe(false);
          // the words keep clear of the clock and of the badge/pill room beside it
          if (L.text) expect(overlap(L.text, { x: cr.x - BADGE_ROOM, y: cr.y, w: cr.w + BADGE_ROOM, h: cr.h }), `text/clock ${W}x${H} a=${a} ${w.kind}`).toBe(false);
        }
      }
    }
  });

  it("puts an upright photo beside its words on a wide frame and under them elsewhere", () => {
    expect(layout(0.75, metrics(1480, 1040), WORDS[1]!).side).toBe(true);
    expect(layout(1.5, metrics(1480, 1040), WORDS[1]!).side).toBe(false);
    expect(layout(0.75, metrics(600, 800), WORDS[1]!).side).toBe(false);
    expect(layout(1, metrics(860, 560), WORDS[1]!).side).toBe(true);
    // the clock has one place per size: bottom-right, or top-right on narrow frames
    expect(metrics(560, 560).clock.corner).toBe("top");
    expect(metrics(600, 800).clock.corner).toBe("top");
    expect(metrics(1480, 1040).clock.corner).toBe("bottom");
    expect(metrics(860, 560).clock.corner).toBe("bottom");
  });
});
