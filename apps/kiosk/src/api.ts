import type {
  AlbumList,
  AlbumPage,
  CreateActivityRequest,
  DisplayHiddenPhoto,
  HistoryPage,
  LikedPage,
  LikedSort,
  FrameActivity,
  FrameEvent,
  FrameStatusReport,
  KioskConfig,
  KioskControlRequest,
  NotificationList,
  PhotoActivity,
  RecentPage,
  TimelinePage,
  ProgrammePage,
  ShownReport,
} from "@frame/shared";

/** Error from the Kiosk HTTP API. `status` 0 means the network failed (offline). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message?: string,
  ) {
    super(message ?? `api ${status}${code ? ` ${code}` : ""}`);
  }
  get unknownFrame(): boolean {
    return this.status === 404 && this.code === "unknown_frame";
  }
  get offline(): boolean {
    return this.status === 0 || this.status >= 500;
  }
}

export interface EventStreamHandle {
  close(): void;
}

/** The kiosk's view of the server (docs/architecture.md, "Kiosk HTTP API"). Mocked by the harness. */
export interface KioskApi {
  config(): Promise<KioskConfig>;
  programme(after: string | null, count: number): Promise<ProgrammePage & { offline?: boolean }>;
  activity(assetId: string): Promise<PhotoActivity>;
  createActivity(req: CreateActivityRequest): Promise<FrameActivity>;
  hidePhoto(assetId: string): Promise<void>;
  deleteActivity(id: string): Promise<void>;
  shown(report: ShownReport): Promise<void>;
  status(report: FrameStatusReport): Promise<void>;
  /** Overview: newest shares first. */
  recent(limit: number): Promise<RecentPage>;
  /** Overview timeline page (newest taken date first); `year` starts at that year. */
  timeline(cursor: string | null, limit: number, year?: number | null): Promise<TimelinePage>;
  notifications(limit: number): Promise<NotificationList>;
  /** Overview «Album»: the frame's included albums with covers. */
  albums(): Promise<AlbumList>;
  /** Photos of one album, newest taken first. */
  album(id: string, cursor: string | null, limit: number): Promise<AlbumPage>;
  /** Overview «Likt»: liked photos; `who` = "all", "mine" or an Immich user id. */
  liked(who: string, sort: LikedSort, cursor: string | null, limit: number): Promise<LikedPage>;
  /** Overview «Varsel»: likes, comments and new shares, newest first. */
  history(cursor: string | null, limit: number): Promise<HistoryPage>;
  /** Overview «Skjulte»: photos hidden from this frame. */
  hidden(): Promise<DisplayHiddenPhoto[]>;
  /** Show a hidden photo on the frame again (no-op in the admin preview). */
  unhide(assetId: string): Promise<void>;
  /** Mark notifications up to `upTo` seen for the whole frame (no-op in the admin preview). */
  markSeen(upTo: number): Promise<void>;
  /** The frame's own pause button: same persisted state as HA (no-op in the admin preview). */
  control(req: KioskControlRequest): Promise<void>;
  /** Subscribe to the SSE stream. `onOpen(false)` signals a broken connection (it reconnects itself). */
  events(onEvent: (e: FrameEvent) => void, onOpen?: (open: boolean) => void): EventStreamHandle;
}

const EVENT_TYPES: FrameEvent["type"][] = ["activity", "control", "settings", "new_photos", "build", "notifications", "photos_hidden"];

/** Reads the display token from `/f/{token}` (any prefix before /f/ is tolerated). */
export function tokenFromPath(pathname: string): string | null {
  const m = /\/f\/([^/?#]+)/.exec(pathname);
  return m ? decodeURIComponent(m[1]!) : null;
}

export function httpApi(token: string, base = "/api", fetchImpl: typeof fetch = fetch.bind(globalThis), preview = false): KioskApi {
  const root = `${base}/f/${encodeURIComponent(token)}`;

  async function call<T>(method: string, path: string, body?: unknown, timeoutMs = 15000): Promise<T> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    let res: Response;
    const headers = new Headers({ accept: "application/json" });
    if (body !== undefined) headers.set("content-type", "application/json");
    if (preview) headers.set("X-Frame-Preview", "1");
    try {
      res = await fetchImpl(root + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctl.signal,
        cache: "no-store",
        credentials: "same-origin",
      });
    } catch (err) {
      throw new ApiError(0, null, String(err));
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      let code: string | null = null;
      try {
        code = ((await res.json()) as { error?: string }).error ?? null;
      } catch {
        /* not json */
      }
      throw new ApiError(res.status, code);
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  return {
    config: () => call<KioskConfig>("GET", "/config"),
    programme: (after, count) => {
      const q = new URLSearchParams({ count: String(Math.min(10, Math.max(1, count))) });
      if (after) q.set("after", after);
      return call<ProgrammePage>("GET", `/programme?${q}`);
    },
    activity: (assetId) => call<PhotoActivity>("GET", `/activity?assetId=${encodeURIComponent(assetId)}`),
    createActivity: (req) => call<FrameActivity>("POST", "/activity", req),
    deleteActivity: (id) => call<void>("DELETE", `/activity/${encodeURIComponent(id)}`),
    hidePhoto: async (id) => { if (!preview) await call<void>("POST", `/photo/${encodeURIComponent(id)}/hide`); },
    shown: async (r) => { if (!preview) await call<void>("POST", "/shown", r); },
    status: async (r) => { if (!preview) await call<void>("POST", "/status", r); },
    recent: (limit) => call<RecentPage>("GET", `/overview/recent?limit=${Math.min(60, Math.max(1, limit))}`),
    timeline: (cursor, limit, year) => {
      const q = new URLSearchParams({ limit: String(Math.min(120, Math.max(1, limit))) });
      if (cursor) q.set("cursor", cursor);
      else if (year) q.set("year", String(year));
      return call<TimelinePage>("GET", `/timeline?${q}`);
    },
    notifications: (limit) => call<NotificationList>("GET", `/notifications?limit=${Math.min(50, Math.max(0, limit))}`),
    albums: () => call<AlbumList>("GET", "/overview/albums"),
    album: (id, cursor, limit) => {
      const q = new URLSearchParams({ limit: String(Math.min(120, Math.max(1, limit))) });
      if (cursor) q.set("cursor", cursor);
      return call<AlbumPage>("GET", `/overview/albums/${encodeURIComponent(id)}?${q}`);
    },
    liked: (who, sort, cursor, limit) => {
      const q = new URLSearchParams({ who, sort, limit: String(Math.min(60, Math.max(1, limit))) });
      if (cursor) q.set("cursor", cursor);
      return call<LikedPage>("GET", `/overview/liked?${q}`);
    },
    history: (cursor, limit) => {
      const q = new URLSearchParams({ limit: String(Math.min(50, Math.max(1, limit))) });
      if (cursor) q.set("cursor", cursor);
      return call<HistoryPage>("GET", `/overview/history?${q}`);
    },
    hidden: () => call<DisplayHiddenPhoto[]>("GET", "/hidden"),
    unhide: async (id) => { if (!preview) await call<void>("DELETE", `/hidden/${encodeURIComponent(id)}`); },
    markSeen: async (upTo) => { if (!preview) await call<void>("POST", "/notifications/seen", { upTo }); },
    control: async (req) => { if (!preview) await call<void>("POST", "/control", req); },
    events(onEvent, onOpen) {
      if (typeof EventSource === "undefined") return { close() {} };
      const es = new EventSource(`${root}/events`);
      for (const type of EVENT_TYPES) {
        es.addEventListener(type, (ev) => {
          try {
            const data = JSON.parse((ev as MessageEvent<string>).data) as Record<string, unknown>;
            onEvent({ ...data, type } as FrameEvent);
          } catch {
            /* ignore malformed event */
          }
        });
      }
      es.onopen = () => onOpen?.(true);
      es.onerror = () => onOpen?.(false);
      return { close: () => es.close() };
    },
  };
}
