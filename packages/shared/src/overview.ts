import type { FramePhoto } from "./programme.js";

/**
 * Overview ("Oversikt") contracts: display-token scoped read endpoints under /api/f/{token}/.
 * Every photo is one of the frame's eligible assets; `src` is the preview proxy and `thumb` the small
 * (≈250 px) thumbnail proxy. Neither ever points at Immich or carries a key.
 */
export interface OverviewPhoto extends FramePhoto {
  /** Same-origin proxy URL for the small thumbnail (grids). */
  thumb: string;
  /**
   * When the frame first saw the photo (ISO). Null for photos from the frame's initial import, which are
   * never presented as newly shared.
   */
  sharedAt: string | null;
}

/** GET /api/f/{token}/overview/recent?limit={1..60} — newest shares first. */
export interface RecentPage {
  photos: OverviewPhoto[];
}

/** One year in the timeline index (for the year jump row). */
export interface TimelineYear {
  /** Null groups photos without a taken date. */
  year: number | null;
  count: number;
}

/**
 * GET /api/f/{token}/timeline?cursor={opaque}&year={YYYY}&limit={1..120} — photos by taken date, newest
 * first (undated photos last). `year` starts the listing at the newest photo of that year. The first page
 * (no cursor) carries the year index.
 */
export interface TimelinePage {
  photos: OverviewPhoto[];
  nextCursor: string | null;
  years?: TimelineYear[];
}

/** A like or comment by another Immich user on one of the frame's photos. */
export interface FrameNotification {
  /** Monotonic per server; `MarkSeenRequest.upTo` refers to it. */
  seq: number;
  /** Immich activity id. */
  id: string;
  type: "like" | "comment";
  comment: string | null;
  createdAt: string;
  user: { id: string; name: string };
  photo: OverviewPhoto;
  unread: boolean;
}

/** GET /api/f/{token}/notifications?limit={0..50} */
export interface NotificationList {
  items: FrameNotification[];
  /** Unread likes/comments by others since this frame last opened its list. */
  unread: number;
  /** Highest notification seq known for this frame (0 = none). */
  latestSeq: number;
}

/** POST /api/f/{token}/notifications/seen — marks everything up to and including `upTo` as seen. */
export interface MarkSeenRequest {
  upTo: number;
}

/**
 * POST /api/f/{token}/control — the kiosk's own pause button. Same persisted state as the Home Assistant
 * `pause`/`resume` commands; fanned out to every display of the frame over SSE.
 */
export interface KioskControlRequest {
  cmd: "pause" | "resume";
}
