import type { FrameEvent, FramePhoto, FrameSettings, KioskConfig, ControlCommand } from "@frame/shared";
import { t } from "@frame/shared/i18n";
import type { ActivitySummary, ThemeModule, ThemeSettings } from "@frame/theme-api";
import type { KioskApi } from "./api.js";
import { ApiError } from "./api.js";
import { StateHost, ToastHost } from "./engine/chrome.js";
import { Director, type DirectorState } from "./engine/director.js";
import { ControlState, haSchemeMessage, statusReport } from "./engine/control.js";
import { createEffectHost, type EffectHost } from "./engine/effects.js";
import { createGLHost, type GLHost } from "./engine/gl.js";
import { FocusHost } from "./engine/focus.js";
import { ImageCache, type ImageLoader } from "./engine/images.js";
import { createMotion } from "./engine/motion.js";
import { createServices, createStage, ThemeRuntime } from "./engine/stage.js";
import { escapeHtml, LRU, realClock, seededRandom, type Clock } from "./engine/util.js";

export interface KioskOptions {
  root: HTMLElement;
  api: KioskApi;
  themes: Record<string, ThemeModule>;
  /** Wall clock (harness: fixed date). Default: real clock corrected by the server's time. */
  clock?: Clock;
  seed?: number;
  autoplay?: boolean;
  /** Subscribe to SSE (default true). */
  events?: boolean;
  /** Report /status every N ms (default 60000, 0 = off). */
  statusIntervalMs?: number;
  dev?: boolean;
  reload?: () => void;
  imageLoader?: ImageLoader;
  imageCacheSize?: number;
  inactivityMs?: number;
  /** Home Assistant's dark mode from the display URL (`?scheme=`); later updates arrive by postMessage. */
  scheme?: "dark" | "light" | null;
  /** Admin preview: accept unsaved settings and a forced day/evening from the same-origin parent. */
  preview?: boolean;
}

export interface Kiosk {
  config: KioskConfig;
  director: Director;
  focus: FocusHost;
  toasts: ToastHost;
  runtime: ThemeRuntime;
  images: ImageCache;
  /** Average fps measured during the last transitions (null until one ran). */
  fps(): number | null;
  handleEvent(e: FrameEvent): void;
  debug: { freeze(): void; unfreeze(): void; effects: EffectHost | null; gl: GLHost | null };
  destroy(): void;
}

export { localHM, inWindow } from "./engine/control.js";

/** Admin preview → kiosk (same origin): unsaved settings and a forced day/evening. */
export interface PreviewMessage {
  type: "immich-family-frame:preview";
  settings?: FrameSettings;
  /** true/false forces evening on/off in the preview only; null resolves normally. */
  evening?: boolean | null;
}

/** Boots the engine inside `root`. Shared by the production entry and the harness. */
export async function createKiosk(o: KioskOptions): Promise<Kiosk> {
  const stage = createStage(o.root);
  const states = new StateHost(stage.chrome);
  states.set("loading");

  let config: KioskConfig;
  try {
    config = await o.api.config();
  } catch (err) {
    states.set(err instanceof ApiError && err.unknownFrame ? "unknown_frame" : "error");
    throw err;
  }
  const clock: Clock = o.clock ?? realClock(new Date(config.now).getTime() - Date.now());
  const now = () => new Date(clock.now());
  const random = seededRandom(o.seed ?? (Date.now() & 0xffffffff));

  const settings: ThemeSettings = {
    tempo: config.settings.tempo,
    motion: config.settings.motion,
    captions: config.settings.captions,
  };
  stage.root.dataset.motion = settings.motion;

  const motion = createMotion(() => settings.motion);
  const images = new ImageCache(o.imageCacheSize ?? 36, o.imageLoader);
  let fxHost: EffectHost | null | undefined;
  const effects = () => {
    if (fxHost === undefined) fxHost = createEffectHost(stage.fx, () => stage.context());
    return fxHost;
  };
  let glHost: GLHost | null | undefined;
  const gl = (create = true) => {
    if (glHost === undefined && create)
      glHost = createGLHost(stage.fx, () => stage.context(), {
        decoded: (p) => images.decoded(p),
        motion: () => settings.motion,
        onLost: (lost) => {
          if (lost) stage.root.dataset.glLost = "";
          else delete stage.root.dataset.glLost;
          // the theme re-renders the current scene with (or without) GL
          void director.resize(stage.viewport());
        },
      });
    return glHost ?? null;
  };

  // reaction counts cache
  const summaries = new LRU<string, { at: number; p: Promise<ActivitySummary | null> }>(120);
  const activitySummary = (photo: FramePhoto) => {
    if (!photo.activityEnabled) return Promise.resolve(null);
    const hit = summaries.get(photo.id);
    if (hit && performance.now() - hit.at < 120000) return hit.p;
    const p = o.api.activity(photo.id).then(
      (a) =>
        a.activityEnabled
          ? {
              likes: a.items.filter((i) => i.type === "like").length,
              comments: a.items.filter((i) => i.type === "comment").length,
              likedByMe: a.items.some((i) => i.type === "like" && i.isMine),
            }
          : null,
      () => null,
    );
    summaries.set(photo.id, { at: performance.now(), p });
    return p;
  };

  const services = createServices({ images, motion, effects, gl, random, now, activity: activitySummary });

  // persisted HA overrides (pause, evening, theme, dim) apply from the first scene
  const ctl = new ControlState(config.overrides, () => config.settings, now);
  // Evening inputs beyond the clock: the device's colour scheme and HA's dark mode (decision 0010).
  const darkQuery = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
  ctl.systemDark = darkQuery ? darkQuery.matches : null;
  ctl.haScheme = o.scheme ?? null;
  const isEvening = () => ctl.isEvening();
  let evening = isEvening();

  const runtime = new ThemeRuntime({
    stage,
    modules: o.themes,
    services,
    settings,
    images,
    config: () => config,
    forcedTheme: () => ctl.forcedTheme,
    eveningTheme: () => (evening ? config.settings.evening.themeId : null),
    gl,
  });

  const toasts = new ToastHost(stage.chrome, stage.root, motion);

  // fps: sampled only while a transition runs (no rAF when idle)
  const fpsSamples: number[] = [];
  let fpsRaf = 0;
  let fpsFrames = 0;
  let fpsStart = 0;
  const fpsLoop = () => {
    fpsFrames++;
    fpsRaf = requestAnimationFrame(fpsLoop);
  };
  const onTransition = (running: boolean) => {
    if (running) {
      // the first scene hangs under a fading loading screen rather than behind it
      if (lastState === "loading") states.set(null);
      fpsFrames = 0;
      fpsStart = performance.now();
      cancelAnimationFrame(fpsRaf);
      fpsRaf = requestAnimationFrame(fpsLoop);
    } else {
      cancelAnimationFrame(fpsRaf);
      const dt = performance.now() - fpsStart;
      if (dt > 400 && !frozen) {
        fpsSamples.push((fpsFrames * 1000) / dt);
        if (fpsSamples.length > 8) fpsSamples.shift();
      }
    }
  };

  let lastState: DirectorState = "loading";
  const director = new Director({
    api: o.api,
    host: runtime,
    config,
    autoplay: o.autoplay !== false,
    wallClock: now,
    onTransition,
    onPause: (p) => glHost?.setPaused(p),
    onState: (s) => {
      lastState = s;
      if (s === "empty") states.set("empty", { user: config.frameUser.name });
      else if (s === "unknown_frame") states.set("unknown_frame");
      else if (s === "playing") states.set(null);
      states.offline(s === "offline");
    },
    onEntered: () => {
      states.set(null);
      if (lastState !== "offline") states.offline(false);
    },
  });

  const focus = new FocusHost({
    chrome: stage.chrome,
    api: o.api,
    images,
    motion,
    now,
    frameUser: () => config.frameUser,
    inactivityMs: o.inactivityMs,
    onOpen: async () => {
      toasts.suspend(true);
      director.pause("focus");
      await director.settle();
      stage.root.dataset.focus = "";
    },
    onClose: () => {
      delete stage.root.dataset.focus;
      director.resume("focus");
      toasts.suspend(false);
    },
    elementFor: (id) => director.current?.scene.photoElements().find((p) => p.photo.id === id)?.el ?? null,
    onActivityChanged: (id) => summaries.delete(id),
    onError: (msg) => toasts.show({ html: escapeHtml(msg), durationMs: 4000 }),
  });

  // tap a photo -> focus mode
  stage.themes.addEventListener("click", (e) => {
    if (focus.isOpen) return;
    const target = e.target as Node;
    const hit = director.current?.scene.photoElements().find((p) => p.el.contains(target));
    if (hit) void focus.open(hit.photo, hit.el);
  });

  const applyDim = () => {
    const level = ctl.brightness(evening);
    stage.dim.style.opacity = String(Math.max(0, Math.min(0.9, 1 - level)));
  };
  applyDim();

  const reEvaluateEvening = () => {
    const ev = isEvening();
    if (ev !== evening) {
      // the evening theme takes over at the next chapter boundary (ThemeRuntime.select)
      evening = ev;
      applyDim();
    }
  };
  const onScheme = () => {
    ctl.systemDark = darkQuery ? darkQuery.matches : null;
    reEvaluateEvening();
  };
  darkQuery?.addEventListener("change", onScheme);

  const applySettings = (s: FrameSettings) => {
    config = { ...config, settings: s };
    settings.tempo = s.tempo;
    settings.motion = s.motion;
    settings.captions = s.captions;
    stage.root.dataset.motion = s.motion;
    director.updateSettings(s);
    evening = isEvening();
    applyDim();
  };

  const control = (c: ControlCommand) => {
    switch (c.cmd) {
      case "pause":
        ctl.apply(c);
        director.pause("control");
        break;
      case "resume":
        ctl.apply(c);
        director.resume("control");
        break;
      case "next":
        if (!focus.isOpen) director.next();
        break;
      case "show_new":
        if (focus.isOpen) void focus.close();
        director.showNew();
        break;
      case "evening":
        // the evening theme takes over at the next chapter boundary (ThemeRuntime.select)
        ctl.apply(c);
        evening = isEvening();
        applyDim();
        break;
      case "theme":
        ctl.apply(c);
        director.replanAtNextScene();
        break;
      case "dim":
        ctl.apply(c);
        applyDim();
        break;
      case "reload":
        (o.reload ?? (() => location.reload()))();
        break;
    }
  };

  const handleEvent = (e: FrameEvent) => {
    switch (e.type) {
      case "activity": {
        const a = e.activity;
        if (a.assetId) summaries.delete(a.assetId);
        if (a.isMine) return;
        const inPanel = focus.receive(a);
        try {
          runtime.instance?.onActivity?.(a, director.current?.scene ?? null);
        } catch (err) {
          console.error(err);
        }
        if (inPanel) return;
        const name = `<b>${escapeHtml(a.user.name)}</b>`;
        const html =
          a.type === "like"
            ? t("toast.liked", { name: "\u0000" }).replace("\u0000", name)
            : escapeHtml(t("toast.commented", { name: "\u0000", comment: truncate(a.comment ?? "", 70) })).replace("\u0000", name);
        toasts.show({ user: a.user, html: html.replace(/«(.*)»/, '<span class="k-q">«$1»</span>'), thumb: e.asset?.src ?? null });
        break;
      }
      case "new_photos": {
        const html = e.uploaderName
          ? escapeHtml(t("toast.newPhotos", { name: "\u0000", count: e.count })).replace("\u0000", `<b>${escapeHtml(e.uploaderName)}</b>`)
          : escapeHtml(t("toast.newPhotosAnon", { count: e.count }));
        toasts.show({ user: e.uploaderName ? { id: e.uploaderName, name: e.uploaderName } : null, html });
        break;
      }
      case "control":
        control(e.command);
        break;
      case "settings":
        applySettings(e.settings);
        break;
      case "build":
        if (e.buildId && e.buildId !== config.buildId) (o.reload ?? (() => location.reload()))();
        break;
      case "photos_hidden":
        for (const id of e.assetIds) summaries.delete(id);
        director.dropAssets(e.assetIds);
        break;
    }
  };

  // SSE
  const stream = o.events === false ? null : o.api.events(handleEvent);

  // postMessage: HA dark mode from the dashboard's origin; unsaved settings from the admin preview.
  const haOrigins = config.haOrigins ?? [];
  const onMessage = (e: MessageEvent) => {
    const scheme = haSchemeMessage(e, haOrigins);
    if (scheme) {
      ctl.haScheme = scheme;
      reEvaluateEvening();
      return;
    }
    if (!o.preview || e.origin !== location.origin || e.source !== window.parent) return;
    const m = e.data as Partial<PreviewMessage> | null;
    if (!m || m.type !== "immich-family-frame:preview") return;
    const was = evening;
    if (m.evening === null || typeof m.evening === "boolean") ctl.previewEvening = m.evening;
    if (m.settings && typeof m.settings === "object" && m.settings.evening) {
      const themeChanged = m.settings.themeId !== config.settings.themeId || m.settings.evening.themeId !== config.settings.evening.themeId;
      applySettings(m.settings);
      if (themeChanged) director.replanAtNextScene();
    }
    reEvaluateEvening();
    if (was !== evening) director.replanAtNextScene();
  };
  if (typeof window !== "undefined") window.addEventListener("message", onMessage);
  // The admin answers "ready" with its (possibly unsaved) settings; wait briefly so the first chapter
  // already uses them.
  let previewSettled: Promise<void> = Promise.resolve();
  if (o.preview && typeof window !== "undefined" && window.parent !== window) {
    previewSettled = new Promise<void>((resolve) => {
      const done = () => { window.removeEventListener("message", first); clearTimeout(timer); resolve(); };
      const first = (e: MessageEvent) => {
        if (e.origin === location.origin && (e.data as { type?: string } | null)?.type === "immich-family-frame:preview") setTimeout(done, 0);
      };
      const timer = setTimeout(done, 1500);
      window.addEventListener("message", first);
    });
    window.parent.postMessage({ type: "immich-family-frame:preview-ready" }, location.origin);
  }

  // page visibility -> pause (no GPU work while hidden)
  const onVis = () => (document.hidden ? director.pause("hidden") : director.resume("hidden"));
  document.addEventListener("visibilitychange", onVis);
  onVis();

  // resize -> instant re-layout
  let lastW = 0;
  let lastH = 0;
  const ro = new ResizeObserver(() => {
    const vp = stage.viewport();
    if (vp.width === lastW && vp.height === lastH) return;
    lastW = vp.width;
    lastH = vp.height;
    void director.resize(vp).then(() => runtime.applyChromeVars());
    focus.layout();
  });
  ro.observe(stage.root);

  // evening schedule
  const eveningTimer = setInterval(reEvaluateEvening, 30000);

  // status reporting
  const fps = () => (fpsSamples.length ? Math.round((fpsSamples.reduce((a, b) => a + b, 0) / fpsSamples.length) * 10) / 10 : null);
  const report = () =>
    o.api
      .status(
        statusReport({
          viewport: stage.viewport(),
          themeId: runtime.currentId ?? config.settings.themeId,
          chapter: director.current?.step.chapter ?? null,
          visibleAssetIds: director.visibleAssetIds(),
          fps: fps(),
          userAgent: navigator.userAgent,
          evening,
        }),
      )
      .catch(() => {});
  const statusEvery = o.statusIntervalMs ?? 60000;
  const statusTimer = statusEvery ? setInterval(report, statusEvery) : null;
  if (statusEvery) setTimeout(report, 5000);

  // freeze (harness mid-transition captures)
  let frozen = false;
  let frozenAnims: Animation[] = [];
  const debug = {
    freeze() {
      frozen = true;
      frozenAnims = document.getAnimations().filter((a) => a.playState === "running");
      frozenAnims.forEach((a) => a.pause());
      fxHost?.setFrozen(true);
      glHost?.setFrozen(true);
    },
    unfreeze() {
      frozenAnims.forEach((a) => a.playState === "paused" && a.play());
      frozenAnims = [];
      fxHost?.setFrozen(false);
      glHost?.setFrozen(false);
      frozen = false;
    },
    get effects() {
      return effects();
    },
    get gl() {
      return glHost ?? null;
    },
  };

  if (o.dev) mountDev(stage.chrome, director, runtime);

  // a persisted HA pause still shows the first scene, then holds it
  if (ctl.paused) director.pause("control");
  await previewSettled;
  director.start();

  return {
    get config() {
      return config;
    },
    director,
    focus,
    toasts,
    runtime,
    images,
    fps,
    handleEvent,
    debug,
    destroy() {
      director.stop();
      stream?.close();
      ro.disconnect();
      clearInterval(eveningTimer);
      darkQuery?.removeEventListener("change", onScheme);
      if (typeof window !== "undefined") window.removeEventListener("message", onMessage);
      if (statusTimer) clearInterval(statusTimer);
      document.removeEventListener("visibilitychange", onVis);
      fxHost?.dispose();
      glHost?.dispose();
    },
  };
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
}

/** Review controls, only with ?dev in the URL. */
function mountDev(chrome: HTMLElement, director: Director, runtime: ThemeRuntime) {
  const el = document.createElement("div");
  el.className = "k-dev";
  el.innerHTML = `<button data-a="pause" aria-label="Pause">❚❚</button><button data-a="next" aria-label="Neste">›</button><button data-a="tr" class="k-dev-tr">auto</button><span class="k-dev-lbl"></span>`;
  chrome.appendChild(el);
  let hint: string | undefined;
  const trs = () => ["auto", "cut", ...(runtime.manifest()?.transitions ?? [])];
  el.addEventListener("click", (e) => {
    e.stopPropagation();
    const a = (e.target as HTMLElement).closest("button")?.dataset.a;
    if (a === "next") director.next(hint);
    if (a === "pause") {
      if (director.pauseReasons.includes("user")) director.resume("user");
      else director.pause("user");
      el.querySelector('[data-a="pause"]')!.textContent = director.pauseReasons.includes("user") ? "▶" : "❚❚";
    }
    if (a === "tr") {
      const list = trs();
      const cur = list.indexOf(hint ?? "auto");
      const nx = list[(cur + 1) % list.length]!;
      hint = nx === "auto" ? undefined : nx;
      el.querySelector(".k-dev-tr")!.textContent = nx;
    }
  });
  window.addEventListener("keydown", (e) => {
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    if (e.key === "ArrowRight") director.next(hint);
    if (e.key === " ") (el.querySelector('[data-a="pause"]') as HTMLButtonElement).click();
    if (e.key === "d") el.hidden = !el.hidden;
  });
  const lbl = el.querySelector(".k-dev-lbl")!;
  setInterval(() => {
    const c = director.current;
    lbl.textContent = c ? `${c.step.chapter.info.kind} · ${c.step.plan.kind} · ${c.step.index + 1}` : "";
  }, 500);
}
