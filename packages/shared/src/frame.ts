/** Settings a frame owner can change. Kept deliberately small (decision 0005). */
export type Tempo = "roleg" | "normal" | "livleg";
export type MotionLevel = "full" | "redusert" | "ingen";

/**
 * When evening mode (kveldsmodus) applies (decision 0010):
 * - `schedule`: inside the `start`–`end` window;
 * - `system`: the display device's colour scheme (`prefers-color-scheme: dark`);
 * - `home_assistant`: the dark mode Home Assistant passes in (`?scheme=` or postMessage), else the schedule;
 * - `always` / `never`.
 * A persisted HA `evening` override wins over every mode.
 */
export type EveningMode = "schedule" | "system" | "home_assistant" | "always" | "never";
export const EVENING_MODES: readonly EveningMode[] = ["schedule", "system", "home_assistant", "always", "never"];

export interface EveningSettings {
  mode: EveningMode;
  /**
   * Local time "HH:MM" in the time zone (frame default or device override). The same window is the
   * schedule for appearance (`appearance.mode = "schedule"`): dark from `start` to `end`.
   */
  start: string;
  end: string;
  /**
   * «Kveldstema» (decision 0019): an optional theme that takes over in the evening, e.g. Kino. `null`
   * keeps the device's theme (which then shows its dark appearance if it has one). Frames from before
   * the split keep their stored value (Kino by default), so a deployed frame looks the same.
   */
  themeId: string | null;
  /** 0..1 brightness of photos and light paper (mats, cards) in evening mode. Never dims a dark wall. */
  dim: number;
}

/** A theme's colour scheme. */
export type Scheme = "light" | "dark";

/**
 * Where the appearance (Utsjånad: light/dark variant of a theme) comes from (decision 0019):
 * - `system`: the display device's `prefers-color-scheme` (Følg eininga);
 * - `home_assistant`: HA's dark mode passed in by the dashboard (Følg Home Assistant);
 * - `schedule`: dark inside the evening window (`evening.start`–`evening.end`) (Tidsplan);
 * - `light` / `dark`: always.
 * `system` and `home_assistant` fall back to the schedule window while their signal is unknown.
 * A theme with only one scheme keeps it.
 */
export type AppearanceMode = "system" | "home_assistant" | "schedule" | "light" | "dark";
export const APPEARANCE_MODES: readonly AppearanceMode[] = ["system", "home_assistant", "schedule", "light", "dark"];

export interface AppearanceSettings {
  mode: AppearanceMode;
}

export interface FrameSettings {
  themeId: string;
  tempo: Tempo;
  motion: MotionLevel;
  captions: boolean;
  /** «Tilpass tema til bileta»: allow content-matched themes per chapter. */
  matchContent: boolean;
  evening: EveningSettings;
  /**
   * Light/dark appearance (decision 0019). Optional for settings stored before it existed;
   * `upgradeSettings` derives it from the evening mode.
   */
  appearance?: AppearanceSettings;
  /**
   * IANA time zone used for schedules, on-this-day and birthdays. The frame's value is the default for
   * its devices; a device may override it for its own schedules (decision 0019).
   */
  timeZone: string;
  /**
   * Minutes without interaction after which a display's own pause resumes (0 = never). Pause is per
   * display and never stored on the server (decision 0012).
   * Optional for settings stored before it existed; the kiosk then uses 10.
   */
  pauseMinutes?: number;
  /**
   * «Levande bilete» (decision 0022): play a live photo's short motion clip once, silently, when the photo
   * appears. New frames start with it on; settings stored before it existed read as off (`upgradeSettings`).
   */
  livePhotos?: boolean;
}

export const DEFAULT_FRAME_SETTINGS: FrameSettings = {
  themeId: "galleriveggen",
  tempo: "normal",
  motion: "full",
  captions: true,
  matchContent: true,
  evening: { mode: "schedule", start: "20:00", end: "07:00", themeId: null, dim: 0.8 },
  appearance: { mode: "schedule" },
  timeZone: "Europe/Oslo",
  pauseMinutes: 10,
  livePhotos: true,
};

/** Persistent control API state, separate from the owner's settings. Frame-wide: applies to every device. */
export interface FrameOverrides {
  /** null follows each device's evening mode. */
  evening: boolean | null;
  /** null follows automatic theme selection. */
  theme: string | null;
  /** null follows the evening brightness; otherwise 0..1 brightness of photos and paper (always on). */
  dim: number | null;
}

export const DEFAULT_FRAME_OVERRIDES: Readonly<FrameOverrides> = { evening: null, theme: null, dim: null };

/** What the kiosk receives from GET /api/f/{token}/config */
export interface KioskConfig {
  frameId: string;
  name: string;
  locale: "nn";
  settings: FrameSettings;
  /** Always sent by current servers; optional for older servers and kiosk fixtures. */
  overrides?: FrameOverrides;
  /** Immich user the frame acts as (likes/comments are attributed to it). */
  frameUser: { id: string; name: string };
  /** Server build id; kiosk reloads when it changes. */
  buildId: string;
  /** Album-level theme overrides, albumId -> themeId. */
  albumThemes: Record<string, string>;
  /**
   * Origins allowed to send `{type: "immich-family-frame:scheme", scheme}` postMessages (the Home
   * Assistant origins from the server's frame-ancestors policy). Optional for older servers.
   */
  haOrigins?: string[];
  /** Server time (ISO) so the kiosk can correct clock skew. */
  now: string;
  /**
   * This display device's record when the kiosk sent `?device=<id>` (decision 0019). Absent for the admin
   * preview, older servers and fixtures.
   */
  device?: KioskDevice;
}

// ------------------------------------------------------------------ devices (decision 0019)

/**
 * Per-device overrides. A missing key inherits the frame's shared default; the server stores only set
 * keys. In a PATCH/PUT, `null` clears a key (back to inherit).
 */
export interface DeviceOverrides {
  themeId?: string;
  appearance?: AppearanceMode;
  evening?: EveningMode;
  /** Evening brightness of photos and paper, 0.2..1. */
  dim?: number;
  tempo?: Tempo;
  motion?: MotionLevel;
  timeZone?: string;
  /** «Levande bilete» on this device (decision 0022). */
  livePhotos?: boolean;
}
export type DeviceOverridesPatch = { [K in keyof DeviceOverrides]?: DeviceOverrides[K] | null };
export const DEVICE_OVERRIDE_KEYS = ["themeId", "appearance", "evening", "dim", "tempo", "motion", "timeZone", "livePhotos"] as const satisfies readonly (keyof DeviceOverrides)[];

/** One browser showing the frame. Several devices share a display token; each has its own id. */
export interface KioskDevice {
  id: string;
  /** Friendly name, editable on the device and in the admin. */
  name: string;
  overrides: DeviceOverrides;
  /** ISO time of the last change to name/overrides (the kiosk keeps the newer of server and local copy). */
  updatedAt: string;
}

/** PUT /api/f/{token}/devices/{deviceId} and PATCH /api/frames/{frameId}/devices/{deviceId}. */
export interface UpdateDeviceRequest {
  name?: string;
  overrides?: DeviceOverridesPatch;
}

/** A device id: generated by the kiosk, stored in localStorage. */
export const DEVICE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** Apply a patch to overrides: `null` removes a key, `undefined` leaves it. Unknown keys are dropped. */
export function patchOverrides(current: DeviceOverrides, patch: DeviceOverridesPatch): DeviceOverrides {
  const out: Record<string, unknown> = {};
  for (const k of DEVICE_OVERRIDE_KEYS) {
    const v = k in patch ? patch[k] : current[k];
    if (v !== null && v !== undefined) out[k] = v;
  }
  return out as DeviceOverrides;
}

/**
 * The settings one device runs with: the frame's shared settings with the device's overrides on top.
 * Unset overrides inherit. Pure; used by the kiosk, the server (status) and the admin (inherited labels).
 */
export function effectiveSettings(frame: FrameSettings, o: DeviceOverrides | null | undefined): FrameSettings {
  const s = upgradeSettings(frame);
  if (!o) return s;
  return {
    ...s,
    themeId: o.themeId ?? s.themeId,
    tempo: o.tempo ?? s.tempo,
    motion: o.motion ?? s.motion,
    timeZone: o.timeZone ?? s.timeZone,
    livePhotos: o.livePhotos ?? s.livePhotos,
    evening: {
      ...s.evening,
      mode: o.evening ?? s.evening.mode,
      dim: o.dim ?? s.evening.dim,
      // a device that picked its own theme keeps it in the evening too (no frame-wide Kveldstema)
      themeId: o.themeId ? null : s.evening.themeId,
    },
    appearance: { mode: o.appearance ?? s.appearance!.mode },
  };
}

/** Evening mode → the appearance source it implies for settings stored before the split (migration 10). */
export function appearanceFromEvening(mode: EveningMode): AppearanceMode {
  return mode === "always" ? "dark" : mode === "never" ? "light" : mode;
}

/**
 * Upgrades settings stored or sent by older versions: `evening.enabled` → `evening.mode`, and a
 * missing `appearance` follows the evening mode (so a frame that went dark in the evening still does).
 */
export function upgradeSettings<T extends Partial<FrameSettings>>(settings: T): T & { appearance: AppearanceSettings; livePhotos: boolean } {
  const evening = upgradeEvening(settings.evening);
  const appearance = settings.appearance && APPEARANCE_MODES.includes(settings.appearance.mode)
    ? settings.appearance
    : { mode: appearanceFromEvening(evening?.mode ?? "schedule") };
  // a frame from before live photos stays still until its owner turns them on (decision 0022)
  return { ...settings, ...(evening ? { evening } : {}), appearance, livePhotos: settings.livePhotos ?? false };
}

/**
 * Upgrades settings stored or sent by older versions: `evening.enabled` became `evening.mode`
 * (`true` → `schedule`, `false` → `never`). Returns the input unchanged when already current.
 */
export function upgradeEvening<T>(evening: T): T {
  if (!evening || typeof evening !== "object" || "mode" in evening || !("enabled" in evening)) return evening;
  const { enabled, ...rest } = evening as Record<string, unknown>;
  return { ...rest, mode: enabled === false ? "never" : "schedule" } as T;
}

/** Local "HH:MM" in an IANA zone (falls back to the device zone for an invalid zone). */
export function localHM(date: Date | number, timeZone: string): string {
  const d = typeof date === "number" ? new Date(date) : date;
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  } catch {
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
}

/** Inside a daily HH:MM window; windows may cross midnight; an empty window (start = end) is never active. */
export function inWindow(hm: string, start: string, end: string): boolean {
  if (start === end) return false;
  return start < end ? hm >= start && hm < end : hm >= start || hm < end;
}

/** What the kiosk knows besides the clock. `null`/`undefined` = unknown. */
export interface EveningSignals {
  /** Persisted HA `evening` override (or an admin preview's forced value). Wins over every mode. */
  override?: boolean | null;
  /** `prefers-color-scheme: dark` on the display device. */
  systemDark?: boolean | null;
  /** Home Assistant's dark mode as passed in by the dashboard. */
  haScheme?: "dark" | "light" | null;
}

/**
 * Evening right now. Precedence: override → mode (`always`/`never`/`system`/`home_assistant`) → schedule.
 * `system` and `home_assistant` fall back to the schedule window while their signal is unknown.
 */
export function resolveEvening(settings: Pick<FrameSettings, "evening" | "timeZone">, now: Date | number, signals: EveningSignals = {}): boolean {
  if (typeof signals.override === "boolean") return signals.override;
  const ev = settings.evening;
  switch (ev.mode) {
    case "always": return true;
    case "never": return false;
    case "system": if (typeof signals.systemDark === "boolean") return signals.systemDark; break;
    case "home_assistant": if (signals.haScheme === "dark" || signals.haScheme === "light") return signals.haScheme === "dark"; break;
  }
  return inWindow(localHM(now, settings.timeZone), ev.start, ev.end);
}

/**
 * The appearance a device asks for right now (decision 0019): the appearance source, falling back to the
 * evening window for `system`/`home_assistant` while their signal is unknown. The HA `evening` override
 * does not change it (evening only dims). `preview` (admin preview only) forces it.
 */
export function resolveAppearance(settings: Pick<FrameSettings, "appearance" | "evening" | "timeZone">, now: Date | number,
  signals: Omit<EveningSignals, "override"> & { preview?: Scheme | null } = {}): Scheme {
  if (signals.preview === "dark" || signals.preview === "light") return signals.preview;
  const mode = settings.appearance?.mode ?? appearanceFromEvening(settings.evening.mode);
  switch (mode) {
    case "light": return "light";
    case "dark": return "dark";
    case "system": if (typeof signals.systemDark === "boolean") return signals.systemDark ? "dark" : "light"; break;
    case "home_assistant": if (signals.haScheme === "dark" || signals.haScheme === "light") return signals.haScheme; break;
  }
  return inWindow(localHM(now, settings.timeZone), settings.evening.start, settings.evening.end) ? "dark" : "light";
}

/** The scheme a theme actually shows: the wanted one when it has it, else its only (first) scheme. */
export function themeScheme(schemes: readonly Scheme[] | undefined, fallback: Scheme, wanted: Scheme): Scheme {
  const list = schemes?.length ? schemes : [fallback];
  return list.includes(wanted) ? wanted : list[0]!;
}
