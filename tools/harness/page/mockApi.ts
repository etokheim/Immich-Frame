import type {
  AlbumList,
  AlbumPage,
  CreateActivityRequest,
  DisplayHiddenPhoto,
  HistoryItem,
  HistoryPage,
  LikedPage,
  LikedPerson,
  LikedPhoto,
  LikedSort,
  OverviewAlbum,
  FrameActivity,
  FrameEvent,
  FrameNotification,
  FramePhoto,
  FrameStatusReport,
  KioskConfig,
  KioskDevice,
  UpdateDeviceRequest,
  NotificationList,
  OverviewPhoto,
  ProgrammePage,
  RecentPage,
  ShownReport,
  TimelinePage,
} from "@frame/shared";
import { patchOverrides } from "@frame/shared";
import type { KioskApi, EventStreamHandle } from "@frame/kiosk";
import { chapters as allChapters, photos, seedActivity, newActivity, TODAY, USERS } from "./fixtures.js";

/** In-memory Kiosk API with the same semantics as the server contract (docs/architecture.md). */
export class MockApi implements KioskApi {
  store = seedActivity();
  shownLog: ShownReport[] = [];
  statusLog: FrameStatusReport[] = [];
  calls: string[] = [];
  /** Highest notification seq marked seen (the seed leaves the three newest unread). */
  seenSeq = Math.max(0, this.notificationRows().length - 3);
  private listeners = new Set<(e: FrameEvent) => void>();
  constructor(
    private cfg: KioskConfig,
    private order = allChapters,
    private latencyMs = 30,
  ) {}

  private delay<T>(v: T): Promise<T> {
    return new Promise((r) => setTimeout(() => r(structuredClone(v)), this.latencyMs));
  }
  /** Harness: simulate a lost connection for the overview reads (`H.api.overviewOffline = true`). */
  overviewOffline = false;
  private ovDelay<T>(v: T): Promise<T> {
    if (!this.overviewOffline) return this.delay(v);
    return new Promise((_, reject) => setTimeout(() => reject(new TypeError("Failed to fetch")), this.latencyMs));
  }

  /** Device records by id (decision 0019): the mock keeps them like the server. */
  devices = new Map<string, KioskDevice>();
  deviceLog: Array<{ id: string; req: UpdateDeviceRequest }> = [];

  config(deviceId?: string | null) {
    this.calls.push("config");
    if (!deviceId) return this.delay(this.cfg);
    if (!this.devices.has(deviceId)) this.devices.set(deviceId, { id: deviceId, name: `Eining ${this.devices.size + 1}`, overrides: {}, updatedAt: new Date(0).toISOString() });
    return this.delay({ ...this.cfg, device: this.devices.get(deviceId)! });
  }

  async updateDevice(id: string, req: UpdateDeviceRequest): Promise<KioskDevice> {
    this.deviceLog.push({ id, req });
    const cur = this.devices.get(id) ?? { id, name: `Eining ${this.devices.size + 1}`, overrides: {}, updatedAt: new Date(0).toISOString() };
    const next: KioskDevice = { ...cur, name: req.name ?? cur.name, overrides: req.overrides ? patchOverrides(cur.overrides, req.overrides) : cur.overrides, updatedAt: new Date().toISOString() };
    this.devices.set(id, next);
    await this.delay(undefined);
    for (const l of this.listeners) l({ type: "device", device: next });
    return structuredClone(next);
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

  async hidePhoto(id: string): Promise<void> {
    this.calls.push(`hide:${id}`);
    this.order = this.order.map((c) => ({ ...c, photos: c.photos.filter((p) => p.id !== id) })).filter((c) => c.photos.length > 0);
    await this.delay(undefined);
  }

  shown(r: ShownReport) {
    this.shownLog.push(r);
    return this.delay(undefined);
  }

  status(r: FrameStatusReport) {
    this.statusLog.push(r);
    return this.delay(undefined);
  }

  private overviewPhoto(p: FramePhoto): OverviewPhoto {
    const i = photos.indexOf(p);
    return { ...p, thumb: p.src, sharedAt: p.isNew ? new Date(new Date(TODAY).getTime() - (i + 1) * 47 * 60000).toISOString() : null };
  }

  recent(limit: number): Promise<RecentPage> {
    this.calls.push(`recent:${limit}`);
    const ordered = [...photos.filter((p) => p.isNew), ...photos.filter((p) => !p.isNew).reverse()];
    return this.ovDelay({ photos: ordered.slice(0, limit).map((p) => this.overviewPhoto(p)) });
  }

  timeline(cursor: string | null, limit: number, year?: number | null): Promise<TimelinePage> {
    this.calls.push(`timeline:${cursor ?? ""}:${year ?? ""}`);
    const sorted = [...photos].sort((a, b) => ((a.takenAt ?? "") < (b.takenAt ?? "") ? 1 : (a.takenAt ?? "") > (b.takenAt ?? "") ? -1 : a.id.localeCompare(b.id)));
    let start = cursor ? Number(cursor) : 0;
    if (!cursor && year) start = Math.max(0, sorted.findIndex((p) => !!p.takenAt && Number(p.takenAt.slice(0, 4)) <= year));
    const page = sorted.slice(start, start + limit);
    const out: TimelinePage = { photos: page.map((p) => this.overviewPhoto(p)), nextCursor: start + limit < sorted.length ? String(start + limit) : null };
    if (!cursor) {
      const years = new Map<number | null, number>();
      for (const p of sorted) {
        const y = p.takenAt ? Number(p.takenAt.slice(0, 4)) : null;
        years.set(y, (years.get(y) ?? 0) + 1);
      }
      out.years = [...years].map(([y, count]) => ({ year: y, count }));
    }
    return this.ovDelay(out);
  }

  /** Photos hidden from the frame (two seeded: one from the display, one from the admin). */
  hiddenList: DisplayHiddenPhoto[] = [
    { assetId: photos[50]!.id, hiddenAt: new Date(new Date(TODAY).getTime() - 3 * 86400000).toISOString(), source: "display", takenAt: photos[50]!.takenAt, albumName: photos[50]!.albumName, thumb: photos[50]!.src, thumbhash: null },
    { assetId: photos[53]!.id, hiddenAt: new Date(new Date(TODAY).getTime() - 20 * 86400000).toISOString(), source: "admin", takenAt: photos[53]!.takenAt, albumName: photos[53]!.albumName, thumb: photos[53]!.src, thumbhash: null },
  ];

  private albumCard(id: string): OverviewAlbum | null {
    const list = photos.filter((p) => p.albumId === id);
    if (!list.length) return null;
    const cover = [...list].sort((a, b) => ((a.takenAt ?? "") < (b.takenAt ?? "") ? 1 : -1))[0]!;
    const shared = list.map((p) => this.overviewPhoto(p).sharedAt).filter(Boolean).sort().reverse()[0] ?? null;
    return { id, name: list[0]!.albumName, count: list.length, cover: { id: cover.id, thumb: cover.src, thumbhash: null, width: cover.width, height: cover.height }, latestSharedAt: shared };
  }

  albums(): Promise<AlbumList> {
    this.calls.push("albums");
    const ids = [...new Set(photos.map((p) => p.albumId))];
    const albums = ids.map((id) => this.albumCard(id)!).sort((a, b) => a.name.localeCompare(b.name, "nn"));
    return this.ovDelay({ albums });
  }

  album(id: string, cursor: string | null, limit: number): Promise<AlbumPage> {
    this.calls.push(`album:${id}:${cursor ?? ""}`);
    const list = photos.filter((p) => p.albumId === id).sort((a, b) => ((a.takenAt ?? "") < (b.takenAt ?? "") ? 1 : (a.takenAt ?? "") > (b.takenAt ?? "") ? -1 : a.id.localeCompare(b.id)));
    const start = cursor ? Number(cursor) : 0;
    const out: AlbumPage = { photos: list.slice(start, start + limit).map((p) => this.overviewPhoto(p)), nextCursor: start + limit < list.length ? String(start + limit) : null };
    if (!cursor) out.album = this.albumCard(id) ?? undefined;
    return this.ovDelay(out);
  }

  liked(who: string, sort: LikedSort, cursor: string | null, limit: number): Promise<LikedPage> {
    this.calls.push(`liked:${who}:${sort}:${cursor ?? ""}`);
    const people = new Map<string, LikedPerson>();
    const items: LikedPhoto[] = [];
    for (const [assetId, list] of this.store) {
      const p = photos.find((x) => x.id === assetId);
      if (!p || this.hiddenList.some((h) => h.assetId === assetId)) continue;
      const likes = list.filter((a) => a.type === "like").sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      if (!likes.length) continue;
      for (const l of likes) {
        const e = people.get(l.user.id) ?? { id: l.user.id, name: l.user.name, count: 0, isMine: l.isMine };
        e.count++;
        people.set(l.user.id, e);
      }
      const match = who === "all" ? likes : likes.filter((l) => (who === "mine" ? l.isMine : l.user.id === who));
      if (!match.length) continue;
      items.push({ ...this.overviewPhoto(p), likes: likes.length, likedAt: match[0]!.createdAt, likedBy: likes.slice(0, 4).map((l) => ({ id: l.user.id, name: l.user.name, isMine: l.isMine })) });
    }
    items.sort((a, b) => (sort === "most" ? b.likes - a.likes : 0) || (a.likedAt < b.likedAt ? 1 : a.likedAt > b.likedAt ? -1 : a.id.localeCompare(b.id)));
    const start = cursor ? Number(cursor) : 0;
    const out: LikedPage = { photos: items.slice(start, start + limit), nextCursor: start + limit < items.length ? String(start + limit) : null };
    if (!cursor) out.people = [...people.values()].sort((a, b) => Number(b.isMine) - Number(a.isMine) || b.count - a.count || a.name.localeCompare(b.name, "nn"));
    return this.ovDelay(out);
  }

  history(cursor: string | null, limit: number): Promise<HistoryPage> {
    this.calls.push(`history:${cursor ?? ""}`);
    const rows = this.notificationRows();
    const items: HistoryItem[] = rows.map((a, i) => ({
      kind: a.type,
      seq: i + 1,
      id: a.id,
      comment: a.comment,
      createdAt: a.createdAt,
      user: a.user,
      photo: this.overviewPhoto(photos.find((p) => p.id === a.assetId) ?? photos[0]!),
      unread: i + 1 > this.seenSeq,
    }));
    const fresh = photos.filter((p) => p.isNew).map((p) => this.overviewPhoto(p));
    items.push({ kind: "share", id: "share-marit", createdAt: fresh[0]!.sharedAt!, user: USERS.marit, count: fresh.length, albumName: fresh[0]!.albumName, photos: fresh.slice(0, 4) });
    const older = [photos[9]!, photos[11]!, photos[13]!].map((p) => this.overviewPhoto(p));
    items.push({ kind: "share", id: "share-ola", createdAt: new Date(new Date(TODAY).getTime() - 2 * 86400000 - 3600000).toISOString(), user: USERS.ola, count: 3, albumName: null, photos: older });
    items.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id.localeCompare(b.id)));
    const start = cursor ? Number(cursor) : 0;
    return this.ovDelay({ items: items.slice(start, start + limit), nextCursor: start + limit < items.length ? String(start + limit) : null });
  }

  hidden(): Promise<DisplayHiddenPhoto[]> {
    this.calls.push("hidden");
    return this.ovDelay(this.hiddenList);
  }

  async unhide(id: string): Promise<void> {
    this.calls.push(`unhide:${id}`);
    this.hiddenList = this.hiddenList.filter((h) => h.assetId !== id);
    await this.delay(undefined);
  }

  /** Likes/comments by others in arrival order (seq = index + 1), like the server's notifications table. */
  private notificationRows(): FrameActivity[] {
    return [...this.store.values()]
      .flat()
      .filter((a) => !a.isMine && a.assetId)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id.localeCompare(b.id)));
  }

  private counts() {
    const rows = this.notificationRows();
    return { rows, unread: Math.max(0, rows.length - this.seenSeq), latestSeq: rows.length };
  }

  notifications(limit: number): Promise<NotificationList> {
    this.calls.push(`notifications:${limit}`);
    const { rows, unread, latestSeq } = this.counts();
    const items: FrameNotification[] = rows
      .map((a, i) => ({ a, seq: i + 1 }))
      .reverse()
      .slice(0, limit)
      .map(({ a, seq }) => ({
        seq,
        id: a.id,
        type: a.type,
        comment: a.comment,
        createdAt: a.createdAt,
        user: a.user,
        photo: this.overviewPhoto(photos.find((p) => p.id === a.assetId) ?? photos[0]!),
        unread: seq > this.seenSeq,
      }));
    return this.delay({ items, unread, latestSeq });
  }

  async markSeen(upTo: number): Promise<void> {
    this.calls.push(`seen:${upTo}`);
    this.seenSeq = Math.max(this.seenSeq, Math.min(upTo, this.counts().latestSeq));
    await this.delay(undefined);
    const { unread, latestSeq } = this.counts();
    for (const l of this.listeners) l({ type: "notifications", unread, latestSeq });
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
    // the server's poller follows a like/comment by someone else with the new unread count
    if (e.type === "activity" && !e.activity.isMine) {
      const { unread, latestSeq } = this.counts();
      for (const l of this.listeners) l({ type: "notifications", unread, latestSeq });
    }
  }
}
