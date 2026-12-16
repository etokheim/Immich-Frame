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
  return m;
}

export function newActivity(type: "like" | "comment", assetId: string, user: { id: string; name: string }, comment: string | null): FrameActivity {
  return act(type, assetId, user, comment, 0);
}
