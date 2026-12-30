/**
 * Fixture chapters for the harness, built from design/sketches/assets/fixture.js (the sketch photos).
 * Everything is deterministic: fixed "today" (2026-12-14), fixed people, albums and activity.
 */
import type { Chapter, ChapterInfo, FrameActivity, FramePhoto, KioskConfig } from "@frame/shared";
import { DEFAULT_FRAME_SETTINGS } from "@frame/shared";
import fixtureSrc from "../../../design/sketches/assets/fixture.js?raw";

export const TODAY = "2026-12-14T12:00:00";

interface RawPhoto {
  src: string;
  taken: string;
  width: number;
  height: number;
  people: boolean;
}

const raw: RawPhoto[] = JSON.parse(fixtureSrc.replace(/^[^=]*=/, "").trim().replace(/;\s*$/, ""));

export const USERS = {
  marit: { id: "u-marit", name: "Marit" },
  ola: { id: "u-ola", name: "Ola" },
  kari: { id: "u-kari", name: "Kari" },
  frame: { id: "u-frame", name: "Bestemor" },
};

const FAMILY_PEOPLE = [
  [{ id: "p-ingrid", name: "Ingrid" }, { id: "p-ola", name: "Ola" }],
  [{ id: "p-ingrid", name: "Ingrid" }],
  [{ id: "p-marit", name: "Marit" }, { id: "p-ola", name: "Ola" }, { id: "p-ingrid", name: "Ingrid" }],
  [{ id: "p-ola", name: "Ola" }],
  [{ id: "p-ingrid", name: "Ingrid" }, { id: "p-mormor", name: "Mormor" }],
  [{ id: "p-vesle", name: "Vesle Mari" }],
  [{ id: "p-ola", name: "Ola" }, { id: "p-ola", name: "Ola" }],
  [],
];
const CITIES = ["Molde", "Ålesund", null, "Geiranger", "Trondheim", null, "Lofoten", "Bergen", null];
const ALBUMS = [
  { id: "a-turar", name: "Turar" },
  { id: "a-hytta", name: "Hytta" },
  { id: "a-hagen", name: "Hagen" },
  { id: "a-kvardagen", name: "Kvardagen" },
];
const FAMILIEN = { id: "a-familien", name: "Familien" };

/** Immich descriptions (the mockup's titles) for the family photos; the rest have none. */
const DESCRIPTIONS: Record<number, string> = { 0: "Bollebaking på kjøkenet", 1: "Endeleg snø!", 2: "Fjelltur over fjorden", 3: "Lesestund før leggetid", 4: "Bursdag i hagen", 7: "Pynta i bunad" };

export const photos: FramePhoto[] = raw.map((r, i) => {
  const file = r.src.split("/").pop()!;
  const album = r.people ? FAMILIEN : ALBUMS[i % ALBUMS.length]!;
  const uploader = r.people || i % 2 === 0 ? USERS.marit : USERS.ola;
  return {
    id: `asset-${String(i).padStart(2, "0")}`,
    src: `/photos/${file}`,
    width: r.width,
    height: r.height,
    takenAt: r.taken,
    thumbhash: null,
    albumId: album.id,
    albumName: album.name,
    activityEnabled: album.id !== "a-kvardagen",
    uploader,
    people: r.people ? (FAMILY_PEOPLE[i] ?? []) : [],
    place: r.people ? null : { city: CITIES[i % CITIES.length] ?? null, country: "Noreg" },
    isNew: i <= 4,
    focus: null,
    description: DESCRIPTIONS[i] ?? null,
  };
});

/**
 * Live photos (decision 0022): the five family photos have a clip of their own (`assets/live-N.webm`: the still
 * drifting, a little warmer, with a white disc crossing it, so a playing clip is easy to tell from the still).
 * `all` lends one of them to every other photo, for scenes that show none of the five.
 */
export function withClips(list: Chapter[], mode: "own" | "all" | "fail"): Chapter[] {
  const clip = (p: FramePhoto) => {
    if (mode === "fail") return "fail";
    const i = Number(p.id.slice(-2));
    return i <= 4 ? `live-${i}` : mode === "all" ? `live-${p.width >= p.height ? 2 : 1}` : null;
  };
  return list.map((c) => ({ ...c, photos: c.photos.map((p) => ({ ...p, motion: clip(p) ? { src: `/motion/${clip(p)}.webm` } : null })) }));
}

const P = (i: number) => photos[i]!;

function info(kind: ChapterInfo["kind"], extra: Partial<ChapterInfo> = {}): ChapterInfo {
  return {
    kind,
    title: null,
    subtitle: null,
    occasion: null,
    yearsAgo: [],
    person: null,
    uploader: null,
    album: null,
    yearRange: null,
    ...extra,
  };
}

const otdPhotos = photos.filter((p) => p.takenAt && p.takenAt.slice(5, 10) === "12-14" && Number(p.takenAt.slice(0, 4)) < 2026);

/** Mixed orientations for size-n chapters: alternate landscape / portrait / square from the pool. */
function mixedPool(n: number, offset: number): FramePhoto[] {
  const land = photos.filter((p, i) => i >= 8 && p.width / p.height > 1.05);
  const port = photos.filter((p, i) => i >= 8 && p.width / p.height < 0.95);
  const sq = photos.filter((p, i) => i >= 8 && Math.abs(p.width / p.height - 1) <= 0.05);
  const pools = [land, port, land, sq, port];
  const out: FramePhoto[] = [];
  for (let k = 0; out.length < n; k++) {
    const pool = pools[(k + offset) % pools.length]!;
    const pick = pool[(k * 3 + offset * 5) % pool.length]!;
    if (!out.includes(pick)) out.push(pick);
  }
  return out;
}

export const chapters: Chapter[] = [
  {
    id: "c-new",
    info: info("new", { uploader: USERS.marit, album: FAMILIEN, title: "Nye bilete frå Marit" }),
    photos: [P(0), P(1), P(2), P(3), P(4)],
    themeOverride: null,
  },
  {
    id: "c-otd",
    info: info("on_this_day", {
      title: "Ein dag som i dag",
      yearsAgo: [...new Set(otdPhotos.map((p) => 2026 - Number(p.takenAt!.slice(0, 4))))].sort((a, b) => a - b),
    }),
    photos: otdPhotos,
    themeOverride: null,
  },
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => {
    const ps = mixedPool(n, n);
    const album = ALBUMS[n % ALBUMS.length]!;
    return {
      id: `c-size-${n}`,
      info: info("album_story", { album, title: album.name }),
      photos: ps.map((p) => ({ ...p, albumId: album.id, albumName: album.name, activityEnabled: album.id !== "a-kvardagen" })),
      themeOverride: null,
    } satisfies Chapter;
  }),
  // a generic mix: no title (the server sends title null), so no title card and no masthead text
  {
    id: "c-mix",
    info: info("mix"),
    photos: [P(29), P(40), P(12), P(31), P(59), P(36), P(57), P(11)],
    themeOverride: null,
  },
  // old photos (decision 0004 `vintage`): the content-matched chapter theme (Lysbilete) takes it over when
  // «Tilpass tema til bileta» is on. The sketch photos are re-dated to 1978–1994 for it.
  {
    id: "c-vintage",
    info: info("vintage", { title: "Gamle bilete", yearRange: [1978, 1994] }),
    photos: [
      [2, "1978-07-14T14:10:00"],
      [10, "1981-08-02T11:00:00"],
      [3, "1983-03-27T19:30:00"],
      [26, "1985-10-17T12:00:00"],
      [5, "1987-08-08T16:20:00"],
      [40, "1990-08-29T10:00:00"],
      [24, "1994-11-05T13:45:00"],
    ].map(([i, takenAt]) => ({ ...P(i as number), takenAt: takenAt as string, isNew: false })),
    themeOverride: null,
  },
];

export function config(overrides: Partial<KioskConfig["settings"]> = {}): KioskConfig {
  return {
    frameId: "frame-harness",
    name: "Stova",
    locale: "nn",
    settings: { ...DEFAULT_FRAME_SETTINGS, evening: { ...DEFAULT_FRAME_SETTINGS.evening, mode: "never" }, ...overrides },
    frameUser: USERS.frame,
    buildId: "harness",
    albumThemes: {},
    now: new Date(TODAY).toISOString(),
  };
}

let seq = 0;
function act(type: "like" | "comment", assetId: string, user: { id: string; name: string }, comment: string | null, ago: number): FrameActivity {
  const at = new Date(new Date(TODAY).getTime() - ago * 60000).toISOString();
  return { id: `act-${++seq}`, type, assetId, albumId: photos.find((p) => p.id === assetId)?.albumId ?? "", comment, createdAt: at, user, isMine: user.id === USERS.frame.id };
}

/** Seed activity: a long thread on the first new photo (bounded scroll test), likes here and there. */
export function seedActivity(): Map<string, FrameActivity[]> {
  const m = new Map<string, FrameActivity[]>();
  const add = (a: FrameActivity) => {
    if (!m.has(a.assetId!)) m.set(a.assetId!, []);
    m.get(a.assetId!)!.push(a);
  };
  const a0 = P(0).id;
  add(act("comment", a0, USERS.ola, "Det luktar nesten bollar heilt hit! 😄", 130));
  add(act("comment", a0, USERS.marit, "Dei ville baka ein runde til etterpå. Ingrid insisterte på perlesukker på alle saman.", 95));
  add(act("comment", a0, USERS.ola, "Ta med nokre til søndag, då!", 70));
  add(act("comment", a0, USERS.marit, "Me får sjå kor mange som overlever kvelden 😅", 41));
  add(act("comment", a0, USERS.ola, "Kjekt å sjå dette att! ❤️", 12));
  add(act("like", a0, USERS.ola, null, 120));
  add(act("comment", P(1).id, USERS.marit, "Første tur i den nye dressen.", 300));
  add(act("comment", P(2).id, USERS.ola, "For ei utsikt! Kvar var de?", 200));
  add(act("comment", P(2).id, USERS.marit, "Oppe ved Molden, i haustferien.", 150));
  add(act("like", P(2).id, USERS.ola, null, 160));
  add(act("like", P(4).id, USERS.ola, null, 60));
  add(act("comment", P(7).id, USERS.marit, "Alle tre i bunad for første gong.", 60 * 24 * 360));
  add(act("like", P(7).id, USERS.marit, null, 60 * 24 * 300));
  add(act("like", P(7).id, USERS.ola, null, 60 * 24 * 300));
  add(act("like", P(29).id, USERS.ola, null, 600));
  add(act("comment", P(12).id, USERS.kari, "Den dagen gløymer eg aldri. Takk for at du delte!", 35));
  add(act("like", P(3).id, USERS.kari, null, 20));
  // older likes from several people (and the frame itself) for «Likt»; older than the unread three
  const DAY = 60 * 24;
  add(act("like", P(7).id, USERS.kari, null, DAY * 200));
  add(act("like", P(7).id, USERS.frame, null, DAY * 199));
  add(act("like", P(12).id, USERS.marit, null, DAY * 3));
  add(act("like", P(12).id, USERS.ola, null, DAY * 2));
  add(act("like", P(12).id, USERS.frame, null, DAY * 2 - 30));
  add(act("like", P(29).id, USERS.kari, null, DAY * 5));
  add(act("like", P(29).id, USERS.marit, null, DAY * 4));
  add(act("like", P(40).id, USERS.frame, null, DAY * 9));
  add(act("like", P(40).id, USERS.kari, null, DAY * 8));
  add(act("like", P(2).id, USERS.kari, null, DAY * 6));
  add(act("like", P(36).id, USERS.marit, null, DAY * 12));
  add(act("like", P(21).id, USERS.ola, null, DAY * 14));
  add(act("comment", P(36).id, USERS.kari, "Så fin hage!", DAY * 11));
  return m;
}

export function newActivity(type: "like" | "comment", assetId: string, user: { id: string; name: string }, comment: string | null): FrameActivity {
  return act(type, assetId, user, comment, 0);
}

/**
 * Occasion chapters (decision 0004) for the occasion themes. Booting a theme puts its own chapter first;
 * other themes see them only through an explicit `order` (the content-matching check).
 */
const JUL = { id: "a-jul", name: "Jul på hytta" };
const julDates = ["2021-12-24T16:40:00", "2025-12-21T11:05:00", "2015-12-24T19:30:00", "2015-12-23T10:12:00", "2019-12-21T20:15:00", "2022-12-27T13:20:00", "2020-12-25T09:30:00", "2018-12-26T14:00:00", "2023-12-22T12:00:00"];
const BURSDAG_DATES = ["2023-12-12T15:31:01", "2024-12-14T12:10:00", "2020-12-13T18:29:03", "2019-12-15T10:41:22", "2022-12-14T14:00:00", "2021-12-13T16:30:00", "2018-12-14T11:00:00"];
export const occasionChapters: Array<Chapter & { forTheme: string }> = [
  {
    id: "c-jul",
    forTheme: "jul",
    info: info("occasion", { occasion: "christmas", title: "God jul" }),
    photos: [0, 1, 3, 5, 21, 31, 33, 26, 59].map((i, k) => ({ ...P(i), takenAt: julDates[k]!, albumId: JUL.id, albumName: JUL.name, description: i === 0 ? "Pepparkakebaking" : i === 3 ? "Julaftan på hytta" : P(i).description })),
    themeOverride: null,
  },
  {
    id: "c-nyttar",
    forTheme: "nyttar",
    info: info("occasion", { occasion: "new_year", title: "Godt nyttår" }),
    photos: [2, 36, 0, 5, 21, 33, 40, 6].map((i, k) => ({ ...P(i), takenAt: `${2025 - k}-12-31T2${k % 4}:15:00` })),
    themeOverride: null,
  },
  {
    id: "c-bursdag",
    forTheme: "bursdag",
    info: info("birthday", { occasion: "birthday", title: "Ingrid fyller 7", person: { id: "b-ingrid", name: "Ingrid" } }),
    photos: [4, 2, 6, 5, 36, 40, 21].map((i, k) => ({ ...P(i), takenAt: BURSDAG_DATES[k]! })),
    themeOverride: null,
  },
];
