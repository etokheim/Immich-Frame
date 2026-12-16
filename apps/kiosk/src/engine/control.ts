import type { ChapterInfo, ControlCommand, FrameOverrides, FrameSettings, FrameStatusReport } from "@frame/shared";
import { DEFAULT_FRAME_OVERRIDES, resolveEvening } from "@frame/shared";

export { localHM, inWindow } from "@frame/shared";

/** `?scheme=dark|light` from the display URL (set by an HA dashboard), else null. */
export function schemeParam(search: string): "dark" | "light" | null {
  const v = new URLSearchParams(search).get("scheme");
  return v === "dark" || v === "light" ? v : null;
}

/** HA dark-mode message: `{type: "immich-family-frame:scheme", scheme: "dark" | "light"}` from an allowed origin. */
export function haSchemeMessage(e: { origin: string; data: unknown }, allowed: readonly string[]): "dark" | "light" | null {
  if (!allowed.includes(e.origin)) return null;
  const d = e.data as { type?: unknown; scheme?: unknown } | null;
  if (!d || typeof d !== "object" || d.type !== "immich-family-frame:scheme") return null;
  return d.scheme === "dark" || d.scheme === "light" ? d.scheme : null;
}

export function haScreenPausedMessage(e: Pick<MessageEvent, "source" | "origin" | "data">,
                                      parent: Window, allowed: readonly string[]): boolean | null {
  if (e.source !== parent || !allowed.includes(e.origin)) return null;
  const d = e.data as { type?: unknown; paused?: unknown } | null;
  return d?.type === "immich-family-frame:screen-pause" && typeof d.paused === "boolean" ? d.paused : null;
}

/**
 * Home Assistant control state (decision 0010). Seeded from the persisted `KioskConfig.overrides` at boot
 * and updated by control commands; pure so it can be unit-tested without a DOM.
 */
export class ControlState {
  /** null = automatic (schedule); true/false forced by HA. */
  eveningOverride: boolean | null;
  /** null = automatic theme selection. */
  forcedTheme: string | null;
  /** null = day/evening brightness. */
  dim: number | null;
  paused: boolean;
  /** Display device prefers a dark colour scheme (null = unknown). */
  systemDark: boolean | null = null;
  /** Dark mode passed in by Home Assistant (null = not told). */
  haScheme: "dark" | "light" | null = null;
  /** Admin preview only: forced day/evening (null = resolve normally). */
  previewEvening: boolean | null = null;

  constructor(
    overrides: Partial<FrameOverrides> | undefined,
    private settings: () => FrameSettings,
    private now: () => Date,
  ) {
    const o = { ...DEFAULT_FRAME_OVERRIDES, ...(overrides ?? {}) };
    this.eveningOverride = typeof o.evening === "boolean" ? o.evening : null;
    this.forcedTheme = typeof o.theme === "string" && o.theme ? o.theme : null;
    this.dim = typeof o.dim === "number" && Number.isFinite(o.dim) ? clamp01(o.dim) : null;
    this.paused = o.paused === true;
  }

  /** Evening right now: preview/HA override, else the frame's evening mode (decision 0010). */
  isEvening(): boolean {
    return resolveEvening(this.settings(), this.now(), {
      override: this.previewEvening ?? this.eveningOverride,
      systemDark: this.systemDark,
      haScheme: this.haScheme,
    });
  }

  /** Brightness 0..1 to apply (1 = no dimming). */
  brightness(evening: boolean): number {
    return this.dim ?? (evening ? this.settings().evening.dim : 1);
  }

  /**
   * Apply a command. Returns what changed so the kiosk can act on it; `pause`/`resume` keep `paused` in
   * step with the server's persisted override.
   */
  apply(c: ControlCommand): { evening?: true; theme?: true; dim?: true; paused?: true } {
    switch (c.cmd) {
      case "pause":
        this.paused = true;
        return { paused: true };
      case "resume":
        this.paused = false;
        return { paused: true };
      case "evening":
        this.eveningOverride = c.value;
        return { evening: true, dim: true };
      case "theme":
        this.forcedTheme = c.value || null;
        return { theme: true };
      case "dim":
        this.dim = typeof c.value === "number" && Number.isFinite(c.value) ? clamp01(c.value) : null;
        return { dim: true };
      default:
        return {};
    }
  }
}

export interface StatusInput {
  viewport: FrameStatusReport["viewport"];
  themeId: string;
  chapter: { id: string; info: Pick<ChapterInfo, "kind" | "title"> } | null;
  visibleAssetIds: string[];
  fps: number | null;
  userAgent: string;
  evening: boolean;
}

export function statusReport(s: StatusInput): FrameStatusReport {
  return {
    viewport: s.viewport,
    themeId: s.themeId,
    chapterId: s.chapter?.id ?? null,
    ...(s.chapter ? { chapter: { kind: s.chapter.info.kind, title: s.chapter.info.title } } : {}),
    visibleAssetIds: s.visibleAssetIds,
    fps: s.fps,
    userAgent: s.userAgent,
    evening: s.evening,
  };
}

function clamp01(n: number) {
  return Math.max(0, Math.min(1, n));
}
