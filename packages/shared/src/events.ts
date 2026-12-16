import type { FrameActivity } from "./activity.js";
import type { FrameSettings } from "./frame.js";
import type { ChapterInfo } from "./programme.js";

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
  | { type: "build"; buildId: string }
  /** Unread like/comment count changed (new activity by others, or a display marked them seen). */
  | { type: "notifications"; unread: number; latestSeq: number }
  /** Photos hidden from this frame (admin or display); drop them from queued chapters and the screen. */
  | { type: "photos_hidden"; assetIds: string[] };

/** POST /api/f/{token}/status (every 60 s) */
export interface FrameStatusReport {
  viewport: { width: number; height: number; dpr: number };
  themeId: string;
  chapterId: string | null;
  /** Optional for kiosks that only report chapterId. */
  chapter?: Pick<ChapterInfo, "kind" | "title">;
  visibleAssetIds: string[];
  fps: number | null;
  userAgent: string;
  evening: boolean;
}

/** GET /api/control/{frameId}/state (bearer control token). */
export interface ControlState {
  online: boolean;
  last_seen: string | null;
  theme: string | null;
  evening: boolean;
  paused: boolean;
  dim: number;
  chapter_kind: ChapterInfo["kind"] | null;
  chapter_title: string | null;
  visible_photos: number;
  fps: number | null;
  viewport: FrameStatusReport["viewport"] | null;
  photos_total: number;
  last_sync: string | null;
  last_sync_error: string | null;
  new_photos_24h: number;
}

/** POST /api/f/{token}/shown */
export interface ShownReport {
  assetIds: string[];
  at: string;
}
