import { describe, expect, it, vi } from "vitest";
import type { NotificationList } from "@frame/shared";
import { classifySwipe } from "../src/engine/nav.js";
import { NotificationModel } from "../src/engine/notifications.js";

describe("classifySwipe", () => {
  const W = 1480;
  it("right-to-left is next, left-to-right is previous", () => {
    expect(classifySwipe({ dx: -200, dy: 10, dt: 300, width: W })).toBe("next");
    expect(classifySwipe({ dx: 200, dy: -10, dt: 300, width: W })).toBe("prev");
  });
  it("ignores taps, slow short drags and mostly vertical moves", () => {
    expect(classifySwipe({ dx: 6, dy: 2, dt: 90, width: W })).toBeNull();
    expect(classifySwipe({ dx: -60, dy: 0, dt: 900, width: W })).toBeNull();
    expect(classifySwipe({ dx: -200, dy: 160, dt: 300, width: W })).toBeNull();
    expect(classifySwipe({ dx: 0, dy: -300, dt: 200, width: W })).toBeNull();
  });
  it("accepts a quick short flick", () => {
    expect(classifySwipe({ dx: -40, dy: 4, dt: 60, width: W })).toBe("next");
    expect(classifySwipe({ dx: 40, dy: 4, dt: 400, width: W })).toBeNull();
  });
  it("scales the distance threshold with the stage width", () => {
    // 9 % of 1480 = 133 px
    expect(classifySwipe({ dx: -100, dy: 0, dt: 600, width: W })).toBeNull();
    expect(classifySwipe({ dx: -100, dy: 0, dt: 600, width: 560 })).toBe("next");
  });
});

const list = (unread: number, latestSeq: number, seqs: number[]): NotificationList => ({
  unread,
  latestSeq,
  items: seqs.map((seq) => ({
    seq,
    id: `a${seq}`,
    type: "like",
    comment: null,
    createdAt: "2026-12-14T10:00:00Z",
    user: { id: "u-ola", name: "Ola" },
    photo: {} as never,
    unread: true,
  })),
});

describe("NotificationModel", () => {
  it("mirrors the server, marks the newest seq seen once and keeps item flags for this viewing", async () => {
    const api = { notifications: vi.fn(async () => list(2, 7, [7, 6])), markSeen: vi.fn(async () => {}) };
    const m = new NotificationModel(api);
    const seen: number[] = [];
    m.subscribe(() => seen.push(m.unread));
    await m.refresh();
    expect(m.state.unread).toBe(2);
    expect(m.state.latest?.seq).toBe(7);
    await m.markSeen();
    expect(api.markSeen).toHaveBeenCalledWith(7);
    expect(m.unread).toBe(0);
    expect(m.items.every((i) => i.unread)).toBe(true);
    await m.markSeen();
    expect(api.markSeen).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([2, 0]);
  });
  it("SSE counts update the badge and say whether the list is stale", async () => {
    const api = { notifications: vi.fn(async () => list(1, 3, [3])), markSeen: vi.fn(async () => {}) };
    const m = new NotificationModel(api);
    await m.refresh();
    expect(m.onEvent(0, 3)).toBe(false);
    expect(m.unread).toBe(0);
    expect(m.onEvent(1, 4)).toBe(true);
    expect(m.unread).toBe(1);
  });
  it("keeps the last state when offline", async () => {
    const api = { notifications: vi.fn(async () => list(4, 9, [9])), markSeen: vi.fn(async () => {}) };
    const m = new NotificationModel(api);
    await m.refresh();
    api.notifications.mockRejectedValueOnce(new Error("offline"));
    await m.refresh();
    expect(m.unread).toBe(4);
  });
});
