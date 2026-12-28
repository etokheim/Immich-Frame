import type { FrameEvent, FramePhoto, FrameSettings, KioskConfig, ControlCommand, DeviceOverridesPatch, KioskDevice, Scheme } from "@frame/shared";
import { effectiveSettings, patchOverrides, upgradeSettings } from "@frame/shared";
import { t } from "@frame/shared/i18n";
import type { ActivitySummary, ThemeModule, ThemeSettings } from "@frame/theme-api";
import type { KioskApi } from "./api.js";
import { ApiError } from "./api.js";
import { StateHost, ToastHost } from "./engine/chrome.js";
import { Director, type DirectorState } from "./engine/director.js";
import { ControlState, dimLayers, EVENING_DWELL, haSchemeMessage, haScreenPausedMessage, statusReport } from "./engine/control.js";
import { loadDevice, mergeDevice, saveDevice, type CachedDevice } from "./engine/device.js";
import { SettingsHost, timeZoneList } from "./engine/settings.js";
import { createEffectHost, type EffectHost } from "./engine/effects.js";
import { createGLHost, type GLHost } from "./engine/gl.js";
import { FocusHost } from "./engine/focus.js";
import { forgetOfflinePhotos } from "./engine/offline.js";
import { LIVE_MODES, LiveHost, type LiveMode } from "./engine/live.js";
import { Music } from "./engine/music.js";
import { Sound } from "./engine/sound.js";
import { NavHost } from "./engine/nav.js";
import { NotificationModel } from "./engine/notifications.js";
import { OverviewHost, type OverviewTab } from "./engine/overview.js";
import { ImageCache, type ImageLoader } from "./engine/images.js";
import { createMotion } from "./engine/motion.js";
import { createServices, createStage, ThemeRuntime } from "./engine/stage.js";
import { escapeHtml, LRU, realClock, seededRandom, type Clock } from "./engine/util.js";

export interface KioskOptions {
  root: HTMLElement;
  api: KioskApi;
  themes: Record<string, ThemeModule>;
  /** Background music: track URLs per theme id (decision 0023). None: no music button. */
  music?: Record<string, readonly string[]>;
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
  /** Overview returns to the slideshow after this long without interaction (default 2 min). */
  overviewIdleMs?: number;
  /** Control bar hides after this long without interaction (default 4 s). */
  controlsHideMs?: number;
  /** Home Assistant's dark mode from the display URL (`?scheme=`); later updates arrive by postMessage. */
  scheme?: "dark" | "light" | null;
  /** Admin preview: accept unsaved settings and a forced day/evening from the same-origin parent. */
  preview?: boolean;
  /** This browser's device id (decision 0019; `engine/device.ts`). Null/absent: no per-device settings. */
  deviceId?: string | null;
}

export interface Kiosk {
  config: KioskConfig;
  director: Director;
  focus: FocusHost;
  toasts: ToastHost;
  nav: NavHost;
  overview: OverviewHost;
  /** This device's settings page (decision 0019). */
  settingsPage: SettingsHost;
  /** This device's record (null without a device id). */
  device(): KioskDevice | null;
  /** The settings this device runs with (frame defaults + device overrides). */
  effective(): FrameSettings;
  /** Appearance the active theme shows. */
  scheme(): Scheme;
  /** Evening mode right now. */
  evening(): boolean;
  /** Change this device's overrides (applies at once, then saves). */
  setOverrides(patch: DeviceOverridesPatch): void;
  notifications: NotificationModel;
  /** Pause/resume this display only (decision 0012). */
  togglePause(): void;
  runtime: ThemeRuntime;
  images: ImageCache;
  /** Live photos (decision 0022). */
  live: LiveHost;
  /** Background music (decision 0023; null without tracks, and in the admin preview). */
  music: Music | null;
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
  /** Forces the light/dark appearance in the preview only; null resolves normally. */
  scheme?: Scheme | null;
}

/** Boots the engine inside `root`. Shared by the production entry and the harness. */
export async function createKiosk(o: KioskOptions): Promise<Kiosk> {
  const stage = createStage(o.root);
  const states = new StateHost(stage.chrome);
  states.set("loading");

  let config: KioskConfig;
  try {
    config = await o.api.config(o.preview ? null : o.deviceId);
  } catch (err) {
    states.set(err instanceof ApiError && err.unknownFrame ? "unknown_frame" : "error");
    throw err;
  }
  const clock: Clock = o.clock ?? realClock(new Date(config.now).getTime() - Date.now());
  const now = () => new Date(clock.now());
  const random = seededRandom(o.seed ?? (Date.now() & 0xffffffff));

  config = { ...config, settings: upgradeSettings(config.settings) };
  // this device's record (decision 0019): the server's, or the local copy with changes it has not seen yet
  const deviceId = !o.preview && o.deviceId ? o.deviceId : null;
  let dev: CachedDevice | null = null;
  if (deviceId) {
    dev = mergeDevice(config.device?.id === deviceId ? config.device : undefined, loadDevice(config.frameId));
    if (!dev || dev.device.id !== deviceId) dev = { device: { id: deviceId, name: "", overrides: {}, updatedAt: new Date(0).toISOString() }, pending: null };
    saveDevice(config.frameId, dev);
  }
  let eff: FrameSettings = effectiveSettings(config.settings, dev?.device.overrides);
  // what the theme runtime and director see: the frame's config with this device's effective settings
  let effConfig: KioskConfig = { ...config, settings: eff };

  const settings: ThemeSettings = {
    tempo: eff.tempo,
    motion: eff.motion,
    captions: eff.captions,
    scheme: "light",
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
        brightness: () => photoDim,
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

  const notes = new NotificationModel(o.api);
  // assigned below (the overview needs focus mode, which needs the director)
  let overview!: OverviewHost;
  const services = createServices({
    images,
    motion,
    effects,
    gl,
    random,
    now,
    activity: activitySummary,
    notifications: () => notes.state,
    openOverview: (section) => openOverview(section),
  });

  // persisted HA overrides (evening, theme, dim) apply from the first scene
  const ctl = new ControlState(config.overrides, () => eff, now);
  // Evening inputs beyond the clock: the device's colour scheme and HA's dark mode (decision 0010).
  const darkQuery = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
  ctl.systemDark = darkQuery ? darkQuery.matches : null;
  ctl.haScheme = o.scheme ?? null;
  const isEvening = () => ctl.isEvening();
  let evening = isEvening();
  let wanted: Scheme = ctl.wantedScheme();
  let photoDim = 1;
  // set once applyDim exists; the runtime calls it when the wall's scheme changes (theme mount)
  let onSchemeShown: () => void = () => {};

  const music: Music | null = !o.preview && o.music && Object.keys(o.music).length ? new Music({ tracks: o.music, theme: () => runtime.currentId }) : null;
  const runtime = new ThemeRuntime({
    stage,
    modules: o.themes,
    services,
    settings,
    images,
    config: () => effConfig,
    forcedTheme: () => ctl.forcedTheme,
    eveningTheme: () => (evening ? eff.evening.themeId : null),
    scheme: () => wanted,
    onScheme: () => onSchemeShown(),
    onTheme: () => music?.themeChanged(),
    gl,
    now: () => clock.now(),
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

  // live photos (decision 0022): a photo's motion clip over its own still, on the wall and in focus mode
  // Opened live photos: how they are shown is remembered on this display. Sound is one switch, off by itself.
  const sound = new Sound();
  let heard = false;
  const makeRoom = () => music?.duck(heard && sound.on);
  const MODE_KEY = "immich-family-frame:live-mode";
  let liveMode: LiveMode = "live";
  try {
    const stored = o.preview ? null : localStorage.getItem(MODE_KEY);
    liveMode = LIVE_MODES.find((m) => m === stored) ?? "live";
  } catch {
    // storage blocked: it lasts until reload
  }
  const live = new LiveHost({
    mode: () => liveMode,
    sound: () => sound.on,
    onSoundRefused: () => sound.set(false),
    enabled: () => eff.livePhotos === true,
    motion: () => settings.motion,
    // Kino draws its photos in WebGL: clips there play in focus mode only
    wall: () => runtime.manifest()?.backend !== "gl",
    holdLeft: () => director.dwellLeft,
    online: () => lastState !== "offline",
    paper: () => runtime.manifest()?.paper?.trim() || "img",
    bounds: () => stage.root.getBoundingClientRect(),
    onFocusState: (s) => {
      heard = s.playing && s.mode === "live";
      makeRoom();
      focus.setLive(s);
    },
  });

  let lastState: DirectorState = "loading";
  const director = new Director({
    api: o.api,
    host: runtime,
    config: effConfig,
    autoplay: o.autoplay !== false,
    dwellScale: () => (evening ? EVENING_DWELL : 1),
    wallClock: now,
    onTransition,
    onPause: (p) => glHost?.setPaused(p),
    onPauseReasons: (r) => {
      // nobody is watching: it is quiet when they come back
      if (r.includes("hidden") || r.includes("screen")) {
        sound.set(false);
        music?.power.set(false);
      }
      live.setPauses(r);
    },
    onLeave: () => live.leave(),
    onState: (s) => {
      lastState = s;
      if (s === "empty") states.set("empty", { user: config.frameUser.name });
      else if (s === "unknown_frame") states.set("unknown_frame");
      else if (s === "playing") states.set(null);
      states.offline(s === "offline");
    },
    onEntered: (_step, scene) => {
      states.set(null);
      if (lastState !== "offline") states.offline(false);
      // a theme may place chrome per scene (e.g. Kino's badge corner): re-read its vars after every scene
      runtime.applyChromeVars();
      if (runtime.instance !== badgeTheme) pushNotifications();
      else nav.placeBadge();
      nav.sync();
      live.enter(scene);
    },
  });

  const hiding = new Set<string>();
  const applyHidden = (ids: string[], advance = false) => {
    if (!ids.length) return;
    if (!o.preview) forgetOfflinePhotos(ids);
    if (focus.photoId && ids.includes(focus.photoId)) void focus.close(true);
    for (const id of ids) summaries.delete(id);
    live.forget(ids);
    overview.assetsChanged(ids);
    if (!director.dropAssets(ids) && advance) director.next();
    nav.refresh();
  };
  const focus = new FocusHost({
    chrome: stage.chrome,
    api: o.api,
    images,
    motion,
    now,
    frameUser: () => config.frameUser,
    inactivityMs: o.inactivityMs,
    live,
    onLiveMode: (m) => {
      liveMode = m;
      try {
        if (!o.preview) localStorage.setItem(MODE_KEY, m);
      } catch {
        // see above
      }
      live.modeChanged();
    },
    onToggleSound: () => sound.toggle(),
    onHide: o.preview ? undefined : async (id) => {
      hiding.add(id);
      try {
        await o.api.hidePhoto(id);
        if (focus.photoId === id) void focus.close(true);
        // hidden from the overview: stay there (it drops the photo); from the wall: move on
        applyHidden([id], !overview.isOpen);
      } finally {
        hiding.delete(id);
      }
    },
    onOpen: async () => {
      toasts.suspend(true);
      director.pause("focus");
      nav.refresh();
      stage.root.dataset.focus = "";
      await director.settle();
    },
    onClose: () => {
      delete stage.root.dataset.focus;
      director.resume("focus");
      toasts.suspend(overview.isOpen);
      overview.focusClosed();
      nav.refresh();
    },
    elementFor: (id) =>
      overview.isOpen ? overview.elementFor(id) : (director.current?.scene.photoElements().find((p) => p.photo.id === id)?.el ?? null),
    onActivityChanged: (id) => {
      summaries.delete(id);
      overview.activityChanged();
    },
    onError: (msg) => toasts.show({ html: escapeHtml(msg), durationMs: 4000 }),
  });

  // overview ("Oversikt", decision 0014): pauses the slideshow while open; focus mode opens on top of it
  overview = new OverviewHost({
    chrome: stage.chrome,
    root: stage.root,
    api: o.api,
    notes,
    motion,
    now,
    idleMs: o.overviewIdleMs,
    onOpen: () => {
      director.pause("overview");
      toasts.suspend(true);
      nav.refresh();
    },
    onClose: () => {
      director.resume("overview");
      toasts.suspend(focus.isOpen);
      nav.refresh();
    },
    openPhoto: (photo, el) => void focus.open(photo, el),
    isFocusOpen: () => focus.isOpen,
    closeFocus: () => focus.close(),
    openSettings: () => openSettings(),
  });
  // interaction inside focus mode keeps an overview underneath it awake
  focus.el.addEventListener("pointerdown", () => overview.touch(), { passive: true });
  focus.el.addEventListener("keydown", () => overview.touch());
  const openOverview = (section?: OverviewTab) => {
    if (focus.isOpen) return;
    nav.hide(true);
    void overview.open(section);
  };

  // Pause belongs to this display only (decision 0012): director reason `user`, kept in memory (a reload
  // plays again), never sent to the server. It resumes by itself after settings.pauseMinutes without
  // interaction. The HA screen pause (reason `screen`) is separate: neither clears the other.
  const isUserPaused = () => director.pauseReasons.includes("user");
  let pauseTimer: ReturnType<typeof setTimeout> | null = null;
  const armPauseTimer = () => {
    if (pauseTimer) clearTimeout(pauseTimer);
    pauseTimer = null;
    const minutes = config.settings.pauseMinutes ?? 10;
    if (!isUserPaused() || minutes <= 0) return;
    pauseTimer = setTimeout(() => {
      pauseTimer = null;
      if (isUserPaused()) setPaused(false);
    }, minutes * 60000);
  };
  const setPaused = (paused: boolean) => {
    if (paused) director.pause("user");
    else director.resume("user");
    armPauseTimer();
    nav.sync();
  };
  const togglePause = () => setPaused(!isUserPaused());

  const nav = new NavHost({
    root: stage.root,
    surface: stage.themes,
    chrome: stage.chrome,
    motion,
    hideMs: o.controlsHideMs,
    canInteract: () => !focus.isOpen && !overview.isOpen && !settingsPage.isOpen && lastState !== "loading" && !!director.current,
    isPaused: isUserPaused,
    canGoBack: () => director.canGoBack,
    onNext: () => director.next(),
    onPrev: () => director.prev(),
    onTogglePause: togglePause,
    onHome: (section) => openOverview(section),
    sound: () => (eff.livePhotos ? sound.on : null),
    music: () => music?.power.on ?? null,
    onToggleMusic: () => music?.power.toggle(),
    onToggleSound: () => sound.toggle(),
    onActivity: () => armPauseTimer(),
  });

  focus.setSound(false);
  music?.power.subscribe(() => nav.sync());
  sound.subscribe((on) => {
    makeRoom();
    live.soundChanged();
    focus.setSound(on);
    nav.sync();
  });

  // notifications: default badge unless the theme renders its own (decision 0013)
  let themeBadge = false;
  let badgeTheme: unknown = null;
  const pushNotifications = () => {
    const inst = runtime.instance;
    themeBadge = false;
    try {
      themeBadge = inst?.notifications?.(notes.state) === true;
    } catch (err) {
      console.error(err);
    }
    badgeTheme = inst;
    nav.setNotifications(notes.state, themeBadge);
  };
  notes.subscribe(pushNotifications);
  void notes.refresh(8);

  // tap a photo -> focus mode; tap empty wall (or the bottom edge band, where the bar lives: full-bleed
  // themes such as Kino may have no bare wall at all) -> show/hide the controls
  stage.themes.addEventListener("click", (e) => {
    if (focus.isOpen || overview.isOpen || nav.swallowsClick()) return;
    const target = e.target as Node;
    const box = stage.root.getBoundingClientRect();
    const band = Math.min(96, Math.max(48, box.height * 0.08));
    const hit = e.clientY > box.bottom - band ? null : director.current?.scene.photoElements().find((p) => p.el.contains(target));
    if (hit) {
      nav.hide(true);
      void focus.open(hit.photo, hit.el);
    } else nav.tap();
  });

  // Evening (decision 0019) dims photos and light paper only; on a light wall part of it also darkens the stage.
  const applyDim = () => {
    const { overlay, photo } = dimLayers(ctl.brightness(evening), runtime.currentId ? runtime.scheme : wanted);
    stage.dim.style.opacity = String(Math.round(overlay * 1000) / 1000);
    const changed = Math.abs(photo - photoDim) > 0.0005;
    photoDim = photo;
    stage.root.style.setProperty("--k-photo-dim", String(Math.round(photo * 1000) / 1000));
    if (photo < 0.9995) stage.root.dataset.dimmed = "";
    else delete stage.root.dataset.dimmed;
    if (evening) stage.root.dataset.evening = "";
    else delete stage.root.dataset.evening;
    if (changed) glHost?.refresh();
  };

  /** Re-resolve evening and appearance (clock, device scheme, HA scheme, settings changed). */
  const reEvaluate = () => {
    const ev = isEvening();
    const sc = ctl.wantedScheme();
    const eveningChanged = ev !== evening;
    const schemeChanged = sc !== wanted;
    // the evening theme takes over at the next chapter boundary (ThemeRuntime.select)
    evening = ev;
    if (eveningChanged && ev) sound.set(false); // a quiet evening starts quiet
    if (schemeChanged) {
      wanted = sc;
      // a theme with both variants switches at once; the next chapters may pick another theme
      if (runtime.applyScheme()) nav.placeBadge();
    }
    applyDim();
    if (eveningChanged || schemeChanged) settingsPage.refresh();
    return eveningChanged;
  };
  const onScheme = () => {
    ctl.systemDark = darkQuery ? darkQuery.matches : null;
    reEvaluate();
  };
  darkQuery?.addEventListener("change", onScheme);

  /** Frame defaults or device overrides changed: recompute this device's effective settings and apply them live. */
  const recompute = (replan = false) => {
    const prev = eff;
    eff = effectiveSettings(config.settings, dev?.device.overrides);
    effConfig = { ...config, settings: eff };
    settings.tempo = eff.tempo;
    settings.motion = eff.motion;
    settings.captions = eff.captions;
    stage.root.dataset.motion = eff.motion;
    director.updateSettings(eff);
    live.settingsChanged();
    nav.sync();
    const wasEvening = evening;
    reEvaluate();
    const themeChanged = prev.themeId !== eff.themeId || prev.evening.themeId !== eff.evening.themeId || prev.matchContent !== eff.matchContent;
    if (themeChanged || replan || (wasEvening !== evening && eff.evening.themeId)) director.replanAtNextScene();
    settingsPage.refresh();
    return themeChanged;
  };
  const applySettings = (s: FrameSettings) => {
    config = { ...config, settings: upgradeSettings(s) };
    return recompute();
  };

  // ---- this device's overrides: applied at once, saved to the server, cached locally (offline-safe)
  let saving = false;
  let saveAgain = false;
  let saveFailedShown = false;
  const persistDevice = () => {
    if (dev) saveDevice(config.frameId, dev);
  };
  const flushDevice = async (): Promise<void> => {
    if (!dev || !deviceId || (!dev.pending && !dev.pendingName)) return;
    if (saving) {
      saveAgain = true;
      return;
    }
    saving = true;
    const sent = { pending: dev.pending, pendingName: dev.pendingName ?? null };
    try {
      const saved = await o.api.updateDevice(deviceId, {
        ...(sent.pending ? { overrides: sent.pending } : {}),
        ...(sent.pendingName ? { name: sent.pendingName } : {}),
      });
      // keep changes made while this request was in flight
      const still = dev.pending === sent.pending && (dev.pendingName ?? null) === sent.pendingName;
      dev = still ? { device: saved, pending: null } : { ...dev, device: { ...dev.device, updatedAt: saved.updatedAt } };
      saveFailedShown = false;
      persistDevice();
      if (still) recompute();
    } catch {
      if (!saveFailedShown) toasts.show({ html: escapeHtml(t("settings.saveFailed")), durationMs: 5000 });
      saveFailedShown = true;
    } finally {
      saving = false;
      settingsPage.refresh();
    }
    if (saveAgain) {
      saveAgain = false;
      await flushDevice();
    }
  };
  const setOverrides = (patch: DeviceOverridesPatch) => {
    if (!dev) return;
    const themeBefore = eff.themeId;
    dev = {
      device: { ...dev.device, overrides: patchOverrides(dev.device.overrides, patch), updatedAt: new Date().toISOString() },
      pending: { ...(dev.pending ?? {}), ...patch },
      pendingName: dev.pendingName ?? null,
    };
    persistDevice();
    recompute();
    // a new theme shows at once (behind the settings page), not only after the current scene's hold
    if (eff.themeId !== themeBefore) director.next();
    void flushDevice();
  };
  const renameDevice = (name: string) => {
    if (!dev) return;
    dev = { ...dev, device: { ...dev.device, name, updatedAt: new Date().toISOString() }, pendingName: name, pending: dev.pending ?? null };
    persistDevice();
    settingsPage.refresh();
    void flushDevice();
  };
  const onDeviceEvent = (d: KioskDevice) => {
    if (!dev || d.id !== dev.device.id) return;
    if (dev.pending || dev.pendingName) {
      // ours win once they are saved; keep the server's other fields meanwhile
      dev = mergeDevice(d, dev) ?? dev;
    } else dev = { device: d, pending: null };
    persistDevice();
    recompute();
  };

  // per-device settings page (decision 0019): from the overview's gear; pauses the slideshow while open
  const settingsThemes = () =>
    Object.values(o.themes)
      .map((m) => m.manifest)
      .map((m) => ({ id: m.id, name: m.name, schemes: m.schemes?.length ? m.schemes : [m.tone], main: m.role === "main" }));
  const settingsPage = new SettingsHost({
    chrome: stage.chrome,
    root: stage.root,
    motion,
    themes: settingsThemes,
    defaults: () => config.settings,
    device: () => dev?.device ?? null,
    state: () => ({
      scheme: runtime.currentId ? runtime.scheme : wanted,
      evening,
      themeId: runtime.currentId,
      haEvening: ctl.eveningOverride,
      haTheme: ctl.forcedTheme,
      pending: !!(dev?.pending || dev?.pendingName),
      readOnly: !dev,
    }),
    onChange: setOverrides,
    onRename: renameDevice,
    onOpen: () => {
      director.pause("settings");
      toasts.suspend(true);
      nav.hide(true);
      nav.refresh();
    },
    onClose: () => {
      director.resume("settings");
      toasts.suspend(overview.isOpen || focus.isOpen);
      nav.refresh();
    },
    onActivity: () => overview.touch(),
    timeZones: timeZoneList,
    idleMs: o.overviewIdleMs,
  });
  const openSettings = () => {
    if (focus.isOpen) return;
    void settingsPage.open();
  };
  applyDim();
  onSchemeShown = () => {
    applyDim();
    settingsPage.refresh();
  };

  const control = (c: ControlCommand) => {
    switch (c.cmd) {
      case "next":
        if (!focus.isOpen && !overview.isOpen) director.next();
        break;
      case "show_new":
        if (focus.isOpen) void focus.close();
        if (overview.isOpen) void overview.close();
        director.showNew();
        break;
      case "evening":
        // the evening theme takes over at the next chapter boundary (ThemeRuntime.select)
        ctl.apply(c);
        reEvaluate();
        settingsPage.refresh();
        break;
      case "theme":
        ctl.apply(c);
        director.replanAtNextScene();
        settingsPage.refresh();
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
      case "device":
        onDeviceEvent(e.device);
        break;
      case "build":
        if (e.buildId && e.buildId !== config.buildId) (o.reload ?? (() => location.reload()))();
        break;
      case "notifications": {
        const newer = notes.onEvent(e.unread, e.latestSeq);
        if (overview.isOpen) void overview.notificationsChanged();
        else if (newer) void notes.refresh(8);
        break;
      }
      case "photos_hidden":
        // The requesting display handles its own response; all others act on the SSE event.
        applyHidden(e.assetIds.filter((id) => !hiding.has(id)));
        break;
    }
  };

  // SSE
  const stream = o.events === false ? null : o.api.events(handleEvent);

  // postMessage: HA dark mode from the dashboard's origin; unsaved settings from the admin preview.
  const haOrigins = config.haOrigins ?? [];
  const screenParent = !o.preview && typeof window !== "undefined" && window.parent !== window ? window.parent : null;
  const onMessage = (e: MessageEvent) => {
    const screenPaused = screenParent ? haScreenPausedMessage(e, screenParent, haOrigins) : null;
    if (screenPaused !== null) {
      // A screen wake must not undo this display's own pause (reason `user`), and vice versa.
      if (screenPaused) director.pause("screen");
      else director.resume("screen");
      return;
    }
    const scheme = haSchemeMessage(e, haOrigins);
    if (scheme) {
      // HA's dark mode drives both appearance and evening for whichever follows Home Assistant
      ctl.haScheme = scheme;
      reEvaluate();
      return;
    }
    if (!o.preview || e.origin !== location.origin || e.source !== window.parent) return;
    const m = e.data as Partial<PreviewMessage> | null;
    if (!m || m.type !== "immich-family-frame:preview") return;
    const was = evening;
    if (m.evening === null || typeof m.evening === "boolean") ctl.previewEvening = m.evening;
    if (m.scheme === null || m.scheme === "light" || m.scheme === "dark") ctl.previewScheme = m.scheme;
    if (m.settings && typeof m.settings === "object" && m.settings.evening) applySettings(m.settings);
    reEvaluate();
    if (was !== evening && eff.evening.themeId) director.replanAtNextScene();
  };
  if (typeof window !== "undefined") window.addEventListener("message", onMessage);
  // The parent's earlier posts may have landed before config finished loading.
  for (const origin of haOrigins) {
    screenParent?.postMessage({ type: "immich-family-frame:screen-pause-ready" }, origin);
  }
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
    live.resize();
    void director.resize(vp).then(() => {
      runtime.applyChromeVars();
      nav.placeBadge();
    });
    focus.layout();
  });
  ro.observe(stage.root);

  // evening schedule
  const eveningTimer = setInterval(() => {
    nav.placeBadge(); // the clock width changes over time
    reEvaluate();
  }, 30000);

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
          deviceId,
          scheme: runtime.currentId ? runtime.scheme : wanted,
        }),
      )
      .then(() => flushDevice())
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
      live.freeze(true);
    },
    unfreeze() {
      frozenAnims.forEach((a) => a.playState === "paused" && a.play());
      frozenAnims = [];
      fxHost?.setFrozen(false);
      glHost?.setFrozen(false);
      live.freeze(false);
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

  await previewSettled;
  director.start();
  nav.sync();

  return {
    get config() {
      return config;
    },
    director,
    focus,
    toasts,
    nav,
    overview,
    settingsPage,
    device: () => dev?.device ?? null,
    effective: () => eff,
    scheme: () => (runtime.currentId ? runtime.scheme : wanted),
    evening: () => evening,
    setOverrides,
    notifications: notes,
    togglePause,
    runtime,
    images,
    live,
    music,
    fps,
    handleEvent,
    debug,
    destroy() {
      director.stop();
      live.dispose();
      sound.dispose();
      music?.dispose();
      stream?.close();
      ro.disconnect();
      clearInterval(eveningTimer);
      darkQuery?.removeEventListener("change", onScheme);
      if (typeof window !== "undefined") window.removeEventListener("message", onMessage);
      if (statusTimer) clearInterval(statusTimer);
      if (pauseTimer) clearTimeout(pauseTimer);
      nav.dispose();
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
  // arrows and space belong to the engine's navigation (NavHost); only the dev toggle lives here
  window.addEventListener("keydown", (e) => {
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    if (e.key === "d") el.hidden = !el.hidden;
  });
  const lbl = el.querySelector(".k-dev-lbl")!;
  setInterval(() => {
    const c = director.current;
    lbl.textContent = c ? `${c.step.chapter.info.kind} · ${c.step.plan.kind} · ${c.step.index + 1}` : "";
  }, 500);
}
