/** Settings a frame owner can change. Kept deliberately small (decision 0005). */
export type Tempo = "roleg" | "normal" | "livleg";
export type MotionLevel = "full" | "redusert" | "ingen";

export interface EveningSettings {
  enabled: boolean;
  /** Local time "HH:MM" in the frame's time zone. */
  start: string;
  end: string;
  themeId: string;
  /** 0..1 brightness multiplier applied in evening mode. */
  dim: number;
}

export interface FrameSettings {
  themeId: string;
  tempo: Tempo;
  motion: MotionLevel;
  captions: boolean;
  /** «Tilpass tema til bileta»: allow content-matched themes per chapter. */
  matchContent: boolean;
  evening: EveningSettings;
  /** IANA time zone used for schedules, on-this-day and birthdays. */
  timeZone: string;
  /**
   * Minutes without interaction after which a pause started on the frame itself resumes (0 = never).
   * Optional for settings stored before it existed; the kiosk then uses 10.
   */
  pauseMinutes?: number;
}

export const DEFAULT_FRAME_SETTINGS: FrameSettings = {
  themeId: "galleriveggen",
  tempo: "normal",
  motion: "full",
  captions: true,
  matchContent: true,
  evening: { enabled: true, start: "20:00", end: "07:00", themeId: "kino", dim: 0.85 },
  timeZone: "Europe/Oslo",
  pauseMinutes: 10,
};

/** Persistent control API state, separate from the owner's settings. */
export interface FrameOverrides {
  /** null follows the frame's schedule. */
  evening: boolean | null;
  /** null follows automatic theme selection. */
  theme: string | null;
  /** null follows day/evening brightness; otherwise 0..1. */
  dim: number | null;
  paused: boolean;
}

export const DEFAULT_FRAME_OVERRIDES: Readonly<FrameOverrides> = { evening: null, theme: null, dim: null, paused: false };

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
  /** Server time (ISO) so the kiosk can correct clock skew. */
  now: string;
}
