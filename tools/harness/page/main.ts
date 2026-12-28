import "@frame/kiosk/styles.css";
import { createKiosk, fixedClock, builtinMusic, builtinThemes, type Kiosk } from "@frame/kiosk";
import type { FrameEvent, MotionLevel, Scheme } from "@frame/shared";
import { chapters, config, occasionChapters, photos, TODAY, USERS, newActivity, withClips } from "./fixtures.js";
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
  /** Overview idle return (default 2 min). */
  overviewIdleMs?: number;
  /** Frame appearance: always light / always dark (decision 0019). Default: schedule (light at noon). */
  scheme?: Scheme;
  /** Evening mode always on at this photo brightness, without an evening theme (decision 0019). */
  dim?: number;
  /** Live photos on (decision 0022): clips for the family photos, for every photo, or ones that fail. */
  live?: "own" | "all" | "fail";
}

interface CheckResult {
  hOverflow: boolean;
  printsOutside: string[];
  textOverflow: string[];
  smallText: Array<{ text: string; size: number }>;
  overlaps: string[];
  focus?: { panelOverflow: boolean; hidden: string[]; smallTargets: string[]; clipped: string[] };
  /** Engine chrome outside focus mode: control bar, badge, paused pill, overview. */
  chrome?: { smallTargets: string[]; smallText: Array<{ text: string; size: number }>; outside: string[]; overflow: string[]; overlaps: string[] };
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
    // occasion themes open with the chapter they are made for; other themes never see occasion fixtures by default
    const all = [...chapters, ...occasionChapters];
    const own = occasionChapters.filter((c) => c.forTheme === (o.theme ?? "galleriveggen"));
    const order = o.order ? o.order.map((id) => all.find((c) => c.id === id)!).filter(Boolean) : [...own, ...chapters];
    const cfg = config({ themeId: o.theme ?? "galleriveggen", motion: o.motion ?? "full", captions: o.captions ?? true, livePhotos: !!o.live });
    if (o.evening) cfg.settings = { ...cfg.settings, evening: { ...cfg.settings.evening, mode: "schedule", themeId: "kino", ...o.evening } };
    if (o.scheme) cfg.settings = { ...cfg.settings, appearance: { mode: o.scheme } };
    if (o.dim !== undefined) cfg.settings = { ...cfg.settings, evening: { ...cfg.settings.evening, mode: "always", themeId: null, dim: o.dim } };
    api = new MockApi(cfg, o.live ? withClips(order, o.live) : order);
    H.watchVideos();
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
      music: builtinMusic,
      clock: fixedClock(o.at ?? TODAY),
      seed: o.seed ?? 7,
      autoplay: o.autoplay ?? false,
      statusIntervalMs: 0,
      inactivityMs: 10 * 60000,
      overviewIdleMs: o.overviewIdleMs,
      // a fresh device per boot: overrides cached in localStorage must not leak between runs
      deviceId: `harness${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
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

  /** Appearance and evening dim as applied (decision 0019). */
  look() {
    const r = document.querySelector<HTMLElement>(".k-root")!;
    const dim = document.querySelector<HTMLElement>(".k-dim")!;
    const theme = document.querySelector<HTMLElement>(".k-theme");
    const paper = kiosk!.runtime.manifest()?.paper ?? "img";
    const el = theme?.querySelector<HTMLElement>(paper);
    return {
      scheme: r.dataset.scheme ?? null,
      tone: r.dataset.tone ?? null,
      evening: "evening" in r.dataset,
      dimmed: "dimmed" in r.dataset,
      // the target opacity (the overlay fades over 2 s; computed opacity would read mid-transition)
      overlay: Number(dim.style.opacity || 0),
      photoDim: Number(r.style.getPropertyValue("--k-photo-dim") || 1),
      paperFilter: el ? getComputedStyle(el).filter : null,
      theme: kiosk!.runtime.currentId,
      chromeBg: getComputedStyle(document.querySelector(".k-chrome")!).getPropertyValue("--chrome-bg").trim(),
    };
  },

  /** Most <video> elements in the document at once since boot, and every one that was put there. */
  videos: { max: 0, all: [] as HTMLVideoElement[] },
  watchVideos() {
    const seen = (H.videos = { max: 0, all: [] as HTMLVideoElement[] });
    new MutationObserver(() => {
      const now = [...document.querySelectorAll("video")];
      seen.max = Math.max(seen.max, now.length);
      for (const v of now) if (!seen.all.includes(v)) seen.all.push(v);
    }).observe(document.body, { childList: true, subtree: true });
  },

  /** Live photo playback: the engine's state, and how the clip lies on its still. */
  live() {
    const v = document.querySelector("video");
    const still = v?.parentElement?.querySelector("img:last-of-type") as HTMLImageElement | null | undefined;
    const box = (e: Element) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; };
    // everything that dims the element, from itself up to the stage
    const filters = (e: Element | null) => { const out: string[] = []; for (; e && !e.classList.contains("k-root"); e = e.parentElement) { const f = getComputedStyle(e).filter; if (f !== "none") out.push(f); } return out.join(" "); };
    return {
      ...kiosk!.live.state(),
      stats: kiosk!.live.stats,
      inDocument: document.querySelectorAll("video").length,
      maxInDocument: H.videos.max,
      // released: no source, so no decoder and no download
      leaked: H.videos.all.filter((x) => !x.isConnected && x.hasAttribute("src")).length,
      opacity: v ? Number(getComputedStyle(v).opacity) : 0,
      off: v && still ? Math.max(...box(v).map((n, i) => Math.abs(n - box(still)[i]!))) : null,
      sameTransform: v && still ? getComputedStyle(v).transform === getComputedStyle(still).transform : null,
      dim: v && still ? { clip: filters(v), still: filters(still) } : null,
      nextMove: kiosk!.director.current?.scene.nextMove?.() ?? null,
      areas: (kiosk!.director.current?.scene.photoElements() ?? []).map((p) => { const i = p.el.querySelector("img"); return { id: p.photo.id, live: !!p.photo.motion, area: (i?.offsetWidth ?? 0) * (i?.offsetHeight ?? 0) }; }),
    };
  },

  /** What still moves: running animations, and animation frames requested during `ms`. */
  async idle(ms = 700) {
    const orig = window.requestAnimationFrame;
    let frames = 0;
    window.requestAnimationFrame = (cb) => (frames++, orig.call(window, cb));
    await new Promise((r) => setTimeout(r, ms));
    window.requestAnimationFrame = orig;
    const running = document.getAnimations().filter((a) => a.playState === "running").map((a) => ((a.effect as KeyframeEffect | null)?.target as Element | null)?.className ?? "?");
    return { frames, running, videos: document.querySelectorAll("video").length };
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
    return pick.photo.id;
  },

  /** A point on empty wall (no photo, no text block, no chrome) for tap tests, or null. */
  emptyPoint() {
    const els = kiosk!.director.current!.scene.photoElements().map((p) => p.el);
    const avoid = [...document.querySelectorAll<HTMLElement>(".gv-txt, .gv-mast, .kn-txt, .k-badge, .k-toast, .gv-cue, [data-txt], [data-mast], [data-text], [data-chrome-anchor]")];
    const W = innerWidth;
    const Hh = innerHeight;
    for (const fy of [0.5, 0.35, 0.65, 0.2, 0.8, 0.9]) {
      for (const fx of [0.04, 0.96, 0.5, 0.25, 0.75, 0.12, 0.88]) {
        const x = Math.round(W * fx);
        const y = Math.round(Hh * fy);
        const hit = document.elementFromPoint(x, y);
        if (!hit || !hit.closest(".k-themes")) continue;
        if (els.some((e) => e.contains(hit))) continue;
        // keep clear of a (rotated) print's box: touch adjustment snaps a tap beside its corner onto it
        if (els.some((e) => { const r = e.getBoundingClientRect(); return x >= r.left - 24 && x <= r.right + 24 && y >= r.top - 24 && y <= r.bottom + 24; })) continue;
        if (avoid.some((a) => { const r = a.getBoundingClientRect(); return x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 8 && y <= r.bottom + 8; })) continue;
        return { x, y };
      }
    }
    // full-bleed scenes: the bottom edge band reveals the controls too (decision 0012)
    return { x: Math.round(W / 2), y: Hh - 18, band: true };
  },

  /** Centre of a visible on-screen photo element. */
  photoPoint(index = 0) {
    const els = kiosk!.director.current!.scene.photoElements();
    const e = els[Math.min(index, els.length - 1)]!;
    const r = e.el.getBoundingClientRect();
    return { id: e.photo.id, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  },

  /** Navigation / notification state for assertions. */
  navState() {
    const vis = (sel: string) => {
      const el = document.querySelector<HTMLElement>(sel);
      return !!el && !el.hidden && getComputedStyle(el).display !== "none" && el.getBoundingClientRect().width > 0;
    };
    return {
      controls: vis(".k-nav"),
      badge: vis(".k-badge") ? document.querySelector(".k-badge")!.textContent!.trim() : null,
      badgeAnchored: document.querySelector<HTMLElement>(".k-badge")?.dataset.anchored ?? null,
      pausedPill: vis(".k-paused"),
      overview: kiosk!.overview.isOpen,
      settings: kiosk!.settingsPage.isOpen,
      focus: kiosk!.focus.isOpen,
      paused: kiosk!.director.pauseReasons,
      unread: kiosk!.notifications.unread,
      seen: api!.seenSeq,
      canGoBack: kiosk!.director.canGoBack,
      info: H.info(),
    };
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
      // generic markers for new themes: [data-print] photo elements, [data-txt] free text blocks, [data-cap]
      // captions inside a print, [data-mast] the masthead, [data-overlap] on a scene that overlaps on purpose;
      // [data-text] text blocks and [data-chrome-anchor] (Stille/Lysbilete convention)
      const prints = [...theme.querySelectorAll<HTMLElement>(".gv-print, .kn-tile, [data-print], .kb-print:not(.kb-off)")];
      const rects = prints.map((p) => ({ p, r: p.getBoundingClientRect(), panned: !!p.closest(".gv-pan") && !!document.querySelector(".gv-cue") }));
      for (const { p, r, panned } of rects) {
        if (panned) continue;
        if (r.left < -1 || r.top < -1 || r.right > W + 1 || r.bottom > Hh + 1) res.printsOutside.push(p.dataset.id ?? "?");
      }
      // overlapping prints (intro pile overlaps on purpose)
      if (!theme.querySelector(".gv-k-nye-bilete, .kn-scene[data-overlap], .kb-scene[data-overlap], [data-overlap]")) {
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
      const texts = [...theme.querySelectorAll<HTMLElement>(".gv-txt, .gv-txt *, .gv-ins span, .gv-mast *, .gv-cue-label, .kn-txt:not([hidden]), .kn-txt:not([hidden]) *, [data-txt], [data-txt] *, [data-cap] *, [data-mast] *, .kb-t, .kb-t *, [data-text]:not([hidden]) *, [data-chrome-anchor] *, [data-print] [class*=label]:not([hidden])")];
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
      for (const tb of theme.querySelectorAll<HTMLElement>(".gv-txt, .kn-txt:not([hidden]):not(.kn-over), [data-txt], .kb-blk:not([hidden]), [data-text]:not([hidden])")) {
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
    // engine chrome: every visible control ≥ 44 px, text ≥ 15.5 px, inside the frame, no sideways overflow
    {
      const c = { smallTargets: [] as string[], smallText: [] as Array<{ text: string; size: number }>, outside: [] as string[], overflow: [] as string[], overlaps: [] as string[] };
      const roots = [...document.querySelectorAll<HTMLElement>(".k-nav:not([hidden]), .k-badge:not([hidden]), .k-paused:not([hidden]), .k-ov:not([hidden]), .k-set:not([hidden])")].filter(
        (el) => !el.closest("[hidden]") && getComputedStyle(el).display !== "none",
      );
      const focusOpen = !!document.querySelector(".k-focus:not([hidden])");
      for (const root of roots) {
        const label = (el: Element) => (el.textContent?.trim() || el.getAttribute("aria-label") || el.className || el.tagName).toString().slice(0, 30);
        const ovScroll = root.querySelector<HTMLElement>(".k-ov-scroll");
        const view = ovScroll?.getBoundingClientRect();
        const page = root.classList.contains("k-ov") || root.classList.contains("k-set");
        for (const b of root.querySelectorAll<HTMLElement>("button, select, input")) {
          if (b.closest("[hidden]")) continue;
          const r = b.getBoundingClientRect();
          if (!r.width || !r.height) continue;
          // only what is actually on screen (lazy lists scroll; horizontal strips scroll)
          if (r.bottom < 0 || r.top > Hh || r.right < 0 || r.left > W) continue;
          if (view && (r.bottom < view.top || r.top > view.bottom)) continue;
          const extra = b.classList.contains("k-badge") || b.classList.contains("k-paused") ? parseFloat(getComputedStyle(b).getPropertyValue("--chrome-badge-hit-extra")) || 12 : 0; // ::before widens the hit area
          if (r.height + extra < 44 || r.width + extra < 44) c.smallTargets.push(`${label(b)}:${Math.round(r.width)}x${Math.round(r.height)}`);
          if (!page && (r.left < -1 || r.right > W + 1 || r.top < -1 || r.bottom > Hh + 1)) c.outside.push(label(b));
        }
        for (const t of root.querySelectorAll<HTMLElement>("*")) {
          if (![...t.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())) continue;
          const cs = getComputedStyle(t);
          if (cs.display === "none" || cs.visibility === "hidden" || t.closest("[hidden]")) continue;
          const r = t.getBoundingClientRect();
          if (!r.width || r.bottom < 0 || r.top > Hh) continue;
          const size = parseFloat(cs.fontSize);
          if (size < (cs.textTransform === "uppercase" ? 14.9 : 15.5)) c.smallText.push({ text: visibleText(t), size });
        }
        if (page) {
          if (ovScroll && ovScroll.scrollWidth > ovScroll.clientWidth + 1) c.overflow.push(`k-ov-scroll:${ovScroll.scrollWidth}>${ovScroll.clientWidth}`);
          const head = root.querySelector<HTMLElement>(".k-ov-head")!;
          const hr = head.getBoundingClientRect();
          const [title, back] = [head.querySelector(".k-ov-title")!, head.querySelector(".k-ov-back")!].map((e) => e.getBoundingClientRect());
          const gear = head.querySelector(".k-ov-gear")?.getBoundingClientRect();
          if (title!.right > (gear ?? back!).left - 4) c.overlaps.push(gear ? "title×gear" : "title×back");
          if (gear && gear.right > back!.left - 4) c.overlaps.push("gear×back");
          if (back!.right > hr.right + 1 || hr.right > W + 1) c.outside.push("k-ov-back");
        }
      }
      // the default badge must not sit on the theme's clock or masthead text, nor the bar on a toast
      const badge = document.querySelector<HTMLElement>(".k-badge:not([hidden]), .k-paused:not([hidden])") ? document.querySelector<HTMLElement>(".k-status") : null;
      if (badge && !focusOpen) {
        const br = badge.getBoundingClientRect();
        for (const t of document.querySelectorAll<HTMLElement>(".gv-mast *, .kn-txt:not([hidden]), [data-mast] *, .kb-mast *, [data-text]:not([hidden]) *")) {
          if (![...t.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())) continue;
          // the glyphs, not the (possibly wider) block box
          const range = document.createRange();
          range.selectNodeContents(t);
          const r = range.getBoundingClientRect();
          const ix = Math.min(r.right, br.right) - Math.max(r.left, br.left);
          const iy = Math.min(r.bottom, br.bottom) - Math.max(r.top, br.top);
          if (ix > 2 && iy > 2 && Number(getComputedStyle(t).opacity) > 0.1) c.overlaps.push(`badge~${visibleText(t).slice(0, 16)}`);
        }
      }
      if (c.smallTargets.length || c.smallText.length || c.outside.length || c.overflow.length || c.overlaps.length) res.chrome = c;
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
      // A compact empty state may be shorter than a comment. In both cases check the actual glyphs,
      // not a fixed minimum height: the empty message or newest comment must show in full.
      const last = thread.querySelector<HTMLElement>(".k-comments > li:last-child");
      if (!thread.hidden) {
        if (!last || tr.height < 1) f.hidden.push(`thread:${Math.round(tr.height)}`);
        else {
          const range = document.createRange();
          range.selectNodeContents(last);
          const lr = range.getBoundingClientRect();
          if (getComputedStyle(last).visibility === "hidden" || lr.width < 1 || lr.height < 1 ||
              lr.left < tr.left - 1 || lr.right > tr.right + 1 || lr.top < tr.top - 1 || lr.bottom > tr.bottom + 1) {
            f.hidden.push(last.classList.contains("k-empty") ? "thread-empty-state" : "newest-comment");
          }
        }
      }
      res.focus = f;
    }
    return res;
  },
};

(window as unknown as { H: typeof H }).H = H;
document.documentElement.dataset.ready = "1";
