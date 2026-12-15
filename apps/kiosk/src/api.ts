import type {
  CreateActivityRequest,
  FrameActivity,
  FrameEvent,
  FrameStatusReport,
  KioskConfig,
  PhotoActivity,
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
  programme(after: string | null, count: number): Promise<ProgrammePage>;
  activity(assetId: string): Promise<PhotoActivity>;
  createActivity(req: CreateActivityRequest): Promise<FrameActivity>;
  deleteActivity(id: string): Promise<void>;
  shown(report: ShownReport): Promise<void>;
  status(report: FrameStatusReport): Promise<void>;
  /** Subscribe to the SSE stream. `onOpen(false)` signals a broken connection (it reconnects itself). */
  events(onEvent: (e: FrameEvent) => void, onOpen?: (open: boolean) => void): EventStreamHandle;
}

const EVENT_TYPES: FrameEvent["type"][] = ["activity", "control", "settings", "new_photos", "build", "photos_hidden"];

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
    shown: async (r) => { if (!preview) await call<void>("POST", "/shown", r); },
    status: async (r) => { if (!preview) await call<void>("POST", "/status", r); },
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
