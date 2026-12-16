import type { Chapter, FramePhoto } from "@frame/shared";
import type { EngineServices, SceneHandle, ScenePlan, ThemeSettings } from "@frame/theme-api";
import {
  boundsOf,
  dims,
  layoutDiptych,
  layoutHero,
  layoutIntro,
  layoutOtd,
  layoutPair,
  layoutSalon,
  frameOf,
  setFrameStyle,
  type Metrics,
  type OtdGroup,
  type Placed,
  type Rect,
} from "./geometry.js";
import type { PlanData, SceneKind } from "./plan.js";

export const HEART =
  "M12 21s-7.5-4.6-9.6-9.1C.9 8.6 2.7 4.5 6.6 4.5c2.3 0 3.8 1.3 5.4 3.2 1.6-1.9 3.1-3.2 5.4-3.2 3.9 0 5.7 4.1 4.2 7.4C19.5 16.4 12 21 12 21z";

export interface PrintRec {
  el: HTMLElement;
  it: Placed;
  photo: FramePhoto;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const nbsp = (s: string) => s.replace(/ (\S{1,4})$/u, "\u00a0$1");

export class GvScene implements SceneHandle {
  el: HTMLElement;
  prints = new Map<string, PrintRec>();
  texts: HTMLElement[] = [];
  pan: HTMLElement | null = null;
  panDist = 0;
  cue: HTMLElement | null = null;
  ambient: Animation[] = [];
  constructor(
    public plan: ScenePlan,
    public kind: SceneKind,
    public m: Metrics,
  ) {
    this.el = document.createElement("div");
    this.el.className = `gv-scene gv-k-${kind}`;
  }
  photoElements() {
    return [...this.prints.values()].map((r) => ({ photo: r.photo, el: r.el }));
  }
  stopAmbient() {
    for (const a of this.ambient) a.cancel();
    this.ambient = [];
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
  /** Engine interest per photo id (only for photos already decoded). */
  interest?: Map<string, number | null>;
}

function avatar(name: string, id: string): string {
  const palette = ["#a4502b", "#4d6878", "#7a7444", "#8a5a7a", "#5d7a5a", "#9a6a3a", "#5a6390"];
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return `<span class="gv-av" style="--c:${palette[Math.abs(h) % palette.length]}">${esc((name.trim()[0] ?? "?").toUpperCase())}</span>`;
}

function photoTitle(p: FramePhoto, e: EngineServices): string {
  const people = p.people.map((x) => x.name).filter(Boolean);
  if (people.length) return people.length === 1 ? people[0]! : `${people.slice(0, -1).slice(0, 2).join(", ")} og ${people[people.length - 1]}`;
  if (p.place?.city) return p.place.city;
  return e.t("focus.from", { album: p.albumName });
}

function yearsAgo(p: FramePhoto, now: Date): number {
  if (!p.takenAt) return 0;
  const [y, mo, d] = p.takenAt.slice(0, 10).split("-").map(Number) as [number, number, number];
  let n = now.getFullYear() - y;
  if (mo > now.getMonth() + 1 || (mo === now.getMonth() + 1 && d > now.getDate())) n--;
  return n;
}

function textBox(cls: string, r: Rect, html: string): HTMLElement {
  const el = document.createElement("div");
  el.className = `gv-txt ${cls}`;
  el.style.cssText = `left:${r.x.toFixed(1)}px;top:${r.y.toFixed(1)}px;width:${r.w.toFixed(1)}px;${r.h ? `height:${r.h.toFixed(1)}px;` : ""}`;
  el.innerHTML = html;
  return el;
}

/**
 * Pencilled date and ♥ count on the mat's bottom strip (mockup). Shown for a whole scene or not at all, and
 * only when every print's strip holds ≥ 16 px text; otherwise the scene keeps its single wall label.
 */
export function insFits(items: Placed[]): number {
  const ok = items.length > 0 && items.every((it) => {
    const d = dims(it.photo, it.S);
    return d.mb >= 21 && d.w - 2 * d.m >= 150;
  });
  // one size for the whole scene, set by its smallest mat
  return ok ? Math.max(16, Math.min(22, ...items.map((it) => dims(it.photo, it.S).m * 0.5))) : 0;
}

function insHtml(p: FramePhoto, fs: number, e: EngineServices): string {
  const date = p.takenAt ? e.formatTakenDate(p.takenAt) : "";
  return `<div class="gv-ins" style="--ins-fs:${fs.toFixed(1)}px"><span class="gv-hl"></span><span class="gv-id">${esc(date)}</span></div>`;
}

/** Updates the rose «♥ n» on a print's mat from the engine's (cached) activity summary. */
export function refreshIns(rec: PrintRec, e: EngineServices): void {
  const hl = rec.el.querySelector<HTMLElement>(".gv-hl");
  if (!hl) return;
  void e.activity(rec.photo).then((s) => {
    hl.textContent = s && s.likes ? `♥ ${s.likes}` : "";
  });
}

export function makePrint(it: Placed, env: BuildEnv, opts: { badge: boolean; kb?: boolean; ins?: number; m: Metrics }): PrintRec {
  const p = it.photo;
  const d = dims(p, it.S);
  const el = document.createElement("div");
  el.className = `gv-print f-${frameOf(p)}`;
  el.dataset.id = p.id;
  el.style.cssText = `left:${(it.cx - d.w / 2).toFixed(1)}px;top:${(it.cy - d.h / 2).toFixed(1)}px;width:${d.w.toFixed(1)}px;height:${d.h.toFixed(1)}px;--m:${d.m.toFixed(2)}px;--mb:${d.mb.toFixed(2)}px;--f:${d.f.toFixed(2)}px;transform:rotate(${it.rot}deg);z-index:${it.z ?? 1}`;
  const glow = document.createElement("div");
  glow.className = "gv-glow";
  const shadow = document.createElement("div");
  shadow.className = "gv-lift";
  const frame = document.createElement("div");
  frame.className = "gv-frame";
  const mat = document.createElement("div");
  mat.className = "gv-mat";
  const ph = document.createElement("div");
  ph.className = "gv-ph";
  const src = env.images.get(p.id);
  const thumb = src ? null : env.engine.placeholder(p);
  const img = src ? (src.cloneNode(false) as HTMLImageElement) : Object.assign(new Image(), { src: thumb ?? p.src });
  img.alt = "";
  img.draggable = false;
  if (opts.kb && env.settings.motion === "full") {
    img.classList.add("gv-kb");
    const fx = p.focus ? `${Math.round(p.focus.x * 100)}% ${Math.round(p.focus.y * 100)}%` : "50% 42%";
    img.style.transformOrigin = fx;
  }
  ph.appendChild(img);
  if (thumb) {
    // thumbhash placeholder now; the preview fades in over it as soon as it has decoded
    img.classList.add("gv-thumb");
    void env.engine.image(p).then(
      (real) => {
        real.alt = "";
        real.draggable = false;
        real.className = img.className.replace("gv-thumb", "").trim();
        real.style.transformOrigin = img.style.transformOrigin;
        real.classList.add("gv-real");
        ph.appendChild(real);
        void env.engine.animate(real, [{ opacity: 0 }, { opacity: 1 }], { duration: 700, easing: "ease-out", essential: true }).then(() => {
          real.classList.remove("gv-real");
          img.remove();
        });
      },
      () => {},
    );
  }
  if (opts.badge && p.isNew) {
    const b = document.createElement("span");
    b.className = "gv-badge";
    b.textContent = env.engine.t("badge.newToday");
    ph.appendChild(b);
  }
  mat.appendChild(ph);
  if (opts.ins) mat.insertAdjacentHTML("beforeend", insHtml(p, opts.ins, env.engine));
  frame.appendChild(mat);
  el.append(glow, shadow, frame);
  const rec = { el, it, photo: p };
  if (opts.ins) refreshIns(rec, env.engine);
  return rec;
}

const MONTHS = ["januar", "februar", "mars", "april", "mai", "juni", "juli", "august", "september", "oktober", "november", "desember"];
const cap1 = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "14. desember 2019" · "Desember 2019" · "Juni – august 2019" · "2014 – 2023" */
export function dateSpan(photos: FramePhoto[], e: EngineServices): string | null {
  const ds = photos.map((p) => p.takenAt?.slice(0, 10)).filter((x): x is string => !!x && /^\d{4}-\d\d-\d\d$/.test(x)).sort();
  if (!ds.length) return null;
  const a = ds[0]!;
  const b = ds[ds.length - 1]!;
  if (a === b) return e.formatTakenDate(a);
  const [ya, ma] = a.split("-").map(Number) as [number, number];
  const [yb, mb] = b.split("-").map(Number) as [number, number];
  if (ya === yb && ma === mb) return `${cap1(MONTHS[ma - 1]!)} ${ya}`;
  if (ya === yb) return `${cap1(MONTHS[ma - 1]!)} – ${MONTHS[mb - 1]} ${ya}`;
  return `${ya} – ${yb}`;
}

/** Second line of the wall label: who shared the photos (one or two names), else where they were taken. */
function labelSub(photos: FramePhoto[], e: EngineServices): string | null {
  const names = [...new Set(photos.map((p) => p.uploader?.name).filter((x): x is string => !!x))];
  if (names.length === 1) return e.t("photo.sharedBy", { name: names[0]! });
  if (names.length === 2) return e.t("photo.sharedBy", { name: `${names[0]} og ${names[1]}` });
  const cities = [...new Set(photos.map((p) => p.place?.city).filter((x): x is string => !!x))];
  if (cities.length === 1 || cities.length === 2) return cities.join(" og ");
  return null;
}

/**
 * One museum-style wall label per scene (salong, par): a date span in the display face and a short credit
 * line. It replaces the per-print dates on the mats, which could only be set on large prints.
 */
function wallLabel(photos: FramePhoto[], m: Metrics, e: EngineServices): { html: string; w: number; h: number } | null {
  const title = dateSpan(photos, e);
  if (!title) return null;
  const sub = labelSub(photos, e);
  const fsT = m.label * 1.5;
  const fsS = Math.max(19, m.label * 1.05);
  const w = Math.min(Math.max(title.length * fsT * 0.48, (sub?.length ?? 0) * fsS * 0.56) + 8, 440 * m.u + 40, m.box.w);
  const h = Math.ceil(m.label * 0.45 + 1 + fsT * 1.15 + (sub ? fsS * 1.35 + m.label * 0.3 : 0));
  return { html: `<div class="gv-lt">${esc(title)}</div>${sub ? `<div class="gv-ls">${esc(sub)}</div>` : ""}`, w, h };
}

/**
 * Optical centre: hang the group (plus `below` px of label under it) on the viewport's centre line rather
 * than the centre of the box under the masthead, as far as the box allows. Returns the shift applied.
 */
function recentre(items: Placed[], m: Metrics, below: number): number {
  if (!items.length) return 0;
  const b = boundsOf(items);
  const h = b.h + below;
  const y = Math.max(m.box.y, Math.min(m.H / 2 - h / 2, m.box.y + m.box.h - h));
  const dy = y - b.y;
  for (const it of items) it.cy += dy;
  return dy;
}

/** 0..1 "deserves the big slot": the engine's interest measure plus relevance (people, new). */
export function strength(p: FramePhoto, interest: number | null | undefined): number {
  const vis = interest ?? 0.45;
  return Math.max(0, Math.min(1, vis * 0.78 + (p.people.length ? 0.2 : 0) + (p.isNew ? 0.08 : 0)));
}

export async function buildScene(plan: ScenePlan, m: Metrics, env: BuildEnv): Promise<GvScene> {
  setFrameStyle(((plan.data ?? {}) as PlanData).frame ?? null);
  try {
    return buildSceneInner(plan, m, env);
  } finally {
    setFrameStyle(null);
  }
}

function buildSceneInner(plan: ScenePlan, m: Metrics, env: BuildEnv): GvScene {
  const kind = plan.kind as SceneKind;
  const sc = new GvScene(plan, kind, m);
  const e = env.engine;
  const now = e.now();
  const data = (plan.data ?? {}) as PlanData;
  const caps = env.settings.captions;
  const allNew = plan.photos.every((p) => p.isNew);
  const weight = (p: FramePhoto) => strength(p, env.interest?.get(p.id));
  const add = (it: Placed, parent: HTMLElement, o: { kb?: boolean; ins?: number } = {}) => {
    const rec = makePrint(it, env, { ...o, badge: !allNew, m });
    parent.appendChild(rec.el);
    sc.prints.set(it.photo.id, rec);
    return rec;
  };
  const addText = (el: HTMLElement, parent: HTMLElement = sc.el) => {
    parent.appendChild(el);
    sc.texts.push(el);
    return el;
  };
  const display = (px: number) => `style="font-size:${px.toFixed(1)}px"`;

  if (kind === "nye-bilete") {
    const { items, text } = layoutIntro(plan.photos, m);
    const info = env.chapter?.info;
    const who = info?.uploader ?? plan.photos[0]?.uploader ?? null;
    const album = info?.album?.name ?? plan.photos[0]?.albumName ?? "";
    const count = env.chapter?.photos.length ?? plan.photos.length;
    const fs = Math.min(96 * m.u + 8, text.w * 0.19, m.narrow ? text.h * 0.27 : 999);
    const lede = who ? e.t(count === 1 ? "new.lede.one" : "new.lede.other", { name: who.name, count }) : e.t("toast.newPhotosAnon", { count });
    const showHint = !m.narrow || text.h > 300;
    // small tall frames: the title already names the sender, so the byline goes
    const showBy = !!who && (!m.narrow || text.h > 260);
    addText(
      textBox(
        "gv-intro",
        text,
        `<div class="gv-kicker gv-accent"><span class="gv-dot"></span>${esc(e.t("new.kicker", { album }))}</div>
         <h1 class="gv-display" ${display(fs)}>${esc(e.t("chapter.new"))}${who ? `<br><em>${esc(e.t("chapter.newFrom", { name: who.name }).replace(e.t("chapter.new"), "").trim())}</em>` : ""}</h1>
         <p class="gv-lede">${esc(nbsp(lede)).replace(/(\d+ nye bilete|eitt nytt bilete)/, "<b>$1</b>")}</p>
         ${who && showBy ? `<div class="gv-by">${avatar(who.name, who.id)}<span><b>${esc(who.name)}</b><br><span class="gv-muted">${esc(e.t("chapter.today"))}</span></span></div>` : ""}
         ${showHint ? `<div class="gv-hint">${esc(e.t("focus.hint"))}</div>` : ""}`,
      ),
    );
    const ins = caps ? insFits(items) : 0;
    for (const it of items) add(it, sc.el, { ins });
  } else if (kind === "salong") {
    // the wall label lives under the hang: reserve its strip, and leave more wall around small hangs
    // mockup: dates pencilled on the mats; when the prints are too small for that, one wall label instead
    const opts = { weight, breath: plan.photos.length <= 3 ? 0.92 : 0.97 };
    const dir = m.portrait ? true : m.narrow ? ("auto" as const) : false;
    let items = layoutSalon(plan.photos, m.box, dir, { ...opts, align: "centre" });
    const ins = caps ? insFits(items) : 0;
    const lab = caps && !ins ? wallLabel(plan.photos, m, e) : null;
    const lgap = Math.round(m.label * 0.9);
    if (lab) items = layoutSalon(plan.photos, { ...m.box, h: m.box.h - lab.h - lgap }, dir, { ...opts, align: "base" });
    recentre(items, m, lab ? lab.h + lgap : 0);
    for (const it of items) add(it, sc.el, { ins });
    if (lab && items.length) {
      // centred under the whole hang, so it reads as the group's label rather than one print's caption
      const b = boundsOf(items);
      const w = Math.min(Math.max(lab.w, b.w * 0.5), m.box.w);
      const x = Math.max(m.box.x, Math.min(b.x + b.w / 2 - w / 2, m.box.x + m.box.w - w));
      const el = addText(textBox("gv-wlabel", { x, y: b.y + b.h + lgap, w, h: 0 }, lab.html));
      el.style.textAlign = "center";
    }
  } else if (kind === "par") {
    // lead = the stronger photograph
    const [a, b] = plan.photos as [FramePhoto, FramePhoto];
    const [lead, comp] = weight(b) > weight(a) + 0.04 ? [b, a] : [a, b];
    // same label system as the salon: pencilled mats, or one plate centred under the whole pair
    const side = data.lead ?? "left";
    let items = layoutPair(lead, comp, m, { side, align: "bottom" });
    const ins = caps ? insFits(items) : 0;
    const lab = caps && !ins ? wallLabel(plan.photos, m, e) : null;
    const lgap = Math.round(m.label * 0.9);
    // shared baseline: both prints stand on one line, the wall label hangs under that line
    if (lab) items = layoutPair(lead, comp, { ...m, box: { ...m.box, h: m.box.h - lab.h - lgap } }, { side, align: "bottom" });
    recentre(items, m, lab ? lab.h + lgap : 0);
    for (const it of items) add(it, sc.el, { ins });
    if (lab) {
      const b = boundsOf(items);
      const w = Math.min(Math.max(lab.w, b.w * 0.5), m.box.w);
      const x = Math.max(m.box.x, Math.min(b.x + b.w / 2 - w / 2, m.box.x + m.box.w - w));
      const el = addText(textBox("gv-wlabel", { x, y: b.y + b.h + lgap, w, h: 0 }, lab.html));
      el.style.textAlign = "center";
    }
  } else if (kind === "diptyk") {
    const { items, caps: capRects } = layoutDiptych(plan.photos.slice(0, 2), m, caps);
    for (const it of items) add(it, sc.el);
    if (caps) {
      for (const c of capRects) {
        const p = c.photo;
        // mockup: the photo's description (else its date) in italic, then «NY I DAG · 27. MARS 2015 · MARIT»
        const yrs = yearsAgo(p, now);
        const desc = p.description?.trim();
        const date = p.takenAt ? e.formatTakenDate(p.takenAt) : null;
        const main = desc || date || photoTitle(p, e);
        const bits: string[] = [];
        if (desc && date) bits.push(date);
        else if (p.takenAt) bits.push(yrs > 0 ? e.yearsAgoLabel(yrs) : e.t("time.thisYear"));
        if (p.uploader) bits.push(p.uploader.name);
        const sub = `${p.isNew ? `<span class="gv-accent">${esc(e.t("badge.newToday"))}</span>${bits.length ? " · " : ""}` : ""}${esc(bits.join(" · "))}`;
        addText(textBox("gv-dcap", { ...c, x: c.x + 2, h: 0 }, `<div class="gv-dmain">${esc(main)}</div><div class="gv-kicker gv-dsub">${sub}</div>`));
      }
    }
  } else if (kind === "hovud") {
    const p = plan.photos[0]!;
    const { item, cap } = layoutHero(p, m, caps);
    if (!m.narrow) {
      const dy = recentre([item], m, 0);
      if (cap) cap.y += dy;
    }
    add(item, sc.el, { kb: true });
    if (cap) {
      const yrs = yearsAgo(p, now);
      const when = p.takenAt && yrs > 0 ? e.yearsAgoLabel(yrs) : p.isNew ? e.t("badge.newToday") : e.t("time.thisYear");
      const desc = p.description?.trim();
      const named = !!desc || p.people.length > 0 || !!p.place?.city;
      // the photo's own title: its description, else who/where; without those the date is the title
      const title = desc || (named ? photoTitle(p, e) : p.takenAt ? e.formatTakenDate(p.takenAt) : photoTitle(p, e));
      // the hero carries no masthead placard (mockup), so its credit names the album
      const showAlbum = true;
      // display size that keeps the title to about two lines in the column (Cormorant ≈ 0.43 em per glyph)
      const lines = title.length > 16 ? 2 : 1;
      const fit = (lines * cap.w) / (0.43 * Math.max(6, title.length));
      const fs = Math.max(m.label * 1.5, Math.min(56 * m.u + 8, fit, m.narrow ? 44 : 999));
      const credit = p.uploader
        ? `<div class="gv-meta">${avatar(p.uploader.name, p.uploader.id)}<span>${esc(e.t("photo.sharedBy", { name: "" }).trim())} <b>${esc(p.uploader.name)}</b>${showAlbum ? `<br><span class="gv-album">«${esc(p.albumName)}»</span>` : ""}</span></div>`
        : showAlbum
          ? `<div class="gv-meta"><span class="gv-album">«${esc(p.albumName)}»</span></div>`
          : "";
      const el = addText(
        textBox(
          "gv-cap",
          cap,
          `${p.isNew ? `<span class="gv-newtag">${esc(e.t("badge.newToday"))}</span>` : ""}
           <div class="gv-when">${esc(when)}</div>
           <h2 class="gv-display" ${display(fs)}>${esc(nbsp(title))}</h2>
           <div class="gv-rule"></div>
           ${p.takenAt && named ? `<div class="gv-kicker gv-date-l">${esc(e.formatTakenDate(p.takenAt))}</div>` : ""}
           ${credit}
           <div class="gv-stats" hidden></div>`,
        ),
      );
      el.classList.toggle("gv-cap-below", m.narrow);
      const stats = el.querySelector<HTMLElement>(".gv-stats")!;
      void e.activity(p).then((s) => {
        if (!s) return;
        stats.hidden = false;
        stats.innerHTML = `<span class="${s.likes ? "gv-liked" : ""}"><svg viewBox="0 0 24 24"><path d="${HEART}"/></svg>${s.likes}</span><span><svg viewBox="0 0 24 24"><path d="M4 5.5h16v10H9l-5 4z"/></svg>${s.comments}</span>`;
      });
    }
  } else if (kind === "ein-dag-som-i-dag") {
    const groupsMap = new Map<number, FramePhoto[]>();
    const sorted = plan.photos.slice().sort((a, b) => (b.takenAt ?? "").localeCompare(a.takenAt ?? ""));
    for (const p of sorted) {
      const y = yearsAgo(p, now);
      if (!groupsMap.has(y)) groupsMap.set(y, []);
      groupsMap.get(y)!.push(p);
    }
    const groups: OtdGroup[] = [...groupsMap.entries()].map(([years, photos]) => ({ years, photos }));
    // year label (.gv-gy): italic serif at max(19 px, 28 px × u); ≈ 0.47 em per glyph, plus a margin
    const gyFs = Math.max(19, 28 * m.u);
    const L = layoutOtd(groups, m, env.settings.motion === "full", (y) => e.yearsAgoLabel(y).length * gyFs * 0.47 + 6);
    const pan = document.createElement("div");
    pan.className = "gv-pan";
    sc.el.appendChild(pan);
    sc.pan = pan;
    sc.panDist = L.pan;
    const dateStr = e.formatTakenDate(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`, { withYear: false });
    const years = plan.photos.map((p) => Number((p.takenAt ?? "0").slice(0, 4))).filter(Boolean).sort();
    const from = years[0] ?? now.getFullYear();
    const to = years[years.length - 1] ?? from;
    const lede =
      from === to
        ? e.t("onThisDay.ledeOneYear", { count: plan.photos.length, year: from })
        : e.t("onThisDay.lede", { count: plan.photos.length, from, to });
    const fs = Math.min(98 * m.u + 8, L.title.w * 0.2, m.narrow ? L.title.h * 0.3 : 999);
    const titleEl = addText(
      textBox(
        "gv-otd-title",
        L.title,
        `<div class="gv-kicker gv-accent">${esc(e.t("onThisDay.kicker", { date: dateStr }))}</div>
         <h1 class="gv-display" ${display(fs)}>${esc(e.t("chapter.onThisDay")).replace(/ som i dag$/, "<br><em>som i dag</em>")}</h1>
         <p class="gv-lede">${esc(nbsp(lede))}</p>`,
      ),
      L.titleInPan ? pan : sc.el,
    );
    // tall frames: the title sits on the row below it (no gap inside its box)
    if (m.narrow) titleEl.style.justifyContent = "flex-end";
    for (const l of L.labels) {
      addText(
        textBox(
          "gv-glabel",
          { x: l.x, y: l.y, w: Math.max(l.w, 140), h: 0 },
          `<div class="gv-gy">${esc(e.yearsAgoLabel(l.years))}</div><div class="gv-rule" style="width:${l.w.toFixed(0)}px"></div><div class="gv-gyear">${l.year}</div>`,
        ),
        pan,
      );
    }
    const ins = caps ? insFits(L.items) : 0;
    for (const it of L.items) add(it, pan, { ins });
    if (L.pan > 0) {
      const cue = document.createElement("div");
      cue.className = "gv-cue";
      cue.innerHTML = `<div class="gv-cue-fade"></div><div class="gv-cue-label">${esc(e.t("onThisDay.more"))}<svg viewBox="0 0 24 12" aria-hidden="true"><path d="M0 6h21M16 1l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.4"/></svg></div>`;
      // the note sits on bare wall just below the print row, never on a photo
      const first = L.items[0];
      const rowY = first ? Math.min(first.cy + dims(first.photo, first.S).h / 2 + m.label * 1.6, m.H - m.pad * 0.5 - m.label * 1.2) : m.H - m.pad * 2;
      cue.style.setProperty("--cue-y", `${rowY.toFixed(0)}px`);
      sc.el.appendChild(cue);
      sc.cue = cue;
    }
  }

  return sc;
}
