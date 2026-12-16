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

// ---------------------------------------------------------------- Overview v2 (decision 0020)

/** Small cover for an album card: thumbnail proxy plus thumbhash for the placeholder. */
export interface OverviewCover {
  id: string;
  thumb: string;
  thumbhash: string | null;
  width: number;
  height: number;
}

/** One of the frame's included albums, as shown on the «Album» tab. Counts are eligible photos only. */
export interface OverviewAlbum {
  id: string;
  name: string;
  count: number;
  cover: OverviewCover | null;
  /** Newest share into this album after the first sync (ISO), or null. */
  latestSharedAt: string | null;
}

/** GET /api/f/{token}/overview/albums — included albums with at least one eligible photo, by name. */
export interface AlbumList {
  albums: OverviewAlbum[];
}

/**
 * GET /api/f/{token}/overview/albums/{albumId}?cursor&limit={1..120} — the album's eligible photos by
 * taken date, newest first (undated last). The first page (no cursor) carries `album`.
 */
export interface AlbumPage {
  album?: OverviewAlbum;
  photos: OverviewPhoto[];
  nextCursor: string | null;
}

/** A photo on the «Likt» tab with its likes (Immich activity on the frame's albums). */
export interface LikedPhoto extends OverviewPhoto {
  likes: number;
  /** Up to 4 likers, newest first. */
  likedBy: { id: string; name: string; isMine: boolean }[];
  /** Newest like that matches the filter (ISO). */
  likedAt: string;
}

/** Someone who liked at least one of the frame's photos (filter chips). */
export interface LikedPerson {
  id: string;
  name: string;
  /** Photos this person liked. */
  count: number;
  isMine: boolean;
}

export type LikedWho = "mine" | "all" | string;
export type LikedSort = "newest" | "most";

/**
 * GET /api/f/{token}/overview/liked?who=mine|all|{userId}&sort=newest|most&cursor&limit={1..60}.
 * Only liked photos are listed. The first page (no cursor) carries the people for the filter row.
 */
export interface LikedPage {
  photos: LikedPhoto[];
  nextCursor: string | null;
  people?: LikedPerson[];
}

/** One row on the «Varsel» tab: a like/comment by someone else, or a batch of newly shared photos. */
export type HistoryItem =
  | ({ kind: "like" | "comment" } & Omit<FrameNotification, "type">)
  | {
      kind: "share";
      /** Stable id for the batch. */
      id: string;
      createdAt: string;
      user: { id: string; name: string } | null;
      count: number;
      /** Album of the first photo; null when the batch spans albums. */
      albumName: string | null;
      /** Up to 4 photos of the batch. */
      photos: OverviewPhoto[];
    };

/** GET /api/f/{token}/overview/history?cursor&limit={1..50} — newest first. */
export interface HistoryPage {
  items: HistoryItem[];
  nextCursor: string | null;
}

/** A photo hidden from this frame, as listed on the display (GET /api/f/{token}/hidden). */
export interface DisplayHiddenPhoto {
  assetId: string;
  hiddenAt: string;
  source: "admin" | "display";
  takenAt: string | null;
  albumName: string | null;
  /** Display-token thumbnail (served only for hidden photos), or null if the photo left Immich. */
  thumb: string | null;
  thumbhash: string | null;
}
