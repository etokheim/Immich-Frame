import type { CreateActivityRequest, FrameActivity, FrameEvent, FrameStatusReport, KioskConfig, ProgrammePage, ShownReport } from "@frame/shared";
import type { KioskApi, EventStreamHandle } from "@frame/kiosk";
import { chapters as allChapters, photos, seedActivity, newActivity, USERS } from "./fixtures.js";

/** In-memory Kiosk API with the same semantics as the server contract (docs/architecture.md). */
export class MockApi implements KioskApi {
  store = seedActivity();
  shownLog: ShownReport[] = [];
  statusLog: FrameStatusReport[] = [];
  calls: string[] = [];
  private listeners = new Set<(e: FrameEvent) => void>();
  constructor(
    private cfg: KioskConfig,
    private order = allChapters,
    private latencyMs = 30,
  ) {}

  private delay<T>(v: T): Promise<T> {
    return new Promise((r) => setTimeout(() => r(structuredClone(v)), this.latencyMs));
  }

  config() {
    this.calls.push("config");
    return this.delay(this.cfg);
  }

  programme(after: string | null, count: number): Promise<ProgrammePage> {
    this.calls.push(`programme:${after ?? ""}:${count}`);
    if (!this.order.length) return this.delay({ chapters: [], empty: true });
    const idx = after ? this.order.findIndex((c) => c.id === after) + 1 : 0;
    const out = [];
    for (let i = 0; i < count; i++) out.push(this.order[(idx + i) % this.order.length]!);
    return this.delay({ chapters: out, empty: false });
  }

  activity(assetId: string) {
    this.calls.push(`activity:${assetId}`);
    const p = photos.find((x) => x.id === assetId) ?? this.order.flatMap((c) => c.photos).find((x) => x.id === assetId);
    return this.delay({
      assetId,
      albumId: p?.albumId ?? "",
      activityEnabled: p?.activityEnabled ?? true,
      items: this.store.get(assetId) ?? [],
    });
  }

  createActivity(req: CreateActivityRequest): Promise<FrameActivity> {
    this.calls.push(`create:${req.type}:${req.assetId}`);
    const a = newActivity(req.type, req.assetId, USERS.frame, req.comment ?? null);
    if (!this.store.has(req.assetId)) this.store.set(req.assetId, []);
    this.store.get(req.assetId)!.push(a);
    return this.delay(a);
  }

  async deleteActivity(id: string): Promise<void> {
    this.calls.push(`delete:${id}`);
    for (const [k, list] of this.store) {
      const item = list.find((a) => a.id === id);
      if (item) {
        if (!item.isMine) throw new Error("forbidden: not mine");
        this.store.set(
          k,
          list.filter((a) => a.id !== id),
        );
      }
    }
    await this.delay(null);
  }

  shown(r: ShownReport) {
    this.shownLog.push(r);
    return this.delay(undefined);
  }

  status(r: FrameStatusReport) {
    this.statusLog.push(r);
    return this.delay(undefined);
  }

  events(onEvent: (e: FrameEvent) => void): EventStreamHandle {
    this.listeners.add(onEvent);
    return { close: () => this.listeners.delete(onEvent) };
  }

  emit(e: FrameEvent) {
    if (e.type === "activity" && e.activity.assetId) {
      const list = this.store.get(e.activity.assetId) ?? [];
      list.push(e.activity);
      this.store.set(e.activity.assetId, list);
    }
    for (const l of this.listeners) l(e);
  }
}
