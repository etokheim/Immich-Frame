import { describe, expect, it } from "vitest";
import type { Chapter, FramePhoto } from "@frame/shared";
import { t } from "@frame/shared/i18n";
import { chunkSizes, planChapter } from "../src/plan.js";
import { dims, layoutDiptych, layoutIntro, layoutOtd, layoutPair, layoutSalon, metrics } from "../src/geometry.js";

let seed = 1;
const rnd = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};
const env = { random: rnd, t: (k: string, p?: Record<string, string | number>) => t(k as never, p) };

const L = (id: string): FramePhoto => ph(id, 1400, 933);
const P = (id: string): FramePhoto => ph(id, 768, 1024);
const S = (id: string): FramePhoto => ph(id, 1000, 1000);
function ph(id: string, width: number, height: number): FramePhoto {
  return {
    id,
    src: "",
    width,
    height,
    takenAt: "2019-12-14T10:00:00",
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
function chapter(photos: FramePhoto[], kind: Chapter["info"]["kind"] = "album_story"): Chapter {
  return {
    id: "c",
    info: { kind, title: "Hytta", subtitle: null, occasion: null, yearsAgo: [], person: null, uploader: { id: "u", name: "Marit" }, album: { id: "a", name: "Hytta" }, yearRange: null },
    photos,
    themeOverride: null,
  };
}
const MAKERS = [L, P, S];
const mixed = (n: number, offset = 0) => Array.from({ length: n }, (_, i) => MAKERS[(i + offset) % 3]!(`p${i}`));

describe("planScenes", () => {
  it("chunks into hangs of 2..max and never strands a single photo", () => {
    for (const max of [4, 5]) {
      for (let n = 2; n <= 40; n++) {
        for (let k = 0; k < 10; k++) {
          const sizes = chunkSizes(n, rnd, max);
          expect(sizes.reduce((a, b) => a + b, 0)).toBe(n);
          expect(sizes.every((s) => s >= 2 && s <= max)).toBe(true);
        }
      }
    }
  });

  it("walls hold at most 4 prints unless the frame is large; pairs show up for breathing room", () => {
    const kinds = new Set<string>();
    for (let k = 0; k < 20; k++) {
      for (const p of planChapter(chapter(mixed(12, k)), env)) {
        if (p.kind === "salong") expect(p.photos.length).toBeLessThanOrEqual(4);
        kinds.add(p.kind);
      }
      const big = planChapter(chapter(mixed(12, k)), { ...env, maxPerWall: 5 });
      for (const p of big) expect(p.photos.length).toBeLessThanOrEqual(5);
    }
    expect(kinds.has("par") || kinds.has("diptyk")).toBe(true);
    expect(kinds.has("hovud")).toBe(true);
  });

  it("generic mixes carry no title; named chapters do", () => {
    for (const p of planChapter({ ...chapter(mixed(6)), info: { ...chapter([]).info, kind: "mix", title: null, album: null } }, env)) {
      expect((p.data as { placard: unknown }).placard).toBeNull();
    }
    for (const p of planChapter(chapter(mixed(6)), env)) expect((p.data as { placard: { title: string } }).placard.title).toBe("«Hytta»");
  });

  it("covers every photo, every size 1..12 and orientation mix, mostly with several prints", () => {
    let multi = 0;
    let total = 0;
    for (let n = 1; n <= 12; n++) {
      for (let off = 0; off < 3; off++) {
        const photos = mixed(n, off);
        const plans = planChapter(chapter(photos), env);
        const ids = new Set(plans.flatMap((p) => p.photos.map((x) => x.id)));
        expect(ids.size).toBe(n);
        for (const p of plans) {
          expect(["salong", "par", "diptyk", "hovud"]).toContain(p.kind);
          expect(p.photos.length).toBeGreaterThan(0);
          expect(p.photos.length).toBeLessThanOrEqual(5);
          if (p.kind === "hovud") expect(p.photos).toHaveLength(1);
          if (p.kind === "diptyk") expect(p.photos).toHaveLength(2);
          expect(p.dwell).toBeGreaterThan(0);
          total++;
          if (p.photos.length > 1) multi++;
        }
        if (n === 1) expect(plans.map((p) => p.kind)).toEqual(["hovud"]);
      }
    }
    expect(multi / total).toBeGreaterThan(0.75);
  });

  it("never plans two heroes in a row", () => {
    for (let k = 0; k < 30; k++) {
      const kinds = planChapter(chapter(mixed(12, k)), env).map((p) => p.kind);
      for (let i = 1; i < kinds.length; i++) expect(kinds[i] === "hovud" && kinds[i - 1] === "hovud").toBe(false);
    }
  });

  it("new chapters open with the intro and re-hang the same prints", () => {
    const photos = mixed(7);
    const plans = planChapter(chapter(photos, "new"), env);
    expect(plans[0]!.kind).toBe("nye-bilete");
    expect(plans[0]!.photos).toHaveLength(5);
    expect(plans[1]!.kind).toBe("salong");
    // the wall re-hangs the delivered prints (at most four on an ordinary frame)
    expect(plans[1]!.photos.map((p) => p.id)).toEqual(plans[0]!.photos.slice(0, plans[1]!.photos.length).map((p) => p.id));
    expect(plans[1]!.photos.length).toBeGreaterThanOrEqual(3);
    expect(new Set(plans.flatMap((p) => p.photos.map((x) => x.id))).size).toBe(7);
  });

  it("on-this-day becomes an exhibition wall (≤ 9 per wall); 1–2 photos fall back to hero/diptych", () => {
    expect(planChapter(chapter(mixed(9), "on_this_day"), env).map((p) => p.kind)).toEqual(["ein-dag-som-i-dag"]);
    const big = planChapter(chapter(mixed(14), "on_this_day"), env);
    expect(big[0]!.kind).toBe("ein-dag-som-i-dag");
    expect(big[0]!.photos).toHaveLength(9);
    expect(planChapter(chapter(mixed(1), "on_this_day"), env)[0]!.kind).toBe("hovud");
    expect(planChapter(chapter(mixed(2), "on_this_day"), env)[0]!.kind).toBe("diptyk");
  });
});

const VIEWPORTS: Array<[number, number]> = [
  [1480, 1040],
  [990, 690],
  [860, 560],
  [560, 560],
  [600, 800],
];

function inside(r: { x: number; y: number; w: number; h: number }, W: number, H: number) {
  return r.x >= -0.5 && r.y >= -0.5 && r.x + r.w <= W + 0.5 && r.y + r.h <= H + 0.5;
}

describe("layouts fit every target viewport", () => {
  for (const [W, H] of VIEWPORTS) {
    it(`${W}×${H}`, () => {
      const m = metrics(W, H);
      for (let n = 1; n <= 5; n++) {
        for (let off = 0; off < 3; off++) {
          const items = layoutSalon(mixed(n, off), m.box, m.portrait);
          expect(items).toHaveLength(n);
          for (const it of items) {
            const d = dims(it.photo, it.S);
            expect(inside({ x: it.cx - d.w / 2, y: it.cy - d.h / 2, w: d.w, h: d.h }, W, H)).toBe(true);
          }
          // no overlaps in a salon hang
          for (let i = 0; i < items.length; i++)
            for (let j = i + 1; j < items.length; j++) {
              const a = items[i]!;
              const b = items[j]!;
              const da = dims(a.photo, a.S);
              const db = dims(b.photo, b.S);
              const ox = Math.min(a.cx + da.w / 2, b.cx + db.w / 2) - Math.max(a.cx - da.w / 2, b.cx - db.w / 2);
              const oy = Math.min(a.cy + da.h / 2, b.cy + db.h / 2) - Math.max(a.cy - da.h / 2, b.cy - db.h / 2);
              expect(ox > 1 && oy > 1).toBe(false);
            }
        }
      }
      const dip = layoutDiptych([P("a"), L("b")], m, true);
      for (const it of dip.items) {
        const d = dims(it.photo, it.S);
        expect(inside({ x: it.cx - d.w / 2, y: it.cy - d.h / 2, w: d.w, h: d.h }, W, H)).toBe(true);
      }
      for (const [a, b] of [[L("a"), P("b")], [P("a"), L("b")], [L("a"), L("b")], [S("a"), L("b")]] as const) {
        for (const side of ["left", "right"] as const) {
          const items = layoutPair(a, b, m, { side, align: "top" });
          const [da, db] = items.map((it) => dims(it.photo, it.S));
          for (const [it, d] of [[items[0]!, da!], [items[1]!, db!]] as const) {
            expect(inside({ x: it.cx - d.w / 2, y: it.cy - d.h / 2, w: d.w, h: d.h }, W, H)).toBe(true);
          }
          // the companion is clearly smaller than the lead, but never a postage stamp beside it
          expect(db!.w * db!.h).toBeLessThan(da!.w * da!.h * 0.8);
          expect(db!.w * db!.h).toBeGreaterThan(da!.w * da!.h * 0.4);
        }
      }
      const intro = layoutIntro(mixed(5), m);
      expect(inside(intro.text, W, H)).toBe(true);
      const labelW = (y: number) => `For ${y} år sidan`.length * 28 * m.u * 0.47 + 6;
      const otd = layoutOtd([{ years: 1, photos: mixed(3) }, { years: 5, photos: mixed(2) }, { years: 9, photos: mixed(4) }], m, true, labelW);
      expect(otd.items).toHaveLength(9);
      // the frame edge never cuts a year label mid-word, nor an older year's print to a sliver (< 30 %)
      for (const l of otd.labels) expect(l.x >= W || l.x + labelW(l.years) <= W - 4).toBe(true);
      for (const it of otd.items.slice(3)) {
        const d = dims(it.photo, it.S);
        const x = it.cx - d.w / 2;
        if (x < W && x + d.w > W) expect((W - x) / d.w).toBeGreaterThanOrEqual(0.3);
      }
      // tall and square frames: the latest year's lead print hangs whole
      if (m.narrow) expect(otd.items[0]!.cx + dims(otd.items[0]!.photo, otd.items[0]!.S).w / 2).toBeLessThanOrEqual(W);
      // captions are at least 16 px everywhere
      expect(m.label).toBeGreaterThanOrEqual(16);
    });
  }
});
