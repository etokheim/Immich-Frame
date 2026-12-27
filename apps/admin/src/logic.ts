import { REQUIRED_IMMICH_PERMISSIONS, type AdminFrame, type DeviceOverrides, type DeviceOverridesPatch, type FrameSettings, type ImmichKey, type ImmichPermission, type LiveFrameStatus } from "@frame/shared";
import { t, type AdminKey } from "./i18n";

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

/**
 * A device override as its form control holds it: controls work with strings and "" means inherit, while the
 * stored values are strings, numbers or booleans (so `false` is a choice, never "not set").
 */
export function overrideToForm(value: DeviceOverrides[keyof DeviceOverrides]): string {
  return value === undefined ? "" : String(value);
}
export function overrideFromForm<K extends keyof DeviceOverrides>(key: K, raw: string): DeviceOverridesPatch[K] {
  const value = raw === "" ? null : key === "dim" ? Number(raw) : key === "livePhotos" ? raw === "true" : raw;
  return value as DeviceOverridesPatch[K];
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

/** Host part of an Immich URL for compact labels ("immich.example.no"). */
export function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

/** "Bileteramme · immich.example.no · brukt av 2 rammer" — never includes the secret (the server never sends it). */
export function keyLabel(k: ImmichKey): string {
  const used = k.frameCount === 0 ? t("keys.unused") : k.frameCount === 1 ? t("keys.usedByOne") : t("keys.usedBy", { count: k.frameCount });
  return `${k.frameUser.name} · ${hostOf(k.immichUrl)} · ${used}`;
}

/** One-line album summary for a collapsed section: "Alle album unnateke 2", "3 valde album". */
export function albumSummary(f: Pick<AdminFrame, "albumMode" | "albums">): string {
  if (f.albumMode === "selected") return f.albums.included === 1 ? t("summary.albumsSelectedOne") : t("summary.albumsSelected", { count: f.albums.included });
  const hidden = f.albums.total - f.albums.included;
  return hidden > 0 ? t("summary.albumsAllExcept", { count: hidden }) : t("summary.albumsAll");
}

/**
 * Which setup sections start collapsed on a visit. Only for a frame that is fully set up (connected,
 * synced, and a screen has reported); during onboarding every section stays open. A section with a
 * problem never starts collapsed.
 */
export type CollapsibleSection = "immich" | "album" | "home-assistant";
export function initiallyCollapsed(f: AdminFrame): Record<CollapsibleSection, boolean> {
  const settled = f.configured && !!f.syncedAt && !!f.status;
  return {
    immich: settled && !f.lastSync?.error,
    album: settled && f.albums.included > 0 && (f.lastSync?.result?.assets ?? 0) > 0,
    "home-assistant": settled,
  };
}

export type Appearance = "system" | "light" | "dark";
export const APPEARANCE_KEY = "bileteramma.appearance";
export function parseAppearance(v: string | null | undefined): Appearance {
  return v === "light" || v === "dark" ? v : "system";
}
/** The effective colour scheme for a stored preference and the system's preference. */
export function resolveAppearance(pref: Appearance, systemDark: boolean): "light" | "dark" {
  return pref === "system" ? (systemDark ? "dark" : "light") : pref;
}

export interface PreviewSize { id: "surface" | "wide" | "portrait"; width: number; height: number }
export const PREVIEW_SIZES: readonly PreviewSize[] = [
  { id: "surface", width: 1440, height: 960 },
  { id: "wide", width: 1280, height: 720 },
  { id: "portrait", width: 768, height: 1024 },
];
/** Scale a preview viewport into a box: fit the width, but never taller than maxHeight. */
export function previewScale(size: Pick<PreviewSize, "width" | "height">, boxWidth: number, maxHeight: number): number {
  if (boxWidth <= 0) return 0;
  return Math.min(boxWidth / size.width, maxHeight / size.height, 1);
}
