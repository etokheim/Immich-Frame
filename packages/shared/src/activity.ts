export interface FrameActivity {
  id: string;
  type: "like" | "comment";
  assetId: string | null;
  albumId: string;
  comment: string | null;
  createdAt: string;
  user: { id: string; name: string };
  /** Created by this frame's Immich user (only these may be deleted). */
  isMine: boolean;
}

/** GET /api/f/{token}/activity?assetId= */
export interface PhotoActivity {
  assetId: string;
  albumId: string;
  activityEnabled: boolean;
  items: FrameActivity[];
}

/** POST /api/f/{token}/activity */
export interface CreateActivityRequest {
  assetId: string;
  type: "like" | "comment";
  comment?: string;
}
