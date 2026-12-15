import { REQUIRED_IMMICH_PERMISSIONS, type FrameSettings, type ImmichPermission, type LiveFrameStatus } from "@frame/shared";
import type { AdminKey } from "./i18n";

/** Validation result: null when valid, else an i18n key. Mirrors the server's zod limits. */
export type Problem = AdminKey | null;

export function usernameProblem(username: string): Problem {
  const v = username.trim();
  if (!v) return "valid.usernameRequired";
  if (v.length > 64) return "valid.usernameLong";
  return null;
}

export function passwordProblem(password: string, repeat?: string): Problem {
  if (password.length < 10) return "valid.passwordShort";
  if (password.length > 256) return "valid.passwordLong";
  if (repeat !== undefined && password !== repeat) return "valid.passwordMismatch";
  return null;
}

export function nameProblem(name: string): Problem {
  const v = name.trim();
  if (!v) return "valid.nameRequired";
  if (v.length > 120) return "valid.nameLong";
  return null;
}

/** Calendar date YYYY-MM-DD that actually exists (2023-02-29 does not). */
export function dateProblem(date: string): Problem {
  if (!date) return "valid.dateRequired";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return "valid.dateInvalid";
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? null : "valid.dateInvalid";
}

/** Immich base URL: http(s), no credentials/query/hash. Trailing slashes and a trailing /api are trimmed. */
export function normalizeImmichUrl(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash) return null;
  const path = u.pathname.replace(/\/+$/, "").replace(/\/api$/, "");
  return `${u.origin}${path}`;
}

export function timeProblem(value: string): Problem {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? null : "valid.timeInvalid";
}

/** The deep link documented in decision 0002. */
export function apiKeysUrl(immichUrl: string): string {
  return `${immichUrl.replace(/\/+$/, "")}/user-settings?isOpen=api-keys`;
}

export interface PermissionRow { id: ImmichPermission; label: AdminKey; state: "ok" | "missing" | "unknown" }

/**
 * Checklist in the server's canonical order. `missing === undefined` means no validation has run yet
 * (show the list as instructions); an empty array means every permission was confirmed.
 */
export function permissionChecklist(missing?: readonly string[]): PermissionRow[] {
  const gone = new Set(missing ?? []);
  return REQUIRED_IMMICH_PERMISSIONS.map(id => ({
    id,
    label: `perm.${id}` as AdminKey,
    state: missing === undefined ? "unknown" : gone.has(id) ? "missing" : "ok",
  }));
}

/** Kiosks report every minute; allow for one missed report before calling a screen offline. */
export const ONLINE_WINDOW_MS = 150_000;
export function isOnline(status: LiveFrameStatus | null, now: number): boolean {
  if (!status) return false;
  const at = Date.parse(status.receivedAt);
  return Number.isFinite(at) && now - at <= ONLINE_WINDOW_MS;
}

export function settingsEqual(a: FrameSettings, b: FrameSettings): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A readable temporary password: four words-ish chunks from an unambiguous alphabet (≥ 10 chars). */
export function generatePassword(random: (n: number) => Uint8Array = n => crypto.getRandomValues(new Uint8Array(n))): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = random(16);
  const chars = Array.from(bytes, b => alphabet[b % alphabet.length]!);
  return [0, 4, 8, 12].map(i => chars.slice(i, i + 4).join("")).join("-");
}

/** Age on the next birthday on or after `today` (both YYYY-MM-DD). */
export function nextAge(date: string, today: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const [ty, tm, td] = today.split("-").map(Number) as [number, number, number];
  const passed = m < tm || (m === tm && d < td);
  return ty - y + (passed ? 1 : 0);
}

export function timeZones(current: string): string[] {
  let zones: string[] = [];
  try { zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? []; } catch { zones = []; }
  if (!zones.length) zones = ["Europe/Oslo", "Europe/Stockholm", "Europe/Copenhagen", "Europe/London", "UTC"];
  return zones.includes(current) ? zones : [current, ...zones];
}
