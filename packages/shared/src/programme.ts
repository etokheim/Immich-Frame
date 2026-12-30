export type CollectionKind =
  | "new"
  | "on_this_day"
  | "birthday"
  | "album_story"
  | "occasion"
  | "trip"
  | "vintage"
  | "mix";

export type Occasion = "christmas" | "new_year" | "constitution_day" | "birthday" | "easter" | "midsummer";

export interface PhotoPerson {
  id: string;
  name: string;
}

/** One photo as the kiosk sees it. Never contains Immich URLs or keys. */
export interface FramePhoto {
  /** Immich asset id. */
  id: string;
  /** Same-origin proxy URL for the preview image (<=1440px). */
  src: string;
  width: number;
  height: number;
  /** Photographer local time, ISO without zone ("2021-12-14T10:22:00"). */
  takenAt: string | null;
  /** Base64 thumbhash for instant placeholders. */
  thumbhash: string | null;
  /** Album used for likes/comments, chosen server-side (contains the asset, activity enabled). */
  albumId: string;
  albumName: string;
  activityEnabled: boolean;
  uploader: { id: string; name: string } | null;
  people: PhotoPerson[];
  place: { city: string | null; country: string | null } | null;
  /** First seen within the "new" window (decision 0004). */
  isNew: boolean;
  /** Immich description (exifInfo.description), trimmed; themes use it as the photo's title. */
  description?: string | null;
  /** Optional hint for themes: where the interesting part of the photo is (0..1). */
  focus: { x: number; y: number } | null;
  /**
   * Live photo (decision 0022): same-origin URL of its motion clip, the H.264 MP4 that Immich made of it. It may
   * have sound: the display plays it muted. Null or absent for ordinary photos. Sent whatever the settings say; the
   * display decides whether to play it. Answers 503 (`motion_unavailable`) while Immich has not converted the clip:
   * keep showing the still.
   */
  motion?: { src: string } | null;
}

export interface ChapterInfo {
  kind: CollectionKind;
  /** Pre-localised title, e.g. "Ein dag som i dag", "Hyttetur 2019". Themes may ignore it. */
  title: string | null;
  subtitle: string | null;
  occasion: Occasion | null;
  /** on_this_day: distinct years-ago values present, ascending. */
  yearsAgo: number[];
  /** birthday: whose birthday; new: who uploaded. */
  person: PhotoPerson | null;
  uploader: { id: string; name: string } | null;
  album: { id: string; name: string } | null;
  /** Year span of the photos (for vintage/era themes). */
  yearRange: [number, number] | null;
}

export interface Chapter {
  id: string;
  info: ChapterInfo;
  photos: FramePhoto[];
  /** Theme forced for this chapter (album override). Null = director decides. */
  themeOverride: string | null;
}

/** GET /api/f/{token}/programme?after={chapterId}&count={n} */
export interface ProgrammePage {
  chapters: Chapter[];
  /** True when the frame has no photos at all (show the empty state). */
  empty: boolean;
  /**
   * ISO time at which these chapters stop being right (New Year's night starts or ends, decision 0024). From then
   * on the display drops what it has queued and asks from the start.
   */
  until?: string;
}
