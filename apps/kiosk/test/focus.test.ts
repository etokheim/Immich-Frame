import { describe, expect, it } from "vitest";
import type { FramePhoto } from "@frame/shared";
import { focusHeader } from "../src/engine/focus.js";
import { avatarColor, initials } from "../src/engine/util.js";

const now = new Date("2026-12-14T12:00:00");
function ph(over: Partial<FramePhoto> = {}): FramePhoto {
  return {
    id: "a1",
    src: "",
    width: 768,
    height: 1024,
    takenAt: "2025-01-27T18:23:06",
    thumbhash: null,
    albumId: "al",
    albumName: "Familien",
    activityEnabled: true,
    uploader: { id: "u-kari", name: "Kari" },
    people: [],
    place: null,
    isNew: false,
    focus: null,
    ...over,
  };
}

describe("focus header", () => {
  it("uses the Immich description as the title and names the album once", () => {
    const h = focusHeader(ph({ description: " Endeleg snø! " }), now);
    expect(h.title).toBe("Endeleg snø!");
    const k = h.kicker.replace(/\u00a0/g, " ");
    expect(k.startsWith("27. januar 2025 · ")).toBe(true);
    expect(k.endsWith("år sidan")).toBe(true);
    expect(h.meta).toBe("Delt av Kari · «Familien»");
  });
  it("falls back to people, then place, then the date; never repeats the album", () => {
    expect(focusHeader(ph({ people: [{ id: "p", name: "Ola" }] }), now).title).toBe("Ola");
    expect(focusHeader(ph({ place: { city: "Molde", country: "Noreg" } }), now).title).toBe("Molde");
    const d = focusHeader(ph(), now);
    expect(d.title).toBe("27. januar 2025");
    // the date is the title, so the kicker only says how long ago
    expect(d.kicker).not.toContain("januar");
    expect(d.title).not.toContain("Familien");
    expect(d.meta).toBe("Delt av Kari · «Familien»");
  });
  it("uses the album as the title only when nothing else is known, and then leaves it out of the credit", () => {
    const h = focusHeader(ph({ takenAt: null }), now);
    expect(h.title).toBe("Frå albumet «Familien»");
    expect(h.meta).toBe("Delt av Kari");
    expect(h.kicker).toBe("");
  });
});

describe("avatars", () => {
  it("give each user a stable colour and an initial", () => {
    expect(avatarColor("u-kari")).toBe(avatarColor("u-kari"));
    expect(avatarColor("u-kari")).toMatch(/^#[0-9a-f]{6}$/);
    expect(initials(" ola ")).toBe("O");
  });
});
