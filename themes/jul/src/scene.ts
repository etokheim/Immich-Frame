import type { Chapter, FramePhoto } from "@frame/shared";
import type { EngineServices, SceneHandle, ScenePlan, ThemeSettings } from "@frame/theme-api";
import { cardLayout, contentBox, hangRows, shiftX, type Layout, type Metrics, type Placed, type Rect, type Thread } from "./layout.js";
import type { PlanData, SceneKind } from "./plan.js";

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
/** No single short word alone on the last line of a title. */
const nbsp = (s: string) => s.replace(/ (\S{1,5})$/u, "\u00a0$1");

export interface PrintRec {
  el: HTMLElement;
  photo: FramePhoto;
  it: Placed;
}

export class JulScene implements SceneHandle {
  el: HTMLElement;
  prints = new Map<string, PrintRec>();
  /** Thread SVG (lines across the wall), animated with the prints. */
  threads: SVGSVGElement | null = null;
  texts: HTMLElement[] = [];
  constructor(
    public plan: ScenePlan,
    public kind: SceneKind,
  ) {
    this.el = document.createElement("div");
    this.el.className = `ju-scene ju-k-${kind}`;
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

/** Straw star (halmstjerne): eight thin spokes, a red knot in the middle. */
export function starSvg(size: number): string {
  let d = "";
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    const r = i % 2 ? 0.36 : 0.48;
    d += `M50 50 L${(50 + Math.cos(a) * r * 100).toFixed(1)} ${(50 + Math.sin(a) * r * 100).toFixed(1)} `;
  }
  return `<svg class="ju-star" width="${size}" height="${size}" viewBox="0 0 100 100" aria-hidden="true"><path d="${d}" /><circle cx="50" cy="50" r="4.6"/></svg>`;
}

function photoTitle(p: FramePhoto, e: EngineServices): string {
  if (p.description?.trim()) return p.description.trim();
  const people = p.people.map((x) => x.name).filter(Boolean);
  const uniq = [...new Set(people)];
  if (uniq.length) return uniq.length === 1 ? uniq[0]! : `${uniq.slice(0, -1).slice(0, 2).join(", ")} og ${uniq[uniq.length - 1]}`;
  if (p.place?.city) return p.place.city;
  return e.t("focus.from", { album: p.albumName });
}

function threadPath(t: Thread): string {
  return `M${t.x0.toFixed(1)} ${t.y0.toFixed(1)} Q${t.cx.toFixed(1)} ${t.cy.toFixed(1)} ${t.x1.toFixed(1)} ${t.y1.toFixed(1)}`;
}

function makePrint(it: Placed, photo: FramePhoto, env: BuildEnv, nail: Thread | null, short = it.pw < 200): PrintRec {
  const el = document.createElement("div");
  el.className = "ju-print";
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
  let ribbon = "";
  if (nail) {
    // a red ribbon up to a brass nail, drawn in the print's own (rotating) frame
    const ox = it.x;
    const oy = it.y;
    const h = oy - nail.cy + 6;
    ribbon = `<svg class="ju-ribbon" style="top:${-h}px;height:${h + 6}px" viewBox="0 ${-h} ${it.w.toFixed(1)} ${h + 6}" preserveAspectRatio="none" aria-hidden="true"><path d="M${(nail.x0 - ox).toFixed(1)} ${(nail.y0 - oy).toFixed(1)} L${(nail.cx - ox).toFixed(1)} ${(nail.cy - oy).toFixed(1)} L${(nail.x1 - ox).toFixed(1)} ${(nail.y1 - oy).toFixed(1)}"/><circle class="ju-nail" cx="${(nail.cx - ox).toFixed(1)}" cy="${(nail.cy - oy).toFixed(1)}" r="3.4"/><circle class="ju-eye" cx="${(nail.x0 - ox).toFixed(1)}" cy="${(nail.y0 - oy).toFixed(1)}" r="2.6"/><circle class="ju-eye" cx="${(nail.x1 - ox).toFixed(1)}" cy="${(nail.y1 - oy).toFixed(1)}" r="2.6"/></svg>`;
  }
  el.innerHTML = `<div class="ju-shadow"></div><div class="ju-mat"><div class="ju-ph"></div>${env.settings.captions ? `<div class="ju-cap" data-cap><span class="ju-date">${date}</span><span class="ju-likes"></span></div>` : ""}</div>${ribbon}${nail ? "" : `<span class="ju-clip"></span>`}`;
  const ph = el.querySelector<HTMLElement>(".ju-ph")!;
  ph.appendChild(img);
  if (thumb) {
    img.classList.add("ju-thumb");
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
  const el = rec.el.querySelector<HTMLElement>(".ju-likes");
  if (!el) return;
  void e.activity(rec.photo).then((s) => {
    el.textContent = s && s.likes ? `♥ ${s.likes}` : "";
  });
}

function textBlock(cls: string, r: Rect, html: string): HTMLElement {
  const el = document.createElement("div");
  el.className = `ju-txt ${cls}`;
  el.dataset.txt = "";
  el.style.cssText = `left:${r.x.toFixed(1)}px;top:${r.y.toFixed(1)}px;width:${r.w.toFixed(1)}px;`;
  el.innerHTML = html;
  return el;
}

function threadsSvg(m: Metrics, threads: Thread[]): SVGSVGElement | null {
  const lines = threads.filter((t) => t.kind === "line");
  if (!lines.length) return null;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "ju-threads");
  svg.setAttribute("viewBox", `0 0 ${m.W} ${m.H}`);
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = lines.map((t) => `<path d="${threadPath(t)}"/>`).join("");
  return svg;
}

/** Card title size: large, but a long title (an album name) must fit its column on two lines at most. */
function titleSize(title: string, colW: number, m: Metrics): number {
  const big = 96 * m.u + 18;
  const perChar = 0.45; // Cormorant italic, average advance per em
  const fit = (colW * 1.9) / Math.max(4, title.length * perChar);
  return Math.max(30, Math.min(big, fit));
}

export function buildScene(plan: ScenePlan, m: Metrics, env: BuildEnv): JulScene {
  const kind = plan.kind as SceneKind;
  const data = (plan.data ?? { placard: null, rots: [] }) as PlanData;
  const sc = new JulScene(plan, kind);
  const aspects = plan.photos.map((p) => Math.max(0.4, Math.min(2.6, p.width / p.height)));
  let layout: Layout;
  if (kind === "kort" || kind === "ein") {
    const p = plan.photos[0]!;
    const card = data.card;
    const titleFs = card ? titleSize(card.title, m.W / m.H >= 1.15 ? m.W * 0.38 : m.W - 2 * m.pad, m) : 0;
    // room the text needs under the print on portrait/square frames
    const textH = card ? (card.kicker ? 34 : 0) + 26 + titleFs * (card.title.length * 0.45 * titleFs > m.W - 2 * m.pad ? 2.1 : 1.1) + (card.line ? 46 : 0) : 84;
    const cl = cardLayout(aspects[0]!, m, textH, card ? 0.4 : 0.3, data.rots[0] ?? -1.1, !card);
    layout = cl.layout;
    const it = layout.prints[0]!;
    const rec = makePrint(it, p, env, layout.threads[0] ?? null);
    sc.prints.set(p.id, rec);
    sc.el.appendChild(rec.el);
    if (card) {
      const t = cl.text;
      const fs = titleSize(card.title, t.w, m);
      const html = `${cl.side === "right" ? starSvg(Math.round(40 + 22 * m.u)) : ""}${card.kicker ? `<div class="ju-card-k">${esc(card.kicker)}</div>` : ""}<div class="ju-card-t" style="font-size:${fs.toFixed(1)}px">${esc(nbsp(card.title))}</div><div class="ju-rule"></div>${card.line ? `<div class="ju-card-l">${esc(card.line)}</div>` : ""}`;
      const tb = textBlock(`ju-card ju-card-${cl.side}`, t, html);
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
        const fs = 24 + 12 * m.u;
        const est = Math.max(rawTitle.length * 0.46 * fs, sub.length * 0.56 * (16 + 3 * m.u)) + 8;
        const lw = Math.min(t.w, 340 * m.u + 120, Math.max(160, est));
        const gap = m.pad * 0.8;
        const gx = Math.max(m.pad, (m.W - (it.w + gap + lw)) / 2);
        shiftX(layout, gx - it.x);
        rec.el.style.left = `${it.x.toFixed(1)}px`;
        r = { x: it.x + it.w + gap, y: it.y + it.h - (84 + 50 * m.u), w: lw, h: 0 };
      }
      const date = sub;
      const tb = textBlock(`ju-label ju-label-${cl.side}`, r, `${cl.side === "right" ? `<div class="ju-rule ju-label-rule"></div>` : ""}<div class="ju-label-t">${title}</div>${date ? `<div class="ju-label-d">${date}</div>` : ""}`);
      sc.texts.push(tb);
      sc.el.appendChild(tb);
    }
  } else {
    const box = contentBox(m);
    const big = m.W >= 1300 && m.H >= 900;
    layout = hangRows(aspects, box, {
      gap: Math.round(26 * m.u + 14),
      cap: m.cap,
      hang: m.hang,
      sag: m.sag,
      maxRows: plan.photos.length >= 3 || m.W / m.H < 1 ? 2 : 1,
      maxPh: box.h * (plan.photos.length === 2 ? 0.8 : 0.84) - (big ? 0 : 0),
      rots: data.rots,
      wallW: m.W,
    });
    // one date style per scene: year only everywhere when any print is too narrow for a full date
    const short = layout.prints.some((it) => it.pw < 200);
    for (const it of layout.prints) {
      const p = plan.photos[it.i]!;
      const rec = makePrint(it, p, env, null, short);
      sc.prints.set(p.id, rec);
      sc.el.appendChild(rec.el);
    }
  }
  sc.threads = threadsSvg(m, layout.threads);
  if (sc.threads) sc.el.prepend(sc.threads);
  return sc;
}
