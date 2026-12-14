import type { FrameActivity } from "./activity.js";
import type { FrameSettings } from "./frame.js";

export type ControlCommand =
  | { cmd: "pause" }
  | { cmd: "resume" }
  | { cmd: "next" }
  | { cmd: "show_new" }
  | { cmd: "evening"; value: boolean | null }
  | { cmd: "theme"; value: string | null }
  | { cmd: "dim"; value: number }
  | { cmd: "reload" };

/** Events on GET /api/f/{token}/events (Server-Sent Events, event name = type). */
export type FrameEvent =
  | { type: "activity"; activity: FrameActivity; asset: { id: string; src: string } | null }
  | { type: "control"; command: ControlCommand }
  | { type: "settings"; settings: FrameSettings }
  | { type: "new_photos"; count: number; uploaderName: string | null }
  | { type: "build"; buildId: string };

/** POST /api/f/{token}/status (every 60 s) */
export interface FrameStatusReport {
  viewport: { width: number; height: number; dpr: number };
  themeId: string;
  chapterId: string | null;
  visibleAssetIds: string[];
  fps: number | null;
  userAgent: string;
  evening: boolean;
}

/** POST /api/f/{token}/shown */
export interface ShownReport {
  assetIds: string[];
  at: string;
}
