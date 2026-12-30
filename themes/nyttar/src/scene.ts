import type { Chapter, FramePhoto } from "@frame/shared";
import type { EngineServices, SceneHandle, ScenePlan, ThemeSettings } from "@frame/theme-api";
import { cardLayout, contentBox, hangRows, shiftX, type Layout, type Metrics, type Placed, type Rect } from "./layout.js";
import type { PlanData, SceneKind } from "./plan.js";

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
/** No single short word alone on the last line of a title. */
const nbsp = (s: string) => s.replace(/ (\S{1,5})$/u, "\u00a0$1");

export interface PrintRec {
  el: HTMLElement;
  photo: FramePhoto;
  it: Placed;
}

export class NyScene implements SceneHandle {
  el: HTMLElement;
  prints = new Map<string, PrintRec>();
  texts: HTMLElement[] = [];
  constructor(
    public plan: ScenePlan,
    public kind: SceneKind,
  ) {
    this.el = document.createElement("div");
    this.el.className = `ny-scene ny-k-${kind}`;
  }
  photoElements() {
    return [...this.prints.values()].map((r) => ({ photo: r.photo, el: r.el }));
  }
  destroy() {
    for (const a of this.el.getAnimations({ subtree: true })) a.cancel();
    this.el.remove();
  }
}

export interface BuildEnv {
  engine: EngineServices;
  settings: ThemeSettings;
  chapter: Chapter | null;
  images: Map<string, HTMLImageElement>;
}

/** A four-pointed glint. */
export const GLINT = `<svg viewBox="0 0 100 100" aria-hidden="true"><path d="M50 0C53 36 64 47 100 50C64 53 53 64 50 100C47 64 36 53 0 50C36 47 47 36 50 0Z"/></svg>`;
/** Glints on the numerals: [left %, top %, size em]. */
const GLINTS: Array<[number, number, number]> = [[3, 12, 0.3], [30, 78, 0.2], [52, 4, 0.24], [77, 70, 0.32], [96, 18, 0.2]];
const TAPES = ["gold", "rose", "blue", "silver"];

function photoTitle(p: FramePhoto, e: EngineServices): string {
  if (p.description?.trim()) return p.description.trim();
  const people = p.people.map((x) => x.name).filter(Boolean);
  const uniq = [...new Set(people)];
  if (uniq.length) return uniq.length === 1 ? uniq[0]! : `${uniq.slice(0, -1).slice(0, 2).join(", ")} og ${uniq[uniq.length - 1]}`;
  if (p.place?.city) return p.place.city;
  return e.t("focus.from", { album: p.albumName });
}

function makePrint(it: Placed, photo: FramePhoto, env: BuildEnv, short = it.pw < 200): PrintRec {
  const el = document.createElement("div");
  el.className = "ny-print";
  el.dataset.id = photo.id;
  el.dataset.print = "";
  el.style.cssText = `left:${it.x.toFixed(1)}px;top:${it.y.toFixed(1)}px;width:${it.w.toFixed(1)}px;height:${it.h.toFixed(1)}px;--m:${it.m.toFixed(2)}px;--mb:${it.mb.toFixed(2)}px;transform:rotate(${it.rot.toFixed(2)}deg)`;
  const src = env.images.get(photo.id);
  const thumb = src ? null : env.engine.placeholder(photo);
  const img = src ? (src.cloneNode(false) as HTMLImageElement) : Object.assign(new Image(), { src: thumb ?? photo.src });
  img.alt = "";
  img.draggable = false;
  // narrow prints keep the year only, so the strip never clips
  const date = photo.takenAt && env.settings.captions ? esc(!short ? env.engine.formatTakenDate(photo.takenAt) : photo.takenAt.slice(0, 4)) : "";
  const tape = TAPES[(it.i + Math.round(Math.abs(it.rot) * 10)) % TAPES.length]!;
  el.innerHTML = `<div class="ny-shadow"></div><div class="ny-mat"><div class="ny-ph"></div>${env.settings.captions ? `<div class="ny-cap" data-cap><span class="ny-date">${date}</span><span class="ny-likes"></span></div>` : ""}</div><span class="ny-tape ny-${tape}"></span>`;
  const ph = el.querySelector<HTMLElement>(".ny-ph")!;
  ph.appendChild(img);
  if (thumb) {
    img.classList.add("ny-thumb");
    void env.engine.image(photo).then(
      (real) => {
        const r = real.cloneNode(false) as HTMLImageElement;
        r.alt = "";
        r.draggable = false;
        ph.appendChild(r);
        void env.engine.animate(r, [{ opacity: 0 }, { opacity: 1 }], { duration: 600, easing: "ease-out", essential: true }).then(() => img.remove());
      },
      () => {},
    );
  }
  const rec = { el, photo, it };
  refreshLikes(rec, env.engine);
  return rec;
}

/** «♥ n» in the caption strip from the engine's cached activity summary (only when someone liked it). */
export function refreshLikes(rec: PrintRec, e: EngineServices): void {
  const el = rec.el.querySelector<HTMLElement>(".ny-likes");
  if (!el) return;
  void e.activity(rec.photo).then((s) => {
    el.textContent = s && s.likes ? `♥ ${s.likes}` : "";
  });
}

function textBlock(cls: string, r: Rect, html: string): HTMLElement {
  const el = document.createElement("div");
  el.className = `ny-txt ${cls}`;
  el.dataset.txt = "";
  el.style.cssText = `left:${r.x.toFixed(1)}px;top:${r.y.toFixed(1)}px;width:${r.w.toFixed(1)}px;`;
  el.innerHTML = html;
  return el;
}

/** Card title size: large, but a long title (an album name) must fit its column on two lines at most. */
function titleSize(title: string, colW: number, m: Metrics): number {
  const big = 76 * m.u + 16;
  const perChar = 0.56; // Limelight, average advance per em
  const fit = (colW * 1.9) / Math.max(4, title.length * perChar);
  return Math.max(26, Math.min(big, fit));
}

export function buildScene(plan: ScenePlan, m: Metrics, env: BuildEnv): NyScene {
  const kind = plan.kind as SceneKind;
  const data = (plan.data ?? { placard: null, rots: [] }) as PlanData;
  const sc = new NyScene(plan, kind);
  const aspects = plan.photos.map((p) => Math.max(0.4, Math.min(2.6, p.width / p.height)));
  let layout: Layout;
  if (kind === "kort" || kind === "ein") {
    const p = plan.photos[0]!;
    const card = data.card;
    const titleFs = card ? titleSize(card.title, m.W / m.H >= 1.15 ? m.W * 0.38 : m.W - 2 * m.pad, m) : 0;
    // room the text needs under the print on portrait/square frames
    const beside = m.W / m.H >= 1.15;
    const yearFs = (w: number) => Math.min(w / 2.75, 250 * m.u + 20, m.H * (beside ? 0.34 : 0.2));
    const textH = card
      ? (card.kicker ? 34 : 0) + 12 + titleFs * (card.title.length * 0.56 * titleFs > m.W - 2 * m.pad ? 2.2 : 1.15) + (card.year ? yearFs(m.W - 2 * m.pad) * 1.02 : 0) + (card.line ? 42 : 0)
      : 84;
    const cl = cardLayout(aspects[0]!, m, textH, card ? 0.4 : 0.3, data.rots[0] ?? -1.1, !card);
    layout = cl.layout;
    const it = layout.prints[0]!;
    const rec = makePrint(it, p, env);
    sc.prints.set(p.id, rec);
    sc.el.appendChild(rec.el);
    if (card) {
      const t = cl.text;
      const fs = titleSize(card.title, t.w, m);
      const year = card.year
        ? `<div class="ny-year" style="font-size:${yearFs(t.w).toFixed(1)}px"><span>${card.year}</span>${GLINTS.map(([l, tp, s]) => `<i class="ny-glint" style="left:${l}%;top:${tp}%;width:${s}em;height:${s}em">${GLINT}</i>`).join("")}</div>`
        : `<div class="ny-rule"></div>`;
      const html = `${card.kicker ? `<div class="ny-card-k">${esc(card.kicker)}</div>` : ""}<div class="ny-card-t" style="font-size:${fs.toFixed(1)}px">${esc(nbsp(card.title))}</div>${year}${card.line ? `<div class="ny-card-l">${esc(card.line)}</div>` : ""}`;
      const tb = textBlock(`ny-card ny-card-${cl.side}`, t, html);
      if (cl.side === "right") tb.style.height = `${t.h.toFixed(1)}px`;
      sc.texts.push(tb);
      sc.el.appendChild(tb);
    } else if (env.settings.captions) {
      const rawTitle = photoTitle(p, env.engine);
      const title = esc(nbsp(rawTitle));
      // the print's strip already carries the date: the label names the place (or the album) instead
      const where = p.place?.city && !rawTitle.includes(p.place.city) ? p.place.city : p.albumName;
      const sub = esc(where && where !== rawTitle ? where : p.takenAt ? env.engine.formatTakenDate(p.takenAt) : "");
      const t = cl.text;
      // landscape: print and label form one group, centred on the wall, the label by the print's lower edge
      let r: Rect = { x: t.x, y: t.y, w: t.w, h: 0 };
      if (cl.side === "right") {
        const fs = 20 + 10 * m.u;
        const est = Math.max(rawTitle.length * 0.56 * fs, sub.length * 0.56 * (16 + 3 * m.u)) + 8;
        const lw = Math.min(t.w, 340 * m.u + 120, Math.max(160, est));
        const gap = m.pad * 0.8;
        const gx = Math.max(m.pad, (m.W - (it.w + gap + lw)) / 2);
        shiftX(layout, gx - it.x);
        rec.el.style.left = `${it.x.toFixed(1)}px`;
        r = { x: it.x + it.w + gap, y: it.y + it.h - (84 + 50 * m.u), w: lw, h: 0 };
      }
      const date = sub;
      const tb = textBlock(`ny-label ny-label-${cl.side}`, r, `${cl.side === "right" ? `<div class="ny-rule ny-label-rule"></div>` : ""}<div class="ny-label-t">${title}</div>${date ? `<div class="ny-label-d">${date}</div>` : ""}`);
      sc.texts.push(tb);
      sc.el.appendChild(tb);
    }
  } else {
    const box = contentBox(m);
    layout = hangRows(aspects, box, {
      gap: Math.round(26 * m.u + 14),
      cap: m.cap,
      hang: m.hang,
      maxRows: plan.photos.length >= 3 || m.W / m.H < 1 ? 2 : 1,
      maxPh: box.h * (plan.photos.length === 2 ? 0.8 : 0.84),
      rots: data.rots,
    });
    // one date style per scene: year only everywhere when any print is too narrow for a full date
    const short = layout.prints.some((it) => it.pw < 200);
    for (const it of layout.prints) {
      const p = plan.photos[it.i]!;
      const rec = makePrint(it, p, env, short);
      sc.prints.set(p.id, rec);
      sc.el.appendChild(rec.el);
    }
  }
  return sc;
}
