import type { Chapter, FramePhoto } from "@frame/shared";
import type { EngineServices, SceneHandle, ScenePlan, ThemeSettings } from "@frame/theme-api";
import { cardLayout, contentBox, hangRows, heroColumn, photoArea, shiftX, type Layout, type Metrics, type Placed, type Rect } from "./layout.js";
import type { PlanData, SceneKind } from "./plan.js";

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const nbsp = (s: string) => s.replace(/ (\S{1,5})$/u, "\u00a0$1");

/** Muted party palette: dusty rose, ochre, sage, faded blue, flag red, oat. */
export const PALETTE = ["#d79c94", "#d6aa55", "#9db39a", "#8ea9c4", "#c2564a", "#e6cfa6"];

export interface PrintRec {
  el: HTMLElement;
  photo: FramePhoto;
  it: Placed;
}

export class BdScene implements SceneHandle {
  el: HTMLElement;
  prints = new Map<string, PrintRec>();
  texts: HTMLElement[] = [];
  confetti: HTMLElement | null = null;
  constructor(
    public plan: ScenePlan,
    public kind: SceneKind,
  ) {
    this.el = document.createElement("div");
    this.el.className = `bd-scene bd-k-${kind}`;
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

function photoTitle(p: FramePhoto, e: EngineServices): string {
  if (p.description?.trim()) return p.description.trim();
  const uniq = [...new Set(p.people.map((x) => x.name).filter(Boolean))];
  if (uniq.length) return uniq.length === 1 ? uniq[0]! : `${uniq.slice(0, -1).slice(0, 2).join(", ")} og ${uniq[uniq.length - 1]}`;
  if (p.place?.city) return p.place.city;
  return e.t("focus.from", { album: p.albumName });
}

function makePrint(it: Placed, photo: FramePhoto, pin: number, env: BuildEnv, short = it.pw < 200): PrintRec {
  const el = document.createElement("div");
  el.className = "bd-print";
  el.dataset.id = photo.id;
  el.dataset.print = "";
  el.style.cssText = `left:${it.x.toFixed(1)}px;top:${it.y.toFixed(1)}px;width:${it.w.toFixed(1)}px;height:${it.h.toFixed(1)}px;--m:${it.m.toFixed(2)}px;--mb:${it.mb.toFixed(2)}px;--pin:${PALETTE[pin % PALETTE.length]};transform:rotate(${it.rot.toFixed(2)}deg)`;
  const src = env.images.get(photo.id);
  const thumb = src ? null : env.engine.placeholder(photo);
  const img = src ? (src.cloneNode(false) as HTMLImageElement) : Object.assign(new Image(), { src: thumb ?? photo.src });
  img.alt = "";
  img.draggable = false;
  const date = photo.takenAt && env.settings.captions ? esc(!short ? env.engine.formatTakenDate(photo.takenAt) : photo.takenAt.slice(0, 4)) : "";
  el.innerHTML = `<div class="bd-shadow"></div><div class="bd-card"><div class="bd-ph"></div>${env.settings.captions ? `<div class="bd-cap" data-cap><span class="bd-date">${date}</span><span class="bd-likes"></span></div>` : ""}</div><span class="bd-pin"></span>`;
  const ph = el.querySelector<HTMLElement>(".bd-ph")!;
  ph.appendChild(img);
  if (thumb) {
    img.classList.add("bd-thumb");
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

export function refreshLikes(rec: PrintRec, e: EngineServices): void {
  const el = rec.el.querySelector<HTMLElement>(".bd-likes");
  if (!el) return;
  void e.activity(rec.photo).then((s) => {
    el.textContent = s && s.likes ? `♥ ${s.likes}` : "";
  });
}

function textBlock(cls: string, r: Rect, html: string): HTMLElement {
  const el = document.createElement("div");
  el.className = `bd-txt ${cls}`;
  el.dataset.txt = "";
  el.style.cssText = `left:${r.x.toFixed(1)}px;top:${r.y.toFixed(1)}px;width:${r.w.toFixed(1)}px;`;
  el.innerHTML = html;
  return el;
}

/** Name size: as large as the column allows on one line (names are short), within bounds. */
function nameSize(title: string, colW: number, m: Metrics, max: number): number {
  const perChar = 0.5; // Cormorant semibold, average advance per em
  return Math.max(34, Math.min(max, (colW * 0.98) / Math.max(3, title.length * perChar)));
}

/**
 * A few pieces of paper confetti lying on the wall in the free space around the prints and texts (static:
 * no motion while the scene holds). Seeded per scene so a resize keeps them put.
 */
function scatter(m: Metrics, avoid: Rect[], seedStr: string): HTMLElement {
  let s = 0;
  for (let i = 0; i < seedStr.length; i++) s = (Math.imul(s, 31) + seedStr.charCodeAt(i)) | 0;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) | 0) >>> 0) / 4294967296;
  const box = { x: m.pad * 0.6, y: m.head * 0.8, w: m.W - m.pad * 1.2, h: m.H - m.head * 0.8 - m.pad * 0.6 };
  const el = document.createElement("div");
  el.className = "bd-confetti";
  el.setAttribute("aria-hidden", "true");
  const want = Math.round(10 + 14 * m.u);
  let html = "";
  for (let k = 0, placed = 0; k < want * 8 && placed < want; k++) {
    const x = box.x + rnd() * box.w;
    const y = box.y + rnd() * box.h;
    const z = 5 + rnd() * 5 * (0.7 + 0.3 * m.u);
    const margin = 10 + 8 * m.u;
    if (avoid.some((a) => x > a.x - margin && x < a.x + a.w + margin && y > a.y - margin && y < a.y + a.h + margin)) continue;
    const round = rnd() < 0.35;
    html += `<i style="left:${x.toFixed(0)}px;top:${y.toFixed(0)}px;width:${z.toFixed(1)}px;height:${(round ? z : z * 0.45).toFixed(1)}px;background:${PALETTE[Math.floor(rnd() * PALETTE.length)]};${round ? "border-radius:50%;" : ""}transform:rotate(${(rnd() * 180).toFixed(0)}deg)"></i>`;
    placed++;
  }
  el.innerHTML = html;
  return el;
}

export function buildScene(plan: ScenePlan, m: Metrics, env: BuildEnv): BdScene {
  const kind = plan.kind as SceneKind;
  const data = (plan.data ?? { placard: null, rots: [], pins: [] }) as PlanData;
  const sc = new BdScene(plan, kind);
  const aspects = plan.photos.map((p) => Math.max(0.4, Math.min(2.6, p.width / p.height)));
  const avoid: Rect[] = [];
  let layout: Layout;
  if (kind === "helsing" || kind === "ein") {
    const p = plan.photos[0]!;
    const g = data.greeting;
    const landscape = m.W / m.H >= 1.15;
    const colW = landscape ? m.W * 0.4 : m.W - 2 * m.pad;
    // under the print (portrait/square) the name stays modest, so the photo keeps its weight
    const nameMax = landscape ? 150 * m.u + 26 : 44 + 60 * m.u;
    const nameFs = g ? nameSize(g.title, colW, m, nameMax) : 0;
    const textH = g ? (g.kicker ? (g.age !== null ? 30 + 14 * m.u : 34) : 0) + nameFs * 1.05 + (g.line ? 48 : 0) + 10 : 84;
    const cl = cardLayout(aspects[0]!, m, textH, g ? 0.42 : 0.3, data.rots[0] ?? -2, !g);
    layout = cl.layout;
    const it = layout.prints[0]!;
    const rec = makePrint(it, p, data.pins[0] ?? 4, env);
    sc.prints.set(p.id, rec);
    sc.el.appendChild(rec.el);
    if (g) {
      const t = cl.text;
      // the turning age stands as a large outlined numeral at the column's right edge; the name keeps clear of it
      const digits = g.age !== null && cl.side === "right" ? String(g.age).length : 0;
      const numFs = digits ? Math.min(t.h * 0.62, (0.34 * t.w) / (0.52 * digits)) : 0;
      const fs = nameSize(g.title, t.w - (digits ? numFs * 0.52 * digits + 16 : 0), m, cl.side === "right" ? 150 * m.u + 26 : nameMax);
      const num = digits ? `<div class="bd-num" aria-hidden="true" style="font-size:${numFs.toFixed(0)}px">${g.age}</div>` : "";
      const birthday = g.age !== null || g.line === "har bursdag";
      const html = `${num}${g.kicker ? `<div class="${birthday ? "bd-g-hello" : "bd-g-k"}">${esc(g.kicker)}</div>` : ""}<div class="bd-g-t" style="font-size:${fs.toFixed(1)}px">${esc(nbsp(g.title))}</div>${g.line ? `<div class="bd-g-l">${esc(g.line)}</div>` : ""}`;
      const tb = textBlock(`bd-greet bd-greet-${cl.side}`, t, html);
      if (cl.side === "right") tb.style.height = `${t.h.toFixed(1)}px`;
      sc.texts.push(tb);
      sc.el.appendChild(tb);
      avoid.push(cl.side === "right" ? t : { x: t.x, y: t.y, w: t.w, h: textH });
    } else if (env.settings.captions) {
      const raw = photoTitle(p, env.engine);
      const where = p.place?.city && !raw.includes(p.place.city) ? p.place.city : p.albumName;
      const sub = esc(where && where !== raw ? where : p.takenAt ? env.engine.formatTakenDate(p.takenAt) : "");
      const t = cl.text;
      let r: Rect = { x: t.x, y: t.y, w: t.w, h: 0 };
      if (cl.side === "right") {
        const fs = 24 + 12 * m.u;
        const est = Math.max(raw.length * 0.46 * fs, sub.length * 0.56 * (16 + 3 * m.u)) + 8;
        const lw = Math.min(t.w, 340 * m.u + 120, Math.max(160, est));
        const gap = m.pad * 0.8;
        shiftX(layout, Math.max(m.pad, (m.W - (it.w + gap + lw)) / 2) - it.x);
        rec.el.style.left = `${it.x.toFixed(1)}px`;
        r = { x: it.x + it.w + gap, y: it.y + it.h - (84 + 50 * m.u), w: lw, h: 0 };
      }
      const tb = textBlock(`bd-label bd-label-${cl.side}`, r, `${cl.side === "right" ? `<div class="bd-label-rule"></div>` : ""}<div class="bd-label-t">${esc(nbsp(raw))}</div>${sub ? `<div class="bd-label-d">${sub}</div>` : ""}`);
      sc.texts.push(tb);
      sc.el.appendChild(tb);
      avoid.push({ x: r.x, y: r.y, w: r.w, h: 90 + 46 * m.u });
    }
  } else {
    const box = contentBox(m);
    const gap = Math.round(30 * m.u + 16);
    layout = hangRows(aspects, box, {
      gap,
      cap: m.cap,
      hang: m.hang,
      sag: 0,
      maxRows: plan.photos.length >= 3 || m.W / m.H < 1 ? 2 : 1,
      maxPh: box.h * 0.8,
      rots: data.rots,
      wallW: m.W,
    });
    // three prints on a wide wall: one large beside a column of two, when that shows the photos larger
    const hero = m.W / m.H >= 1.2 ? heroColumn(aspects, box, { gap, cap: m.cap, hang: m.hang, rots: data.rots, side: (data.rots[0] ?? 0) > 0 ? "right" : "left" }) : null;
    if (hero && photoArea(hero) > photoArea(layout) * 1.08) layout = hero;
    // one date style per scene: year only everywhere when any print is too narrow for a full date
    const short = layout.prints.some((it) => it.pw < 200);
    for (const it of layout.prints) {
      const p = plan.photos[it.i]!;
      const rec = makePrint(it, p, data.pins[it.i] ?? it.i, env, short);
      sc.prints.set(p.id, rec);
      sc.el.appendChild(rec.el);
    }
  }
  for (const it of layout.prints) avoid.push({ x: it.x, y: it.y - 14, w: it.w, h: it.h + 14 });
  // keep the masthead corners clear
  avoid.push({ x: 0, y: 0, w: m.W * 0.62, h: m.head }, { x: m.W * 0.6, y: 0, w: m.W * 0.4, h: m.head + 30 });
  sc.confetti = scatter(m, avoid, plan.photos.map((p) => p.id).join("|"));
  sc.el.prepend(sc.confetti);
  return sc;
}
