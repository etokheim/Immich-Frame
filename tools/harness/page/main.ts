import "@frame/kiosk/styles.css";
import { createKiosk, fixedClock, builtinThemes, type Kiosk } from "@frame/kiosk";
import type { FrameEvent, MotionLevel } from "@frame/shared";
import { chapters, config, photos, TODAY, USERS, newActivity } from "./fixtures.js";
import { MockApi } from "./mockApi.js";

interface BootOptions {
  theme?: string;
  seed?: number;
  motion?: MotionLevel;
  captions?: boolean;
  autoplay?: boolean;
  /** Chapter ids in programme order (default: all fixtures). */
  order?: string[];
  /** Wall clock start (ISO); default TODAY. */
  at?: string;
  /** Evening schedule on (start/end "HH:MM", evening theme kino). */
  evening?: { start: string; end: string };
  /** Simulate a browser without WebGL (the GL backend must fall back to DOM). */
  noGL?: boolean;
}

interface CheckResult {
  hOverflow: boolean;
  printsOutside: string[];
  textOverflow: string[];
  smallText: Array<{ text: string; size: number }>;
  overlaps: string[];
  focus?: { panelOverflow: boolean; hidden: string[]; smallTargets: string[]; clipped: string[] };
}

let kiosk: Kiosk | null = null;
let api: MockApi | null = null;

function visibleText(el: Element): string {
  return (el.textContent ?? "").trim().slice(0, 40);
}

const H = {
  photos,
  chapters,
  get kiosk() {
    return kiosk;
  },
  get api() {
    return api;
  },

  async boot(o: BootOptions = {}) {
    const order = o.order ? o.order.map((id) => chapters.find((c) => c.id === id)!).filter(Boolean) : chapters;
    const cfg = config({ themeId: o.theme ?? "galleriveggen", motion: o.motion ?? "full", captions: o.captions ?? true });
    if (o.evening) cfg.settings = { ...cfg.settings, evening: { ...cfg.settings.evening, mode: "schedule", themeId: "kino", ...o.evening } };
    api = new MockApi(cfg, order);
    if (o.noGL) {
      const orig = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
        if (type === "webgl" || type === "webgl2" || type === "experimental-webgl") return null;
        return (orig as (...a: unknown[]) => unknown).call(this, type, ...rest);
      } as typeof orig;
    }
    const root = document.getElementById("kiosk")!;
    kiosk = await createKiosk({
      root,
      api,
      themes: builtinThemes,
      clock: fixedClock(o.at ?? TODAY),
      seed: o.seed ?? 7,
      autoplay: o.autoplay ?? false,
      statusIntervalMs: 0,
      inactivityMs: 10 * 60000,
    });
    await document.fonts.ready;
    await kiosk.director.whenEntered();
    return H.info();
  },

  info() {
    const c = kiosk?.director.current;
    return c
      ? {
          chapterId: c.step.chapter.id,
          chapterKind: c.step.chapter.info.kind,
          kind: c.step.plan.kind,
          index: c.step.index,
          theme: kiosk!.runtime.currentId,
          photos: c.step.plan.photos.map((p) => p.id),
          transitioning: kiosk!.director.transitioning,
        }
      : null;
  },

  async advance(hint?: string) {
    await kiosk!.director.advance(hint);
    await document.fonts.ready;
    return H.info();
  },

  /** Start a transition without waiting (for mid-transition captures). Returns when it has begun. */
  startAdvance(hint?: string) {
    (window as unknown as { __adv: Promise<unknown> }).__adv = kiosk!.director.advance(hint);
  },
  async waitAdvance() {
    await (window as unknown as { __adv: Promise<unknown> }).__adv;
    return H.info();
  },

  /** Measure rAF frames during one unfrozen transition. */
  async measure(hint?: string) {
    let frames = 0;
    let raf = 0;
    const loop = () => {
      frames++;
      raf = requestAnimationFrame(loop);
    };
    const t0 = performance.now();
    raf = requestAnimationFrame(loop);
    await kiosk!.director.advance(hint);
    cancelAnimationFrame(raf);
    const dt = performance.now() - t0;
    return { hint, ms: Math.round(dt), fps: Math.round((frames * 10000) / dt) / 10, info: H.info() };
  },

  /** Lose (true) or restore (false) the stage's WebGL context. */
  loseContext(lose: boolean) {
    const c = document.querySelector<HTMLCanvasElement>(".k-fx")!;
    const g = (c.getContext("webgl2") ?? c.getContext("webgl")) as WebGLRenderingContext | null;
    const ext = (H as unknown as { __ext?: WEBGL_lose_context | null }).__ext ?? g?.getExtension("WEBGL_lose_context") ?? null;
    (H as unknown as { __ext?: WEBGL_lose_context | null }).__ext = ext;
    if (!ext) return false;
    if (lose) ext.loseContext();
    else ext.restoreContext();
    return true;
  },

  /** Rendering state of the stage: backend, lost flag, canvas shown, visible DOM images of the theme. */
  render() {
    const r = document.querySelector<HTMLElement>(".k-root")!;
    const c = document.querySelector<HTMLCanvasElement>(".k-fx")!;
    const imgs = [...document.querySelectorAll<HTMLImageElement>(".k-theme img")].filter((i) => getComputedStyle(i).visibility === "visible" && i.getBoundingClientRect().width > 0);
    return { backend: r.dataset.backend ?? null, lost: "glLost" in r.dataset, canvas: getComputedStyle(c).display !== "none", domImages: imgs.length, gl: !!kiosk!.debug.gl?.available };
  },

  freeze() {
    kiosk!.debug.freeze();
  },
  unfreeze() {
    kiosk!.debug.unfreeze();
  },

  emit(e: FrameEvent) {
    api!.emit(e);
  },

  emitComment(assetId?: string, text = "For ein fin dag!") {
    const id = assetId ?? H.info()?.photos[0] ?? photos[0]!.id;
    const p = photos.find((x) => x.id === id);
    H.emit({ type: "activity", activity: newActivity("comment", id, USERS.ola, text), asset: { id, src: p?.src ?? "" } });
  },
  emitLike(assetId?: string) {
    const id = assetId ?? H.info()?.photos[1] ?? photos[0]!.id;
    const p = photos.find((x) => x.id === id);
    H.emit({ type: "activity", activity: newActivity("like", id, USERS.marit, null), asset: { id, src: p?.src ?? "" } });
  },

  /** Open focus mode on the on-screen photo with the most comments (or a given id). */
  async openFocus(id?: string) {
    const els = kiosk!.director.current!.scene.photoElements();
    let pick = els.find((e) => e.photo.id === id);
    if (!pick) {
      const score = (pid: string) => (api!.store.get(pid) ?? []).filter((a) => a.type === "comment").length;
      pick = els.slice().sort((a, b) => score(b.photo.id) - score(a.photo.id))[0]!;
    }
    pick.el.click();
    await new Promise((r) => setTimeout(r, 1400));
    return pick.photo.id;
  },

  activityFor(id: string) {
    return api!.store.get(id) ?? [];
  },

  checks(): CheckResult {
    const W = innerWidth;
    const Hh = innerHeight;
    const doc = document.documentElement;
    const res: CheckResult = {
      hOverflow: doc.scrollWidth > W + 1 || doc.scrollHeight > Hh + 1,
      printsOutside: [],
      textOverflow: [],
      smallText: [],
      overlaps: [],
    };
    const theme = document.querySelector(".k-theme");
    if (theme) {
      const prints = [...theme.querySelectorAll<HTMLElement>(".gv-print, .kn-tile")];
      const rects = prints.map((p) => ({ p, r: p.getBoundingClientRect(), panned: !!p.closest(".gv-pan") && !!document.querySelector(".gv-cue") }));
      for (const { p, r, panned } of rects) {
        if (panned) continue;
        if (r.left < -1 || r.top < -1 || r.right > W + 1 || r.bottom > Hh + 1) res.printsOutside.push(p.dataset.id ?? "?");
      }
      // overlapping prints (intro pile overlaps on purpose)
      if (!theme.querySelector(".gv-k-nye-bilete, .kn-scene[data-overlap]")) {
        for (let i = 0; i < rects.length; i++)
          for (let j = i + 1; j < rects.length; j++) {
            const a = rects[i]!.r;
            const b = rects[j]!.r;
            const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (ix > 2 && iy > 2) res.overlaps.push(`${rects[i]!.p.dataset.id}×${rects[j]!.p.dataset.id}`);
          }
      }
      // text: overflow and minimum size
      const texts = [...theme.querySelectorAll<HTMLElement>(".gv-txt, .gv-txt *, .gv-ins span, .gv-mast *, .gv-cue-label, .kn-txt:not([hidden]), .kn-txt:not([hidden]) *")];
      for (const t of texts) {
        if (!t.childNodes.length || ![...t.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())) continue;
        const cs = getComputedStyle(t);
        if (cs.display === "none" || cs.visibility === "hidden") continue;
        const r = t.getBoundingClientRect();
        if (!r.width) continue;
        const panned = !!t.closest(".gv-pan") && !!document.querySelector(".gv-cue");
        const size = parseFloat(cs.fontSize);
        const caps = cs.textTransform === "uppercase";
        if (size < (caps ? 14.9 : 15.5)) res.smallText.push({ text: visibleText(t), size });
        if (t.scrollWidth > t.clientWidth + 1 && cs.overflow !== "visible" && cs.textOverflow !== "ellipsis") res.textOverflow.push(`clip:${visibleText(t)}`);
        if (!panned && (r.right > W + 1 || r.bottom > Hh + 1 || r.left < -1 || r.top < -1)) res.textOverflow.push(`out:${visibleText(t)}`);
      }
      // text blocks vs prints overlap
      // Kino captions marked kn-over sit on a photo on purpose (with a scrim)
      for (const tb of theme.querySelectorAll<HTMLElement>(".gv-txt, .kn-txt:not([hidden]):not(.kn-over)")) {
        const tr = tb.getBoundingClientRect();
        const inner = [...tb.children].map((c) => c.getBoundingClientRect()).filter((r) => r.width && r.height);
        for (const { p, r } of rects) {
          for (const c of inner) {
            const ix = Math.min(c.right, r.right) - Math.max(c.left, r.left);
            const iy = Math.min(c.bottom, r.bottom) - Math.max(c.top, r.top);
            if (ix > 2 && iy > 2) res.overlaps.push(`text~${p.dataset.id}:${visibleText(tb).slice(0, 16)}`);
          }
        }
        void tr;
      }
    }
    const panel = document.querySelector<HTMLElement>(".k-focus:not([hidden]) .k-panel");
    if (panel) {
      const pr = panel.getBoundingClientRect();
      const f = { panelOverflow: pr.right > W + 1 || pr.bottom > Hh + 1 || pr.left < -1 || pr.top < -1, hidden: [] as string[], smallTargets: [] as string[], clipped: [] as string[] };
      for (const b of panel.querySelectorAll<HTMLElement>("button, input")) {
        if (b.closest("[hidden]")) continue;
        const r = b.getBoundingClientRect();
        const label = b.textContent?.trim() || b.getAttribute("aria-label") || b.tagName;
        if (r.height < 47.5 || r.width < 47.5) f.smallTargets.push(`${label}:${Math.round(r.width)}x${Math.round(r.height)}`);
        if (r.left < pr.left - 1 || r.right > pr.right + 1 || r.top < pr.top - 1 || r.bottom > pr.bottom + 1) f.clipped.push(label);
        if (b.scrollWidth > b.clientWidth + 1) f.clipped.push(`text:${label}`);
      }
      const thread = panel.querySelector<HTMLElement>(".k-thread")!;
      const tr = thread.getBoundingClientRect();
      if (!thread.hidden && tr.height < 50) f.hidden.push(`thread:${Math.round(tr.height)}`);
      res.focus = f;
    }
    return res;
  },
};

(window as unknown as { H: typeof H }).H = H;
document.documentElement.dataset.ready = "1";
