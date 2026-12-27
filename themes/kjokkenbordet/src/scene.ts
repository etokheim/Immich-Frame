import type { Chapter, FramePhoto } from "@frame/shared";
import type { EngineServices, SceneHandle, ScenePlan, ThemeSettings } from "@frame/theme-api";
import {
  aspectOf,
  fitHand,
  layoutAlbum,
  layoutEnvelope,
  layoutFan,
  layoutHero,
  layoutPage,
  layoutPair,
  layoutSingle,
  layoutStack,
  type AlbumLayout,
  type Metrics,
  type PageSpec,
  type Slot,
} from "./layout.js";
import type { PlanData, SceneKind } from "./plan.js";

export const HEART =
  "M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const px = (n: number) => `${n.toFixed(1)}px`;
const MON_SHORT = ["jan.", "feb.", "mars", "april", "mai", "juni", "juli", "aug.", "sep.", "okt.", "nov.", "des."];

/** Handwriting never goes below this (Caveat has a small x-height; dates are read from across the room). */
export const HAND_MIN = 20;

export interface PrintRec {
  el: HTMLElement;
  slot: Slot;
  photo: FramePhoto;
}

export interface AlbumState {
  layout: AlbumLayout;
  pages: PageSpec[];
  leaves: HTMLElement[];
  /** Turns done so far. */
  at: number;
  /** Number of turns this scene makes. */
  turns: number;
}

export interface StackState {
  rec: PrintRec;
  back: FramePhoto;
  turned: boolean;
}

export interface EnvelopeState {
  back: HTMLElement;
  front: HTMLElement;
  flap: HTMLElement;
  cx: number;
  cy: number;
  w: number;
  h: number;
  rot: number;
}

export class KbScene implements SceneHandle {
  el: HTMLElement;
  prints = new Map<string, PrintRec>();
  /** Non-photo table items (blank pile prints, envelope parts, the album). */
  props: HTMLElement[] = [];
  album: AlbumState | null = null;
  stack: StackState | null = null;
  envelope: EnvelopeState | null = null;
  ambient: Animation[] = [];
  /** The ambient animations that turn a page or a print, in order. */
  moves: Animation[] = [];
  constructor(
    public plan: ScenePlan,
    public kind: SceneKind,
    public m: Metrics,
  ) {
    this.el = document.createElement("div");
    this.el.className = `kb-scene kb-k-${kind}`;
  }
  photoElements() {
    return [...this.prints.values()].filter((r) => !r.el.classList.contains("kb-off")).map((r) => ({ photo: r.photo, el: r.el }));
  }
  /** The next page turn or the pile's turn-over: a live photo's clip must have ended by then. */
  nextMove() {
    const a = this.moves.find((x) => x.playState !== "idle" && x.playState !== "finished");
    const t = a?.effect?.getTiming();
    if (!a || !t) return null;
    return { inMs: Number(t.delay ?? 0) - Number(a.currentTime ?? 0), lastsMs: Number(t.duration) };
  }
  /** Every top-level item on the table (prints and props), for exits. */
  items(): HTMLElement[] {
    return [...this.el.children].filter((c): c is HTMLElement => c instanceof HTMLElement && c.classList.contains("kb-item"));
  }
  stopAmbient() {
    for (const a of this.ambient) a.cancel();
    this.ambient = [];
    this.moves = [];
  }
  destroy() {
    this.stopAmbient();
    this.el.remove();
  }
}

export interface BuildEnv {
  engine: EngineServices;
  settings: ThemeSettings;
  chapter: Chapter | null;
  images: Map<string, HTMLImageElement>;
  interest: Map<string, number | null>;
  /** album: turns already done (resize rebuild); stack: already turned. */
  restore?: { at?: number; turned?: boolean };
}

/** 0..1 "deserves the big slot": the engine's interest plus relevance (people, new) and a landscape bias. */
export function strength(p: FramePhoto, interest: number | null | undefined): number {
  const vis = interest ?? 0.45;
  return Math.max(0, Math.min(1.2, vis * 0.78 + (p.people.length ? 0.2 : 0) + (p.isNew ? 0.06 : 0) + (aspectOf(p) > 1.15 ? 0.12 : 0)));
}

function photoImg(p: FramePhoto, env: BuildEnv): HTMLImageElement {
  const src = env.images.get(p.id);
  const thumb = src ? null : env.engine.placeholder(p);
  const img = src ? (src.cloneNode(false) as HTMLImageElement) : Object.assign(new Image(), { src: thumb ?? p.src });
  img.alt = "";
  img.draggable = false;
  img.removeAttribute("class");
  img.removeAttribute("style");
  img.style.objectPosition = p.focus ? `${Math.round(p.focus.x * 100)}% ${Math.round(p.focus.y * 100)}%` : p.people.length ? "50% 38%" : "50% 50%";
  if (thumb) {
    // thumbhash first, the preview fades in over it once decoded
    void env.engine.image(p).then(
      (real) => {
        const r = real.cloneNode(false) as HTMLImageElement;
        r.alt = "";
        r.draggable = false;
        r.removeAttribute("class");
        r.style.cssText = img.style.cssText;
        r.classList.add("kb-real");
        img.after(r);
        void env.engine.animate(r, [{ opacity: 0 }, { opacity: 1 }], { duration: 600, essential: true }).then(() => {
          r.classList.remove("kb-real");
          img.remove();
        });
      },
      () => {},
    );
  }
  return img;
}

function stampText(p: FramePhoto): string {
  if (!p.takenAt) return "";
  const [y, m, d] = p.takenAt.slice(0, 10).split("-");
  return `'${(y ?? "").slice(2)} ${m} ${d}`;
}

/** Short handwritten title for a print: the Immich description when it is short enough. */
function shortTitle(p: FramePhoto): string | null {
  const d = p.description?.trim();
  return d && d.length <= 26 ? d : null;
}

/** The front of a print: photo window, handwritten date / camera stamp, sticker, tape. */
function frontHtml(slot: Slot, p: FramePhoto, env: BuildEnv, o: { sticker: boolean; deco: boolean }): { html: string } {
  const g = slot.g;
  const e = env.engine;
  let cap = "";
  if (env.settings.captions && p.takenAt) {
    const date = e.formatTakenDate(p.takenAt);
    if (g.style === "polaroid") {
      const title = shortTitle(p);
      const tf = title ? fitHand(title.length, g.pw, g.b * 0.4) : 0;
      const df2 = fitHand(date.length, g.pw, g.b * 0.3);
      if (title && tf >= 22 && df2 >= HAND_MIN) {
        cap = `<div class="kb-cap kb-t" style="top:${px(g.s + g.ph)};height:${px(g.b)}"><b style="font-size:${px(tf)}">${esc(title)}</b><span style="font-size:${px(df2)}">${esc(date)}</span></div>`;
      } else {
        const df = fitHand(date.length, g.pw, g.b * 0.46);
        if (df >= HAND_MIN) cap = `<div class="kb-cap kb-t" style="top:${px(g.s + g.ph)};height:${px(g.b)}"><span style="font-size:${px(df)}">${esc(date)}</span></div>`;
      }
    } else if (g.style === "print") {
      const fs = fitHand(date.length, g.pw * 0.8, g.b * 0.64);
      const side = slot.capSide === "left" ? "kb-cap-l" : "kb-cap-r";
      if (fs >= HAND_MIN) cap = `<div class="kb-cap kb-cap-print ${side} kb-t" style="top:${px(g.s + g.ph)};height:${px(g.b)};font-size:${px(fs)}">${esc(date)}</div>`;
    } else if (g.w >= 190) {
      const fs = Math.max(16, g.w * 0.04);
      cap = `<div class="kb-stamp kb-t ${slot.capSide === "left" ? "kb-stamp-l" : ""}" style="font-size:${px(fs)}">${esc(stampText(p))}</div>`;
    }
  }
  let st = "";
  if (o.sticker && p.isNew && g.w >= 200) {
    const sz = Math.max(70, Math.min(92, g.w * 0.2));
    st = `<div class="kb-sticker kb-t" style="width:${px(sz)};height:${px(sz)};font-size:${px(Math.max(16, sz * 0.235))}">${esc(e.t("badge.newToday")).replace(" ", "<br>")}</div>`;
  }
  return { html: `<div class="kb-ph" style="left:${px(g.s)};top:${px(g.s)};width:${px(g.pw)};height:${px(g.ph)}"></div>${cap}${st}${o.deco ? decoHtml(slot) : ""}` };
}

const CLIP_SVG = `<svg viewBox="0 0 16 40" aria-hidden="true"><path d="M5 30V9a3.4 3.4 0 0 1 6.8 0v24a5.4 5.4 0 0 1-10.8 0V6.5a6.6 6.6 0 0 1 13.2 0V28" fill="none" stroke="rgba(30,20,10,.35)" stroke-width="2.6" stroke-linecap="round" transform="translate(.6 1)"/><path d="M5 30V9a3.4 3.4 0 0 1 6.8 0v24a5.4 5.4 0 0 1-10.8 0V6.5a6.6 6.6 0 0 1 13.2 0V28" fill="none" stroke="#c9ced3" stroke-width="1.9" stroke-linecap="round"/></svg>`;

/** Stable per photo, so a print keeps its tape colour when it is laid out again. */
function hashOf(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return Math.abs(h);
}

function decoHtml(slot: Slot): string {
  const g = slot.g;
  const h = hashOf(slot.photo.id);
  const tw = Math.max(46, Math.min(140, g.w * 0.3));
  const th = tw * 0.3;
  const cls = `kb-tape kb-tape${h % 3}`;
  if (slot.deco === "tape") return `<div class="${cls}" style="left:50%;top:${px(-th * 0.55)};width:${px(tw)};height:${px(th)};margin-left:${px(-tw / 2)};transform:rotate(${((h % 9) - 4).toFixed(1)}deg)"></div>`;
  if (slot.deco === "corners") {
    const w2 = tw * 0.78;
    const h2 = th * 0.9;
    return (
      `<div class="${cls}" style="left:${px(-w2 * 0.3)};top:${px(-h2 * 0.1)};width:${px(w2)};height:${px(h2)};transform:rotate(-38deg)"></div>` +
      `<div class="${cls}" style="right:${px(-w2 * 0.3)};top:${px(-h2 * 0.1)};width:${px(w2)};height:${px(h2)};transform:rotate(38deg)"></div>`
    );
  }
  if (slot.deco === "clip") {
    const ch = Math.max(34, Math.min(70, g.w * 0.22));
    return `<div class="kb-clip" style="left:${px(g.w * 0.14)};top:${px(-ch * 0.3)};width:${px(ch * 0.4)};height:${px(ch)}">${CLIP_SVG}</div>`;
  }
  return "";
}

/** Paper back of a print with a pencilled note (the pair's turn-over). */
function noteBackHtml(slot: Slot, p: FramePhoto, env: BuildEnv): string {
  const g = slot.g;
  const what = shortTitle(p) ?? p.place?.city ?? p.albumName;
  const when = p.takenAt ? `${MON_SHORT[Number(p.takenAt.slice(5, 7)) - 1] ?? ""} ${p.takenAt.slice(0, 4)}` : "";
  const fs = Math.max(HAND_MIN + 2, Math.min(g.w * 0.085, fitHand(what.length, g.w * 0.76, 60)));
  void env;
  return `<div class="kb-pencil kb-t" style="font-size:${px(fs)}"><span>${esc(what)}</span><span>${esc(when)}</span></div>`;
}

export interface PrintOpts {
  sticker: boolean;
  /** Back face: a pencilled note, or another photo (the pile's turn-over). */
  back?: "note" | FramePhoto;
  faceDown?: boolean;
  /** Mark the scene's prints as stacked on purpose. */
  parent?: HTMLElement;
}

export function makePrint(slot: Slot, env: BuildEnv, o: PrintOpts): PrintRec {
  const p = slot.photo;
  const g = slot.g;
  const el = document.createElement("div");
  el.className = `kb-item kb-print kb-s-${g.style}`;
  el.dataset.id = p.id;
  el.dataset.rot = String(slot.rot);
  el.style.cssText = `left:${px(slot.cx - g.w / 2)};top:${px(slot.cy - g.h / 2)};width:${px(g.w)};height:${px(g.h)};transform:rotate(${slot.rot.toFixed(2)}deg);z-index:${slot.z}`;
  const front = frontHtml(slot, p, env, { sticker: o.sticker, deco: true });
  let back = "";
  if (o.back === "note") back = `<div class="kb-face kb-back kb-note">${noteBackHtml(slot, p, env)}</div>`;
  else if (o.back) back = `<div class="kb-face kb-back">${frontHtml({ ...slot, photo: o.back }, o.back, env, { sticker: false, deco: false }).html}</div>`;
  el.innerHTML = `<div class="kb-sh"></div><div class="kb-lift"></div><div class="kb-flip${o.back ? " kb-3d" : ""}"><div class="kb-face kb-front">${front.html}</div>${back}</div>`;
  el.querySelector(".kb-front .kb-ph")!.appendChild(photoImg(p, env));
  if (o.back && o.back !== "note") el.querySelector(".kb-back .kb-ph")!.appendChild(photoImg(o.back, env));
  if (o.back) (el.querySelector(".kb-flip") as HTMLElement).style.transform = o.faceDown ? "perspective(1600px) rotateY(180deg)" : "perspective(1600px) rotateY(0deg)";
  return { el, slot, photo: p };
}

/** A small ♥ badge on a print that someone has liked (from the engine's cached activity summary). */
export function refreshLikes(rec: PrintRec, e: EngineServices, pop = false): void {
  void e.activity(rec.photo).then((s) => {
    const face = rec.el.querySelector<HTMLElement>(".kb-front");
    if (!face || !s || !s.likes) return;
    if (face.querySelector(".kb-likebadge")) return;
    const b = document.createElement("div");
    b.className = "kb-likebadge";
    b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${HEART}"/></svg>`;
    face.appendChild(b);
    if (pop) void e.animate(b, [{ transform: "scale(0)" }, { transform: "scale(1.25)", offset: 0.6 }, { transform: "scale(1)" }], { duration: 520, delay: 300, easing: "cubic-bezier(.3,1.4,.5,1)", fill: "backwards", essential: true });
  });
}

function blankPrint(w: number, h: number, cx: number, cy: number, rot: number, z: number): HTMLElement {
  const el = document.createElement("div");
  el.className = "kb-item kb-blank";
  el.dataset.rot = String(rot);
  el.style.cssText = `left:${px(cx - w / 2)};top:${px(cy - h / 2)};width:${px(w)};height:${px(h)};transform:rotate(${rot.toFixed(2)}deg);z-index:${z}`;
  el.innerHTML = `<div class="kb-sh"></div><div class="kb-lift"></div><div class="kb-face"></div>`;
  return el;
}

// ------------------------------------------------------------------ album

function pageHtml(spec: PageSpec | null, pw: number, ph: number, e: EngineServices, end?: string): string {
  if (!spec) {
    // the album's last page: a short handwritten closing line instead of a bare page
    const fs = Math.max(24, pw * 0.085);
    return `<div class="kb-endpaper">${end ? `<div class="kb-endnote kb-t" style="font-size:${px(fs)}">${esc(end)} <span class="kb-heart">♥</span></div>` : ""}</div>`;
  }
  const L = layoutPage(spec, pw, ph);
  let h = "";
  if (spec.title && L.title) {
    const now = e.now();
    const today = e.formatTakenDate(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`, { withYear: false });
    h += `<div class="kb-ptitle kb-t" style="top:${px(L.title.y)};font-size:${px(L.title.fs)}">${esc(e.t("chapter.onThisDay"))}</div>`;
    h += `<div class="kb-psub kb-t" style="top:${px(L.title.subY)};font-size:${px(L.title.subFs)}">${esc(today)} <span class="kb-heart">♥</span></div>`;
  }
  const label = `${esc(e.yearsAgoLabel(spec.years))} <em>· ${spec.year}</em>`;
  h += `<div class="kb-plabel kb-t" style="top:${px(L.label.y)};font-size:${px(L.label.fs)}">${label}</div>`;
  for (const ph of L.photos) {
    const cs = Math.max(12, Math.min(34, Math.min(ph.w, ph.h) * 0.15));
    h += `<div class="kb-print kb-aph" data-id="${esc(ph.photo.id)}" style="left:${px(ph.x)};top:${px(ph.y)};width:${px(ph.w)};height:${px(ph.h)};transform:rotate(${ph.rot}deg);--cs:${px(cs)}"><div class="kb-aph-in"></div><i class="kb-c kb-tl"></i><i class="kb-c kb-tr"></i><i class="kb-c kb-bl"></i><i class="kb-c kb-br"></i></div>`;
  }
  return h;
}

/** Which page indexes are face up after `at` turns. */
export function albumVisible(spread: boolean, pages: number, at: number): number[] {
  if (spread) return [2 * at, 2 * at + 1].filter((i) => i < pages || i === 2 * at + 1);
  return [at];
}

export function applyAlbumVisibility(sc: KbScene): void {
  const a = sc.album;
  if (!a) return;
  const vis = new Set(albumVisible(a.layout.spread, a.pages.length, a.at));
  for (const el of sc.el.querySelectorAll<HTMLElement>(".kb-pg")) {
    const on = vis.has(Number(el.dataset.page));
    for (const ph of el.querySelectorAll<HTMLElement>(".kb-aph")) ph.classList.toggle("kb-off", !on);
  }
}

function buildAlbum(sc: KbScene, pages: PageSpec[], env: BuildEnv): void {
  const e = env.engine;
  const L = layoutAlbum(sc.m);
  const { pw, ph, spread } = L;
  const n = pages.length;
  const turns = spread ? Math.ceil(n / 2) - 1 : n - 1;
  const at = Math.max(0, Math.min(turns, env.restore?.at ?? 0));
  const page = (i: number) => (i < n ? pages[i]! : null);
  const el = document.createElement("div");
  el.className = "kb-item kb-album";
  el.dataset.rot = "-0.8";
  el.style.cssText = `left:${px(L.cx - L.w / 2)};top:${px(L.cy - L.h / 2)};width:${px(L.w)};height:${px(L.h)};transform:rotate(-0.8deg);z-index:2`;
  let html = `<div class="kb-sh kb-board-sh"></div><div class="kb-lift kb-board-sh"></div><div class="kb-board"></div><div class="kb-pages">`;
  const leaves: string[] = [];
  if (spread) {
    // left: page 0 (static); right: one leaf per turn (front = right page of spread k, back = left page of
    // spread k+1); under the leaves the right page of the last spread
    html += `<div class="kb-page kb-pg" data-page="0" style="width:${px(pw)}">${pageHtml(page(0), pw, ph, e)}</div>`;
    const lastRight = 2 * turns + 1;
    const total = env.chapter?.photos.length ?? pages.reduce((a, s) => a + s.photos.length, 0);
    const end = total === 1 ? "Eitt minne frå denne dagen" : `${total} minne frå denne dagen`;
    html += `<div class="kb-page kb-pg" data-page="${lastRight}" style="left:${px(pw)};width:${px(pw)}">${pageHtml(page(lastRight), pw, ph, e, end)}<div class="kb-shade kb-under"></div></div>`;
    for (let k = 0; k < turns; k++) {
      leaves.push(
        `<div class="kb-leaf" data-leaf="${k}" style="left:${px(pw)};width:${px(pw)};z-index:${20 - k}"><div class="kb-face2 kb-lf kb-pg" data-page="${2 * k + 1}">${pageHtml(page(2 * k + 1), pw, ph, e)}<div class="kb-shade"></div></div><div class="kb-face2 kb-lb kb-pg" data-page="${2 * k + 2}">${pageHtml(page(2 * k + 2), pw, ph, e)}<div class="kb-shade"></div></div></div>`,
      );
    }
    html += leaves.join("");
    html += `<div class="kb-spine" style="left:${px(pw - 26)};width:52px"></div>`;
  } else {
    html += `<div class="kb-page kb-pg" data-page="${n - 1}" style="width:${px(pw)}">${pageHtml(page(n - 1), pw, ph, e)}<div class="kb-shade kb-under"></div></div>`;
    for (let k = 0; k < turns; k++) {
      leaves.push(
        `<div class="kb-leaf" data-leaf="${k}" style="left:0;width:${px(pw)};z-index:${20 - k}"><div class="kb-face2 kb-lf kb-pg" data-page="${k}">${pageHtml(page(k), pw, ph, e)}<div class="kb-shade"></div></div><div class="kb-face2 kb-lb"><div class="kb-endpaper"></div></div></div>`,
      );
    }
    html += leaves.join("");
    html += `<div class="kb-spine kb-spine-l" style="left:0;width:22px"></div>`;
  }
  html += `</div>`;
  el.innerHTML = html;
  // photos into the album's photo windows
  for (const aph of el.querySelectorAll<HTMLElement>(".kb-aph")) {
    const p = pages.flatMap((s) => s.photos).find((x) => x.id === aph.dataset.id);
    if (!p) continue;
    aph.querySelector(".kb-aph-in")!.appendChild(photoImg(p, env));
    // the album's photo windows are the photo elements (tap → focus)
    if (!sc.prints.has(p.id)) sc.prints.set(p.id, { el: aph, slot: { photo: p, style: "print", cx: 0, cy: 0, rot: 0, z: 0, g: { style: "print", w: 0, h: 0, s: 0, pw: 0, ph: 0, b: 0, a: 1 }, deco: null, capSide: "centre" }, photo: p });
  }
  const leafEls = [...el.querySelectorAll<HTMLElement>(".kb-leaf")];
  // restore turned leaves (resize)
  leafEls.forEach((lf, k) => {
    if (k < at) {
      lf.style.transform = "rotateY(-180deg)";
      lf.style.zIndex = String(40 + k);
      if (!spread) lf.style.visibility = "hidden";
    }
  });
  sc.el.appendChild(el);
  sc.props.push(el);
  sc.album = { layout: L, pages, leaves: leafEls, at, turns };
  applyAlbumVisibility(sc);
}

// ------------------------------------------------------------------ envelope

function buildEnvelope(sc: KbScene, env: BuildEnv, photos: FramePhoto[]): void {
  const e = env.engine;
  const L = layoutEnvelope(photos, sc.m);
  const { cx, cy, w, h, rot } = L.env;
  const pos = `left:${px(cx - w / 2)};top:${px(cy - h / 2)};width:${px(w)};height:${px(h)};transform:rotate(${rot}deg)`;
  const back = document.createElement("div");
  back.className = "kb-item kb-env-back";
  back.dataset.rot = String(rot);
  back.style.cssText = `${pos};z-index:2`;
  const seal = h * 0.14;
  back.innerHTML = `<div class="kb-sh kb-env-sh"></div><div class="kb-lift kb-env-sh"></div><div class="kb-env-liner"></div><div class="kb-flap"><div class="kb-flap-o"><div class="kb-seal" style="width:${px(seal)};height:${px(seal)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${HEART}"/></svg></div></div><div class="kb-flap-i"></div></div>`;
  const front = document.createElement("div");
  front.className = "kb-item kb-env-front";
  front.dataset.rot = String(rot);
  front.style.cssText = `${pos};z-index:3`;
  const info = env.chapter?.info;
  const who = info?.uploader ?? photos[0]?.uploader ?? null;
  const count = env.chapter?.photos.length ?? photos.length;
  const fs = Math.max(26, h * 0.15);
  const small = Math.max(HAND_MIN, fs * 0.56);
  const fromLine = who ? e.t("chapter.newFrom", { name: who.name }).replace(e.t("chapter.new"), "").trim() : "";
  const countLine = count === 1 ? "eitt nytt bilete i dag" : `${count} nye bilete i dag`;
  front.innerHTML = `<svg class="kb-env-svg" viewBox="0 0 100 69" preserveAspectRatio="none" aria-hidden="true">
      <path d="M0 0L50 39L100 0V69H0Z" fill="#d9bd92"/>
      <path d="M0 69L45 34M100 69L55 34" stroke="rgba(110,75,35,.22)" stroke-width=".5" fill="none"/>
      <path d="M0 0L50 39L100 0" stroke="rgba(255,240,215,.5)" stroke-width=".5" fill="none"/>
      <path d="M0 69L45 34L50 39L55 34L100 69Z" fill="rgba(255,240,215,.10)"/>
    </svg>
    <div class="kb-stampbox"><i></i></div>
    <div class="kb-env-text kb-t" style="font-size:${px(fs)}"><span>${esc(e.t("chapter.new"))}</span>${fromLine ? `<span>${esc(fromLine)} <span class="kb-heart">♥</span></span>` : ""}<small class="kb-t" style="font-size:${px(small)}">${esc(countLine)}</small></div>`;
  sc.el.append(back, front);
  sc.props.push(back, front);
  sc.envelope = { back, front, flap: back.querySelector<HTMLElement>(".kb-flap")!, cx, cy, w, h, rot };
  for (const s of L.slots) {
    const rec = makePrint(s, env, { sticker: false });
    sc.el.appendChild(rec.el);
    sc.prints.set(s.photo.id, rec);
  }
}

// ------------------------------------------------------------------ build

export function buildScene(plan: ScenePlan, m: Metrics, env: BuildEnv): KbScene {
  const kind = plan.kind as SceneKind;
  const sc = new KbScene(plan, kind, m);
  const data = (plan.data ?? {}) as PlanData;
  const allNew = plan.photos.length > 1 && plan.photos.every((p) => p.isNew);
  const add = (s: Slot, o: Partial<PrintOpts> = {}) => {
    const rec = makePrint(s, env, { sticker: !allNew, ...o });
    sc.el.appendChild(rec.el);
    sc.prints.set(s.photo.id, rec);
    return rec;
  };
  const weight = (p: FramePhoto) => strength(p, env.interest.get(p.id));
  if (kind === "konvolutt") {
    buildEnvelope(sc, env, plan.photos);
    sc.el.dataset.overlap = "";
  } else if (kind === "album") {
    buildAlbum(sc, data.pages ?? [], env);
  } else if (kind === "stort") {
    const sorted = plan.photos.slice().sort((a, b) => weight(b) - weight(a));
    const big = sorted[0]!;
    const smalls = plan.photos.filter((p) => p !== big);
    const { slots, overlap } = layoutHero(big, smalls, m);
    if (overlap) sc.el.dataset.overlap = "";
    for (const s of slots) add(s);
  } else if (kind === "par") {
    const [a, b] = plan.photos as [FramePhoto, FramePhoto];
    if (!b) {
      for (const s of layoutSingle(a, m)) add(s);
    } else {
      // portrait pairs arrive face down and are turned over (pencilled notes on their backs)
      const turn = aspectOf(a) < 1 && aspectOf(b) < 1;
      for (const s of layoutPair(a, b, m)) add(s, turn ? { back: "note", faceDown: false } : {});
    }
  } else if (kind === "vifte") {
    for (const s of layoutFan(plan.photos, m)) add(s);
    sc.el.dataset.overlap = "";
  } else if (kind === "bunke") {
    const [a, b, ...smalls] = plan.photos as [FramePhoto, FramePhoto, ...FramePhoto[]];
    const L = layoutStack(a, aspectOf(a), smalls, m);
    const t = L.top;
    for (const u of L.under) sc.props.push(sc.el.appendChild(blankPrint(t.g.w, t.g.h, t.cx + u.dx, t.cy + u.dy, t.rot + u.rot, 3)));
    const turned = !!env.restore?.turned || !b;
    const front = turned && b ? { ...t, photo: b } : t;
    const rec = add(front, turned || !b ? {} : { back: b });
    if (b) sc.stack = { rec, back: b, turned };
    for (const s of L.smalls) add(s);
    sc.el.dataset.overlap = "";
  } else {
    for (const s of layoutSingle(plan.photos[0]!, m)) add(s);
  }
  return sc;
}

/** Turn the pile's top print for good: its front now shows the photo that was on its back. */
export function settleStack(sc: KbScene, env: BuildEnv): void {
  const st = sc.stack;
  if (!st || st.turned) return;
  st.turned = true;
  const old = st.rec;
  const slot = { ...old.slot, photo: st.back };
  const fresh = makePrint(slot, env, { sticker: false });
  fresh.el.style.zIndex = old.el.style.zIndex;
  old.el.replaceWith(fresh.el);
  sc.prints.delete(old.photo.id);
  sc.prints.set(st.back.id, fresh);
  st.rec = fresh;
}
