import type { Chapter, FramePhoto } from "@frame/shared";
import type { EngineServices, SceneHandle, ScenePlan, ThemeSettings } from "@frame/theme-api";
import {
  dims,
  layoutDiptych,
  layoutHero,
  layoutIntro,
  layoutOtd,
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
  likes: HTMLElement | null;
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

export function makePrint(it: Placed, env: BuildEnv, opts: { label: boolean; badge: boolean; kb?: boolean; m: Metrics }): PrintRec {
  const p = it.photo;
  const d = dims(p, it.S);
  const el = document.createElement("div");
  el.className = `gv-print f-${frameOf(p)}`;
  el.dataset.id = p.id;
  el.style.cssText = `left:${(it.cx - d.w / 2).toFixed(1)}px;top:${(it.cy - d.h / 2).toFixed(1)}px;width:${d.w.toFixed(1)}px;height:${d.h.toFixed(1)}px;--m:${d.m.toFixed(2)}px;--mb:${d.mb.toFixed(2)}px;--f:${d.f.toFixed(2)}px;transform:rotate(${it.rot}deg);z-index:${it.z ?? 1}`;
  const shadow = document.createElement("div");
  shadow.className = "gv-lift";
  const frame = document.createElement("div");
  frame.className = "gv-frame";
  const mat = document.createElement("div");
  mat.className = "gv-mat";
  const ph = document.createElement("div");
  ph.className = "gv-ph";
  const src = env.images.get(p.id);
  const img = src ? (src.cloneNode(false) as HTMLImageElement) : Object.assign(new Image(), { src: p.src });
  img.alt = "";
  img.draggable = false;
  if (opts.kb && env.settings.motion === "full") {
    img.classList.add("gv-kb");
    const fx = p.focus ? `${Math.round(p.focus.x * 100)}% ${Math.round(p.focus.y * 100)}%` : "50% 42%";
    img.style.transformOrigin = fx;
  }
  ph.appendChild(img);
  if (opts.badge && p.isNew) {
    const b = document.createElement("span");
    b.className = "gv-badge";
    b.textContent = env.engine.t("badge.newToday");
    ph.appendChild(b);
  }
  mat.appendChild(ph);
  let likes: HTMLElement | null = null;
  // the pencilled date on the mat — only when it can be set at a legible size
  const strip = d.mb;
  const fs = Math.min(opts.m.label, strip * 0.5);
  const inner = d.w - 2 * (d.m + d.f);
  if (opts.label && env.settings.captions && fs >= 16 && p.takenAt) {
    const long = env.engine.formatTakenDate(p.takenAt);
    const short = p.takenAt.slice(0, 10).split("-").reverse().map((x, i) => (i < 2 ? String(Number(x)) : x)).join(".");
    // reserve room for "♥ 12"
    const room = inner - fs * 2.6;
    const text = long.length * fs * 0.53 <= room ? long : short.length * fs * 0.57 <= room ? short : null;
    if (text) {
      const ins = document.createElement("div");
      ins.className = "gv-ins";
      ins.style.fontSize = `${fs.toFixed(1)}px`;
      ins.innerHTML = `<span class="gv-date">${esc(text)}</span><span class="gv-hl"></span>`;
      likes = ins.querySelector(".gv-hl");
      mat.appendChild(ins);
    }
  }
  frame.appendChild(mat);
  el.append(shadow, frame);
  return { el, it, photo: p, likes };
}

/** Fills "♥ n" on the mats once the cheap activity summary arrives. */
export function fillLikes(rec: PrintRec, engine: EngineServices, delta = 0): void {
  if (!rec.likes) return;
  const el = rec.likes;
  void engine.activity(rec.photo).then((s) => {
    if (!s) return;
    const n = s.likes + delta;
    el.textContent = n > 0 ? `♥ ${n}` : "";
  });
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
  const add = (it: Placed, parent: HTMLElement, o: { label: boolean; kb?: boolean }) => {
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
    addText(
      textBox(
        "gv-intro",
        text,
        `<div class="gv-kicker gv-accent"><span class="gv-dot"></span>${esc(e.t("new.kicker", { album }))}</div>
         <h1 class="gv-display" ${display(fs)}>${esc(e.t("chapter.new"))}${who ? `<br><em>${esc(e.t("chapter.newFrom", { name: who.name }).replace(e.t("chapter.new"), "").trim())}</em>` : ""}</h1>
         <p class="gv-lede">${esc(nbsp(lede))}</p>
         ${who ? `<div class="gv-by">${avatar(who.name, who.id)}<span><b>${esc(who.name)}</b><br><span class="gv-muted">${esc(e.t("chapter.today"))}</span></span></div>` : ""}
         ${showHint ? `<div class="gv-hint">${esc(e.t("focus.hint"))}</div>` : ""}`,
      ),
    );
    const okLabel = items.every((it) => dims(it.photo, it.S).mb * 0.5 >= 16);
    for (const it of items) add(it, sc.el, { label: okLabel });
  } else if (kind === "salong") {
    const items = layoutSalon(plan.photos, m.box, m.portrait ? true : m.narrow ? "auto" : false);
    for (const it of items) add(it, sc.el, { label: true });
  } else if (kind === "diptyk") {
    const { items, caps: capRects } = layoutDiptych(plan.photos.slice(0, 2), m, caps);
    for (const it of items) add(it, sc.el, { label: false });
    if (caps) {
      for (const c of capRects) {
        const p = c.photo;
        const yrs = yearsAgo(p, now);
        const main = p.takenAt ? (yrs > 0 ? e.yearsAgoLabel(yrs) : e.formatTakenDate(p.takenAt)) : photoTitle(p, e);
        const bits: string[] = [];
        if (p.takenAt && yrs > 0) bits.push(e.formatTakenDate(p.takenAt));
        if (p.uploader) bits.push(p.uploader.name);
        const sub = `${p.isNew && !allNew ? `<span class="gv-new">${esc(e.t("badge.newToday"))}</span> ` : ""}${esc(bits.join(" · "))}`;
        addText(textBox("gv-dcap", { ...c, x: c.x + 2, h: 0 }, `<div class="gv-dmain">${esc(main)}</div><div class="gv-dsub">${sub}</div>`));
      }
    }
  } else if (kind === "hovud") {
    const p = plan.photos[0]!;
    const { item, cap } = layoutHero(p, m, caps);
    add(item, sc.el, { label: false, kb: true });
    if (cap) {
      const yrs = yearsAgo(p, now);
      const when = p.takenAt && yrs > 0 ? e.yearsAgoLabel(yrs) : p.isNew ? e.t("badge.newToday") : e.t("time.thisYear");
      const title = photoTitle(p, e);
      const fs = Math.min(54 * m.u + 6, cap.w * 0.16, m.narrow ? 40 : 999);
      const el = addText(
        textBox(
          "gv-cap",
          cap,
          `${p.isNew ? `<span class="gv-newtag">${esc(e.t("badge.newToday"))}</span>` : ""}
           <div class="gv-when">${esc(when)}</div>
           <h2 class="gv-display" ${display(fs)}>${esc(nbsp(title))}</h2>
           <div class="gv-rule"></div>
           ${p.takenAt ? `<div class="gv-date-l">${esc(e.formatTakenDate(p.takenAt))}</div>` : ""}
           ${p.uploader ? `<div class="gv-meta">${avatar(p.uploader.name, p.uploader.id)}<span>${esc(e.t("photo.sharedBy", { name: "" }).trim())} <b>${esc(p.uploader.name)}</b><br><span class="gv-muted">«${esc(p.albumName)}»</span></span></div>` : `<div class="gv-meta"><span class="gv-muted">«${esc(p.albumName)}»</span></div>`}
           <div class="gv-stats" hidden></div>`,
        ),
      );
      el.classList.toggle("gv-cap-below", m.narrow);
      const stats = el.querySelector<HTMLElement>(".gv-stats")!;
      void e.activity(p).then((s) => {
        if (!s || (!s.likes && !s.comments)) return;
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
    const L = layoutOtd(groups, m, env.settings.motion === "full");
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
    addText(
      textBox(
        "gv-otd-title",
        L.title,
        `<div class="gv-kicker gv-accent">${esc(e.t("onThisDay.kicker", { date: dateStr }))}</div>
         <h1 class="gv-display" ${display(fs)}>${esc(e.t("chapter.onThisDay")).replace(/ som i dag$/, "<br><em>som i dag</em>")}</h1>
         <p class="gv-lede">${esc(nbsp(lede))}</p>`,
      ),
      L.titleInPan ? pan : sc.el,
    );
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
    for (const it of L.items) add(it, pan, { label: true });
    if (L.pan > 0) {
      const cue = document.createElement("div");
      cue.className = "gv-cue";
      cue.innerHTML = `<div class="gv-cue-fade"></div><div class="gv-cue-label">${esc(e.t("onThisDay.more"))}<svg viewBox="0 0 24 12" aria-hidden="true"><path d="M0 6h21M16 1l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.4"/></svg></div>`;
      // the note sits on bare wall just below the print row, never on a photo
      const first = L.items[0];
      const rowY = first ? first.cy + dims(first.photo, first.S).h / 2 + m.label * 1.6 : m.H - m.pad * 2;
      cue.style.setProperty("--cue-y", `${rowY.toFixed(0)}px`);
      sc.el.appendChild(cue);
      sc.cue = cue;
    }
  }

  for (const rec of sc.prints.values()) if (kind !== "ein-dag-som-i-dag") fillLikes(rec, e);
  return sc;
}
