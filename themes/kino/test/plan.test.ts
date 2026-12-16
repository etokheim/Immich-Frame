import { describe, expect, it } from "vitest";
import type { Chapter, FramePhoto } from "@frame/shared";
import { t } from "@frame/shared/i18n";
import { planChapter, TITLE_KINDS, type PlanData } from "../src/plan.js";
import { badgeSpot, layoutScene, metrics } from "../src/layout.js";
import { coverUV } from "../../../apps/kiosk/src/engine/gl.js";

let seed = 7;
const rnd = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};
const env = {
  random: rnd,
  t: (k: string, p?: Record<string, string | number>) => t(k as never, p),
  yearsAgoLabel: (n: number) => `${n} år sidan`,
  formatTakenDate: (iso: string) => iso.slice(0, 10),
  now: () => new Date("2026-12-14T12:00:00"),
};

function ph(id: string, width: number, height: number, takenAt = "2019-12-14T10:00:00"): FramePhoto {
  return {
    id,
    src: "",
    width,
    height,
    takenAt,
    thumbhash: null,
    albumId: "a",
    albumName: "Hytta",
    activityEnabled: true,
    uploader: { id: "u", name: "Marit" },
    people: [],
    place: null,
    isNew: false,
    focus: null,
  };
}
const MAKERS = [(i: string) => ph(i, 1400, 933), (i: string) => ph(i, 768, 1024), (i: string) => ph(i, 1000, 1000)];
const mixed = (n: number, off = 0) => Array.from({ length: n }, (_, i) => MAKERS[(i + off) % 3]!(`p${i}`));
function chapter(photos: FramePhoto[], kind: Chapter["info"]["kind"] = "album_story", title: string | null = "Hytta"): Chapter {
  return {
    id: "c",
    info: { kind, title, subtitle: null, occasion: null, yearsAgo: [], person: null, uploader: { id: "u", name: "Marit" }, album: kind === "mix" ? null : { id: "a", name: "Hytta" }, yearRange: null },
    photos,
    themeOverride: null,
  } as Chapter;
}

describe("kino plan", () => {
  it("shows every photo exactly once; most scenes hold several photos", () => {
    let multi = 0;
    let total = 0;
    for (let k = 0; k < 30; k++) {
      for (const n of [1, 2, 3, 5, 8, 13]) {
        const ps = mixed(n, k);
        const plan = planChapter(chapter(ps, "mix", null), env);
        const ids = plan.flatMap((s) => s.photos.map((p) => p.id));
        expect(ids.sort()).toEqual(ps.map((p) => p.id).sort());
        for (const s of plan) {
          total++;
          if (s.photos.length > 1) multi++;
        }
      }
    }
    expect(multi / total).toBeGreaterThan(0.55);
  });

  it("titles only meaningful chapters", () => {
    const mix = planChapter(chapter(mixed(8), "mix", null), env);
    expect(mix.some((s) => TITLE_KINDS.includes(s.kind))).toBe(false);
    expect(mix.every((s) => !(s.data as PlanData).text)).toBe(true);
    const story = planChapter(chapter(mixed(8)), env);
    expect(story[0]!.kind).toBe("kapittel");
    expect((story[0]!.data as PlanData).text?.title).toBe("Hytta");
  });
});

describe("kino layout", () => {
  const VPS = [
    [1480, 1040],
    [990, 690],
    [860, 560],
    [560, 560],
    [600, 800],
  ] as const;
  it("keeps tiles inside the stage and apart from each other", () => {
    for (const [W, H] of VPS) {
      const m = metrics(W, H, true);
      for (const kind of ["heilskjerm", "kinosplitt", "triptyk", "mosaikk", "nye-bilete", "ein-dag-som-i-dag", "kapittel"]) {
        for (let k = 0; k < 6; k++) {
          const n = kind === "heilskjerm" ? 1 : kind === "kinosplitt" ? 2 : kind === "triptyk" ? 3 : 3 + (k % 2);
          const L = layoutScene(kind, mixed(n, k), m);
          for (const r of L.tiles) {
            expect(r.x).toBeGreaterThanOrEqual(-0.5);
            expect(r.y).toBeGreaterThanOrEqual(-0.5);
            expect(r.x + r.w).toBeLessThanOrEqual(W + 0.5);
            expect(r.y + r.h).toBeLessThanOrEqual(H + 0.5);
          }
          for (let i = 0; i < L.tiles.length; i++)
            for (let j = i + 1; j < L.tiles.length; j++) {
              const a = L.tiles[i]!;
              const b = L.tiles[j]!;
              const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
              const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
              expect(ix > 1 && iy > 1, `${kind} ${W}x${H}`).toBe(false);
            }
        }
      }
    }
  });
});

describe("GL cover UVs", () => {
  it("never leave the image and follow the focus", () => {
    for (const pa of [0.6, 1, 1.5, 2.2])
      for (const z of [1, 1.13])
        for (const f of [{ x: 0, y: 0 }, { x: 0.5, y: 0.42 }, { x: 1, y: 1 }]) {
          const r = coverUV(pa, 400, 300, z, f);
          expect(r.x).toBeGreaterThanOrEqual(0);
          expect(r.y).toBeGreaterThanOrEqual(0);
          expect(r.x + r.w).toBeLessThanOrEqual(1 + 1e-9);
          expect(r.y + r.h).toBeLessThanOrEqual(1 + 1e-9);
          // box aspect preserved in pixels
          expect((r.w * pa) / r.h).toBeCloseTo(400 / 300, 5);
        }
  });
});

describe("badge corner", () => {
  const VPS: Array<[number, number]> = [
    [1480, 1040],
    [990, 690],
    [860, 560],
    [560, 560],
    [600, 800],
  ];
  const kinds = ["heilskjerm", "kinosplitt", "triptyk", "mosaikk", "kapittel", "ein-dag-som-i-dag", "nye-bilete"];
  const shapes = [ph("a", 1400, 933), ph("b", 768, 1024), ph("c", 1000, 1000), ph("d", 1400, 933)];
  for (const [W, H] of VPS) {
    it(`never straddles a photo edge at ${W}×${H}`, () => {
      const mm = metrics(W, H, true);
      for (const kind of kinds) {
        for (let n = 1; n <= 4; n++) {
          const lay = layoutScene(kind, shapes.slice(0, n), mm);
          const b = badgeSpot(lay.tiles, [], lay.fullBleed, mm);
          const r = { x: W - b.right - 92, y: b.top, w: 92, h: b.height };
          expect(b.height).toBeGreaterThanOrEqual(25);
          expect(r.y).toBeGreaterThanOrEqual(0);
          expect(r.x + r.w).toBeLessThanOrEqual(W);
          for (const t of lay.tiles) {
            const ix = Math.min(r.x + r.w, t.x + t.w) - Math.max(r.x, t.x);
            const iy = Math.min(r.y + r.h, t.y + t.h) - Math.max(r.y, t.y);
            if (ix <= 0 || iy <= 0) continue;
            // touching a photo means sitting wholly inside it, with a margin
            expect(b.where).toBe("over");
            expect(r.x >= t.x + 4 && r.y >= t.y + 4 && r.x + r.w <= t.x + t.w - 4 && r.y + r.h <= t.y + t.h - 4).toBe(true);
          }
        }
      }
    });
  }
});
