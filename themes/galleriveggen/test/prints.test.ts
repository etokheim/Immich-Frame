import { describe, expect, it } from "vitest";
import type { FramePhoto } from "@frame/shared";
import { dims, frameOf, metrics } from "../src/geometry.js";

function ph(id: string, people = false): FramePhoto {
  return {
    id, src: "", width: 1024, height: 768, takenAt: "2021-12-14T10:00:00", thumbhash: null, albumId: "a", albumName: "Hytta",
    activityEnabled: true, uploader: null, people: people ? [{ id: "p", name: "Kari" }] : [], place: null, isNew: false, focus: null,
  };
}

describe("prints (mockup parity)", () => {
  it("hang people in black frames and give other photos a stable mix of white mounts, oak and black", () => {
    expect(frameOf(ph("x", true))).toBe("black");
    const kinds = new Set(Array.from({ length: 40 }, (_, i) => frameOf(ph(`asset-${i}`))));
    expect(kinds).toEqual(new Set(["none", "oak", "black"]));
    expect(frameOf(ph("asset-3"))).toBe(frameOf(ph("asset-3")));
  });
  it("use the mockup's paper-white mount: 8.5 % of the unit, bottom strip 1.45×", () => {
    const d = dims(ph("x", true), 400);
    expect(d.m).toBeCloseTo(34);
    expect(d.mb).toBeCloseTo(34 * 1.45);
  });
  it("keep captions at 16 px or more on the smallest frame", () => {
    expect(metrics(560, 560).label).toBeGreaterThanOrEqual(16);
  });
});
