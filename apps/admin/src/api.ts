import type { AdminApiError } from "@frame/shared";

export class ApiFailure extends Error {
  constructor(readonly status: number, readonly body: AdminApiError) { super(body.error); }
  get code() { return this.body.error; }
}

type Listener = () => void;
const unauthorized = new Set<Listener>();
/** Fired when any authenticated call returns 401 login_required (expired session). */
export function onUnauthorized(fn: Listener) { unauthorized.add(fn); return () => { unauthorized.delete(fn); }; }

/** Same-origin JSON call to the frame server; paths are absolute "/api/..." (see docs/architecture.md). */
export async function api<T = void>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: init.method ?? "GET",
      credentials: "same-origin",
      headers: init.body === undefined ? { Accept: "application/json" } : { Accept: "application/json", "Content-Type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiFailure(0, { error: "network" });
  }
  if (res.status === 204) return undefined as T;
  let data: unknown = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) {
    const body = (data && typeof data === "object" && "error" in data ? data : { error: `http_${res.status}` }) as AdminApiError;
    if (res.status === 401 && body.error === "login_required") unauthorized.forEach(fn => fn());
    throw new ApiFailure(res.status, body);
  }
  return data as T;
}

export const codeOf = (e: unknown) => (e instanceof ApiFailure ? e.code : "network");
