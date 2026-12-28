import type { FramePhoto, MotionLevel } from "@frame/shared";
import type { SceneHandle } from "@frame/theme-api";
import type { PauseReason } from "./director.js";
import { adjustTiming } from "./motion.js";
import { LRU } from "./util.js";

/**
 * Live photos (decision 0022): a photo's short motion clip plays once, silently, over its own still. Opened in
 * focus mode it can also go back and forth, and has sound when this display's sound is on.
 *
 * Engine-owned. The clip is a <video> laid exactly over the photo's <img>, inside the same clipping box, so it
 * follows the print (tilt, page, pan) and is dimmed with it. The still never leaves: whatever goes wrong, taking
 * the video away leaves a complete picture. Only opacity (and the still's own transform) animates.
 */

/** The scene rests this long before the first clip (and after a pause, resize or page turn). */
export const SETTLE_MS = 700;
/** Between two clips in one scene. */
export const GAP_MS = 500;
export const FADE_IN_MS = 280;
export const FADE_OUT_MS = 420;
/** The still is back at least this long before the scene (or its print) moves on. */
export const MARGIN_MS = 600;
/** play() to first frame, roughly. */
const START_MS = 200;
/** A clip that has not ended this long after it should have (a stall) is faded out. Less than the margin. */
const STALL_MS = 400;
/** Length assumed before a clip's metadata is known: is it worth requesting now? */
const ASSUMED_S = 2.5;
/** Used when the file does not say (live photo clips last about 3 s). */
const UNKNOWN_S = 5;
/** Look again for photos that were not ready or out of sight (placeholder still up, pan, page turn). */
const RESCAN_MS = 1000;
/** Another live photo is waiting: do not let a slow download of the largest one hold it up for long. */
const WAIT_WITH_OTHERS_MS = 3000;
/** A slow connection may take many seconds; afterwards give up quietly. */
const WAIT_MAX_MS = 30000;
/** A clip that failed is asked for again after this long: Immich may have converted it in the meantime. */
export const RETRY_FAILED_MS = 6 * 3600_000;
/** Boomerang: frames kept of a clip (they are played from memory, as browsers cannot play a video backwards). */
const BOOMERANG_FPS = 18;
const BOOMERANG_FRAMES = 90;
const BOOMERANG_PX = 800;
/** Share of a print that must be on the stage. */
const VISIBLE_SHARE = 0.6;

/** Time a clip of `sec` seconds needs before the scene ends. */
export const needMs = (sec: number): number => sec * 1000 + START_MS + FADE_OUT_MS + MARGIN_MS;

/** Pause reasons that put something over the wall: its clip is removed rather than held. */
const COVERS: readonly PauseReason[] = ["focus", "overview", "settings"];
/** Focus mode itself pauses the slideshow, so only these hold the clip playing inside it. */
const FOCUS_HOLDS: readonly PauseReason[] = ["hidden", "screen"];

/** How an opened live photo is shown: its clip once, back and forth, or the still. */
export type LiveMode = "live" | "boomerang" | "still";
export const LIVE_MODES: readonly LiveMode[] = ["live", "boomerang", "still"];

/** What focus mode's selector shows. */
export interface FocusLiveState {
  /** The photo has a clip that can be played (the selector is shown). */
  available: boolean;
  /** Fetching the clip. */
  busy: boolean;
  playing: boolean;
  mode: LiveMode;
}

export interface LiveDeps {
  /** `livePhotos` in this device's effective settings. */
  enabled(): boolean;
  motion(): MotionLevel;
  /** Whether the wall may play clips (not with a GL theme: there are no photo elements to lie on). */
  wall(): boolean;
  /** Time left of the scene's hold (ms); Infinity when it does not end by itself. */
  holdLeft(): number;
  /** False while the server is out of reach: clips are not requested, and failures are not remembered. */
  online(): boolean;
  /** The active theme's `paper` selector (evening dim), to dim the clip when the still itself is dimmed. */
  paper(): string;
  /** The stage on screen. */
  bounds(): { left: number; top: number; right: number; bottom: number };
  onFocusState(s: FocusLiveState): void;
  createVideo?(): HTMLVideoElement;
  /** This display's sound is on. */
  sound(): boolean;
  /** The browser refused to play with sound. */
  onSoundRefused(): void;
  /** The mode chosen last on this display. */
  mode(): LiveMode;
}

interface ClipEvents {
  ready(c: Clip): void;
  shown(c: Clip): void;
  failed(c: Clip): void;
  /** The browser refused to play it with sound; it goes on muted. */
  refused(c: Clip): void;
  /** Over, one way or the other, and already released. Not called after kill(). */
  done(c: Clip): void;
}

/** One <video> from request to release. */
class Clip {
  readonly el: HTMLVideoElement;
  ready = false;
  started = false;
  visible = false;
  /** Goes back and forth until it is taken away. */
  boomerang = false;
  private frames: Array<{ at: number; c: HTMLCanvasElement }> = [];
  private raf = 0;
  private canvas: HTMLCanvasElement | null = null;
  /** Position in the back-and-forth (s from the last frame), and when it was last drawn. */
  private swing = { at: 0, t: 0 };
  private dead = false;
  private ending = false;
  private held = false;
  /** What happened while held, to be done on release. */
  private wantShow = false;
  private wantEnd = false;
  private off = new AbortController();
  private frame: number | null = null;
  private firstFrame: ReturnType<typeof setTimeout> | null = null;
  private stall: ReturnType<typeof setTimeout> | null = null;
  private fade: Animation | null = null;
  private mirrored: Animation[] = [];

  constructor(
    readonly photo: FramePhoto,
    readonly src: string,
    create: () => HTMLVideoElement,
    private level: () => MotionLevel,
    private on: ClipEvents,
  ) {
    const v = (this.el = create());
    v.muted = true;
    v.defaultMuted = true; // the attribute, which some browsers' autoplay rules look at
    v.playsInline = true;
    v.disablePictureInPicture = true;
    v.disableRemotePlayback = true;
    v.preload = "auto";
    v.tabIndex = -1;
    v.setAttribute("aria-hidden", "true");
    // one signal removes every listener on release
    const o = { signal: this.off.signal };
    v.addEventListener("canplaythrough", () => {
      if (this.ready) return;
      this.ready = true;
      this.on.ready(this);
    }, o);
    v.addEventListener("error", () => this.fail(), o);
    v.addEventListener("ended", () => this.ended(), o);
    // taking a playing video out of the document pauses it: the theme rebuilt or replaced the print
    v.addEventListener("pause", () => {
      if (this.started && !v.isConnected) this.finish();
    }, o);
    v.src = src;
    v.load();
  }

  /** Length in seconds. */
  get seconds(): number {
    const d = this.el.duration;
    return Number.isFinite(d) && d > 0 ? d : UNKNOWN_S;
  }

  /** Time until it has ended, without the fade (ms). */
  get leftMs(): number {
    return Math.max(0, this.seconds - this.el.currentTime) * 1000;
  }

  /** Lay the clip over `img` and play it; it shows once a frame is really there. */
  start(img: HTMLImageElement, place: (v: HTMLVideoElement, img: HTMLImageElement) => void): void {
    const v = this.el;
    this.started = true;
    place(v, img);
    v.style.opacity = "0";
    img.after(v);
    this.mirrored = mirrorTransforms(img, v);
    if (typeof v.requestVideoFrameCallback === "function") this.frame = v.requestVideoFrameCallback(() => this.show());
    v.addEventListener("playing", () => {
      if (this.visible || this.firstFrame) return;
      // no frame callback, or one that is throttled for a video that is still transparent
      this.firstFrame = setTimeout(() => this.show(), this.frame === null ? 0 : 250);
    }, { signal: this.off.signal });
    this.play();
    if (this.boomerang) this.raf = requestAnimationFrame(this.capture);
  }

  private play(): void {
    this.armStall();
    this.el.play()?.catch((err: unknown) => {
      // our own pause() or release interrupts a pending play(); that says nothing about the clip
      if (this.dead || this.held || (err as { name?: string } | null)?.name === "AbortError") return;
      if (!this.el.muted) {
        this.el.muted = true;
        this.on.refused(this);
        return this.play();
      }
      this.fail();
    });
  }

  mute(on: boolean): void {
    if (!this.dead) this.el.muted = on;
  }

  /** From the beginning again, also while it is fading out: the sound was just turned on. */
  restart(): void {
    if (this.dead || !this.started || this.held) return;
    this.el.currentTime = 0;
    if (this.ending) {
      this.ending = false;
      this.fadeTo(1, FADE_IN_MS);
    }
    this.play();
  }

  /** The first time through, keep its frames. */
  private capture = (): void => {
    this.raf = 0;
    if (this.dead || this.held || this.canvas) return;
    const v = this.el;
    const last = this.frames.at(-1);
    if (v.videoWidth && v.currentTime > 0 && this.frames.length < BOOMERANG_FRAMES && (!last || v.currentTime - last.at >= 1 / BOOMERANG_FPS)) {
      const c = document.createElement("canvas");
      const scale = Math.min(1, BOOMERANG_PX / Math.max(v.videoWidth, v.videoHeight));
      c.width = Math.round(v.videoWidth * scale);
      c.height = Math.round(v.videoHeight * scale);
      c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
      this.frames.push({ at: v.currentTime, c });
    }
    this.raf = requestAnimationFrame(this.capture);
  };

  private ended(): void {
    if (!this.boomerang || this.dead || !this.visible || this.frames.length < 4) return this.end();
    if (this.canvas) return;
    if (this.stall) clearTimeout(this.stall);
    const last = this.frames.at(-1)!.c;
    const c = (this.canvas = document.createElement("canvas"));
    c.width = last.width;
    c.height = last.height;
    c.className = this.el.className;
    c.getContext("2d")!.drawImage(last, 0, 0);
    this.el.after(c);
    this.swing = { at: 0, t: 0 };
    if (!this.held) this.raf = requestAnimationFrame(this.swingBack);
  }

  private swingBack = (now: number): void => {
    this.raf = 0;
    if (this.dead || this.held || !this.canvas) return;
    const s = this.swing;
    if (s.t) s.at += Math.min(100, now - s.t) / 1000;
    s.t = now;
    const first = this.frames[0]!.at, end = this.frames.at(-1)!.at, len = end - first;
    const p = s.at % (2 * len);
    const want = p < len ? end - p : first + (p - len);
    let best = this.frames[0]!;
    for (const f of this.frames) if (Math.abs(f.at - want) < Math.abs(best.at - want)) best = f;
    this.canvas.getContext("2d")!.drawImage(best.c, 0, 0);
    this.raf = requestAnimationFrame(this.swingBack);
  };

  private armStall(): void {
    if (this.stall) clearTimeout(this.stall);
    this.stall = setTimeout(() => this.ended(), this.leftMs + START_MS + STALL_MS);
  }

  private show(): void {
    if (this.dead || this.visible || this.ending) return;
    if (this.held) {
      this.wantShow = true;
      return;
    }
    this.visible = true;
    this.fadeTo(1, FADE_IN_MS);
    this.on.shown(this);
  }

  /** Back to the still. */
  end(): void {
    if (this.dead || this.ending) return;
    if (this.held) {
      this.wantEnd = true;
      return;
    }
    this.ending = true;
    if (this.stall) clearTimeout(this.stall);
    if (!this.visible) return this.finish();
    this.fadeTo(0, FADE_OUT_MS, () => this.finish());
  }

  private fail(): void {
    if (this.dead) return;
    this.on.failed(this);
    if (this.visible) this.end();
    else this.finish();
  }

  private finish(): void {
    if (this.dead) return;
    this.kill();
    this.on.done(this);
  }

  /** Hold (slideshow paused, page hidden) or go on. */
  hold(on: boolean): void {
    if (this.held === on || this.dead) return;
    this.held = on;
    if (!this.started) return;
    for (const a of [this.fade, ...this.mirrored]) {
      if (on && a?.playState === "running") a.pause();
      else if (!on && a?.playState === "paused") a.play();
    }
    if (on) {
      if (this.stall) clearTimeout(this.stall);
      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.el.pause();
      return;
    }
    if (this.canvas) {
      this.swing.t = 0;
      this.raf = requestAnimationFrame(this.swingBack);
      return;
    }
    if (this.boomerang) this.raf = requestAnimationFrame(this.capture);
    if (this.wantShow) this.show();
    if (this.wantEnd) this.end();
    else if (!this.ending) this.play();
  }

  private fadeTo(to: 0 | 1, ms: number, then?: () => void): void {
    const from = this.fade ? Number(getComputedStyle(this.el).opacity) : 1 - to;
    this.fade?.cancel();
    this.el.style.opacity = String(to);
    const a = this.el.animate([{ opacity: from }, { opacity: to }], adjustTiming(this.level(), { duration: ms, easing: "ease-in-out", essential: true }));
    this.fade = a;
    a.onfinish = () => {
      if (this.fade === a) this.fade = null;
      then?.();
    };
  }

  /** Stop at once and give the decoder back. Safe to call twice. */
  kill(): void {
    if (this.dead) return;
    this.dead = true;
    this.off.abort();
    if (this.frame !== null) this.el.cancelVideoFrameCallback?.(this.frame);
    if (this.firstFrame) clearTimeout(this.firstFrame);
    if (this.stall) clearTimeout(this.stall);
    this.fade?.cancel();
    for (const a of this.mirrored) a.cancel();
    this.mirrored = [];
    if (this.raf) cancelAnimationFrame(this.raf);
    this.canvas?.remove();
    this.frames = [];
    this.el.pause();
    // without load() the browser keeps the decoder and the download
    this.el.removeAttribute("src");
    this.el.load();
    this.el.remove();
  }
}

/** Copy the still's transform animations (Galleriveggen's slow zoom) so the clip moves in step with it. */
function mirrorTransforms(img: HTMLElement, v: HTMLElement): Animation[] {
  const out: Animation[] = [];
  for (const a of img.getAnimations?.() ?? []) {
    const effect = a.effect as KeyframeEffect | null;
    const frames = effect?.getKeyframes?.() ?? [];
    if (!effect || !frames.some((k) => "transform" in k)) continue;
    const b = v.animate(frames as Keyframe[], effect.getTiming());
    if (a.playState === "running" && a.startTime !== null) b.startTime = a.startTime;
    else {
      b.currentTime = a.currentTime;
      if (a.playState === "paused") b.pause();
    }
    out.push(b);
  }
  return out;
}

/** Position `v` over the pixels `img` paints. Both share the clipping box, so nothing else needs to match. */
export function placeOver(v: HTMLVideoElement, img: HTMLImageElement, paper: string): void {
  const cs = getComputedStyle(img);
  const abs = cs.position === "absolute";
  let x = abs ? parseFloat(cs.left) || 0 : img.offsetLeft;
  let y = abs ? parseFloat(cs.top) || 0 : img.offsetTop;
  let w = parseFloat(cs.width) || img.offsetWidth;
  let h = parseFloat(cs.height) || img.offsetHeight;
  if (cs.objectFit === "contain" && img.naturalWidth && img.naturalHeight) {
    // the clip's shape can differ a little from the still's: fill the still's pixels, never letterbox
    const s = Math.min(w / img.naturalWidth, h / img.naturalHeight);
    x += (w - img.naturalWidth * s) / 2;
    y += (h - img.naturalHeight * s) / 2;
    w = img.naturalWidth * s;
    h = img.naturalHeight * s;
  }
  v.className = "k-live";
  Object.assign(v.style, {
    left: `${x}px`,
    top: `${y}px`,
    width: `${w}px`,
    height: `${h}px`,
    objectPosition: cs.objectPosition,
    borderRadius: cs.borderRadius,
    transform: cs.transform,
    transformOrigin: cs.transformOrigin,
  });
  // evening dim: usually on the print around both. A theme that dims the <img> itself needs it on the clip too.
  if (img.matches(paper)) v.classList.add("k-live-paper");
  else if (cs.filter !== "none") v.style.filter = cs.filter;
}

/** The <img> that shows the photo in a theme's photo element, or null while a placeholder is up. */
export function stillOf(el: HTMLElement, photo: FramePhoto): HTMLImageElement | null {
  const first = el.querySelector("img");
  if (!first) return null;
  // the preview fades in as a sibling over its placeholder; an <img> elsewhere is another face (a print's back)
  const imgs = [...el.querySelectorAll("img")].filter((i) => i.parentElement === first.parentElement);
  const img = imgs[imgs.length - 1]!;
  const src = img.getAttribute("src") ?? "";
  return (src === photo.src || img.src === photo.src || img.src.endsWith(photo.src)) && img.complete ? img : null;
}

interface Wall {
  scene: SceneHandle;
  /** Photos played, skipped or cut short in this scene: each gets one chance. */
  seen: Set<string>;
}

interface Focus {
  photo: FramePhoto;
  img: HTMLImageElement;
  /** The print has landed; it does not play while flying. */
  landed: boolean;
}

export class LiveHost {
  private wall: Wall | null = null;
  private focus: Focus | null = null;
  /** The clip being fetched or played: the only one that is ever in the document. */
  private clip: Clip | null = null;
  /** At most one more, fetched outside the document while `clip` plays. */
  private ahead: Clip | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private wait: ReturnType<typeof setTimeout> | null = null;
  private limit: ReturnType<typeof setTimeout> | null = null;
  private reasons: readonly PauseReason[] = [];
  private frozen = false;
  private was = false;
  /** Clips that failed, and when (bounded; the kiosk runs for weeks). */
  private failed = new LRU<string, number>(500);
  private lengths = new LRU<string, number>(300);
  /** For the harness and tests: every created clip must end up released. */
  readonly stats = { created: 0, /** Clips that came to their own end (played or failed). */ finished: [] as string[] };

  constructor(private d: LiveDeps) {
    this.was = d.enabled();
  }

  // ---------------------------------------------------------------- wall
  /** A scene has entered. */
  enter(scene: SceneHandle): void {
    this.leave();
    this.wall = { scene, seen: new Set() };
    this.schedule(SETTLE_MS);
  }

  /** The scene is on its way out (or gone). */
  leave(): void {
    this.dropWallClip();
    this.wall = null;
    // a scene can change under focus mode (another photo was hidden); the clip there goes on
    if (!this.focus) this.clearTimers();
  }

  /** The layout is about to change: the clip would sit in the wrong place. */
  resize(): void {
    if (this.focus) this.dropFocusClip();
    else this.dropWallClip();
    this.schedule(SETTLE_MS);
  }

  /** Photos hidden from the frame. */
  forget(ids: readonly string[]): void {
    for (const id of ids) this.wall?.seen.add(id);
    if (!this.focus && this.clip && ids.includes(this.clip.photo.id)) {
      this.dropWallClip();
      this.schedule(GAP_MS);
    }
    if (this.ahead && ids.includes(this.ahead.photo.id)) this.dropAhead();
  }

  /** `livePhotos` may have changed. Motion is a separate choice: it only decides how the clip fades. */
  settingsChanged(): void {
    const enabled = this.d.enabled();
    if (enabled === this.was) return;
    this.was = enabled;
    if (!enabled) {
      if (this.focus) this.dropFocusClip();
      else this.dropWallClip();
    }
    this.emitFocus();
    this.schedule(SETTLE_MS);
  }

  /** Why the slideshow holds now (every change). */
  setPauses(reasons: readonly PauseReason[]): void {
    this.reasons = [...reasons];
    this.sync();
  }

  /** Harness: hold everything for a still. */
  freeze(on: boolean): void {
    this.frozen = on;
    this.sync();
  }

  private get held(): boolean {
    if (this.frozen) return true;
    return this.focus ? this.reasons.some((r) => FOCUS_HOLDS.includes(r)) : this.reasons.length > 0;
  }

  private sync(): void {
    if (!this.focus && this.reasons.some((r) => COVERS.includes(r))) this.dropWallClip();
    this.clip?.hold(this.held);
    if (this.held) return this.clearTimers();
    if (this.clip?.started) return this.armLimit();
    if (this.clip?.ready) this.begin();
    else if (this.clip) this.armWait();
    else this.schedule(SETTLE_MS);
  }

  private get wallOn(): boolean {
    return !!this.wall && !this.focus && !this.held && this.d.enabled() && this.d.wall() && this.d.online();
  }

  private schedule(ms: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    // no timers at all on a wall without live photos
    if (!this.wallOn || !this.wall!.scene.plan.photos.some((p) => this.playable(p))) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.tick();
    }, ms);
  }

  private clearTimers(): void {
    if (this.timer) clearTimeout(this.timer);
    if (this.wait) clearTimeout(this.wait);
    if (this.limit) clearTimeout(this.limit);
    this.timer = this.wait = this.limit = null;
  }

  private hasFailed(src: string): boolean {
    const at = this.failed.peek(src);
    return at !== undefined && Date.now() - at < RETRY_FAILED_MS;
  }

  private playable(p: FramePhoto): boolean {
    return !!p.motion?.src && !this.wall?.seen.has(p.id) && !this.hasFailed(p.motion.src);
  }

  /** Live photos on show that have not had their turn, largest first. */
  private candidates(): Array<{ photo: FramePhoto; img: HTMLImageElement; area: number }> {
    const b = this.d.bounds();
    const out: Array<{ photo: FramePhoto; img: HTMLImageElement; area: number }> = [];
    for (const { photo, el } of this.wall?.scene.photoElements() ?? []) {
      if (!this.playable(photo) || !el.isConnected) continue;
      const img = stillOf(el, photo);
      if (!img) continue;
      const r = img.getBoundingClientRect();
      const w = Math.min(r.right, b.right) - Math.max(r.left, b.left);
      const h = Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top);
      if (w <= 0 || h <= 0 || w * h < r.width * r.height * VISIBLE_SHARE) continue;
      // layout size: a tilted print's bounding box is larger than the print
      out.push({ photo, img, area: img.offsetWidth * img.offsetHeight });
    }
    return out.sort((a, b) => b.area - a.area);
  }

  /** Time a clip has: until the scene ends, or until the theme moves its prints. */
  private room(): { ms: number; hold: number; after: number | null } {
    const hold = this.d.holdLeft();
    const move = this.wall?.scene.nextMove?.() ?? null;
    return { ms: Math.min(hold, move ? move.inMs : Infinity), hold, after: move ? Math.max(0, move.inMs + move.lastsMs) : null };
  }

  private secondsOf(p: FramePhoto): number {
    return this.lengths.get(p.motion!.src) ?? ASSUMED_S;
  }

  private tick(): void {
    if (!this.wallOn || this.clip) return;
    const room = this.room();
    const next = this.candidates().find((c) => needMs(this.secondsOf(c.photo)) <= room.ms);
    if (next) {
      const ahead = this.ahead?.photo.id === next.photo.id ? this.ahead : null;
      if (!ahead) this.dropAhead();
      this.ahead = null;
      this.clip = ahead ?? this.create(next.photo);
      if (this.clip.ready) this.begin();
      else this.armWait();
      return;
    }
    if (room.after !== null) this.schedule(room.after + SETTLE_MS);
    else if (room.hold >= needMs(ASSUMED_S)) this.schedule(RESCAN_MS);
  }

  private create(photo: FramePhoto): Clip {
    this.stats.created++;
    return new Clip(photo, photo.motion!.src, this.d.createVideo ?? (() => document.createElement("video")), this.d.motion, {
      ready: (c) => {
        this.lengths.set(c.src, c.seconds);
        if (c === this.clip && !this.held) this.begin();
      },
      shown: (c) => {
        if (c !== this.clip) return;
        this.emitFocus();
        this.fetchAhead();
      },
      refused: () => this.d.onSoundRefused(),
      failed: (c) => {
        // an outage says nothing about the clip
        if (this.d.online()) this.failed.set(c.src, Date.now());
      },
      done: (c) => {
        if (c === this.ahead) this.ahead = null;
        if (c !== this.clip) return;
        this.clip = null;
        if (this.wait) clearTimeout(this.wait);
        if (this.limit) clearTimeout(this.limit);
        this.wait = this.limit = null;
        this.stats.finished.push(c.photo.id);
        if (this.stats.finished.length > 50) this.stats.finished.shift();
        if (this.focus) return this.emitFocus();
        this.wall?.seen.add(c.photo.id);
        this.schedule(GAP_MS);
      },
    });
  }

  /** Give a clip that is still loading a bounded time. */
  private armWait(): void {
    if (this.wait) clearTimeout(this.wait);
    const others = !this.focus && this.candidates().length > 1;
    const room = this.focus ? Infinity : this.room().ms - needMs(1);
    this.wait = setTimeout(() => {
      this.wait = null;
      if (this.focus) return this.dropFocusClip();
      this.dropWallClip();
      this.schedule(0);
    }, Math.max(0, Math.min(room, others ? WAIT_WITH_OTHERS_MS : WAIT_MAX_MS)));
  }

  /** The clip has loaded: play it if there is still time and the photo is still there. */
  private begin(): void {
    const c = this.clip;
    if (!c || c.started || !c.ready) return;
    if (this.focus) {
      if (!this.focus.landed) return;
      this.clearTimers();
      c.boomerang = this.d.mode() === "boomerang";
      c.mute(c.boomerang || !this.d.sound());
      c.start(this.focus.img, (v) => (v.className = "k-live k-live-focus"));
      return;
    }
    this.clearTimers();
    const room = this.room();
    const need = needMs(c.seconds);
    const img = this.candidates().find((x) => x.photo.id === c.photo.id)?.img;
    if (img && need <= room.ms) {
      c.start(img, (v, i) => placeOver(v, i, this.d.paper()));
      return this.armLimit();
    }
    if (img && room.after !== null && room.after + SETTLE_MS + need <= room.hold) {
      // no time before the print moves, but there is afterwards: keep it
      this.dropAhead();
      this.ahead = c;
      this.clip = null;
      return this.schedule(room.after + SETTLE_MS);
    }
    this.dropWallClip();
    this.schedule(GAP_MS);
  }

  /** On a device too slow to keep time, the clip is cut rather than carried along when its print moves. */
  private armLimit(): void {
    if (this.limit) clearTimeout(this.limit);
    this.limit = null;
    const ms = this.focus ? Infinity : this.room().ms;
    if (!Number.isFinite(ms)) return;
    this.limit = setTimeout(() => {
      this.limit = null;
      this.dropWallClip();
      this.schedule(SETTLE_MS);
    }, Math.max(0, ms - 100));
  }

  /** While one clip plays, fetch the next one if its turn will come. */
  private fetchAhead(): void {
    const c = this.clip;
    if (!c || this.ahead || !this.wallOn) return;
    const left = this.room().ms - c.leftMs - FADE_OUT_MS - GAP_MS;
    const next = this.candidates().find((x) => x.photo.id !== c.photo.id && needMs(this.secondsOf(x.photo)) <= left);
    if (next) this.ahead = this.create(next.photo);
  }

  private dropAhead(): void {
    this.ahead?.kill();
    this.ahead = null;
  }

  private dropWallClip(): void {
    this.dropAhead();
    if (this.focus || !this.clip) return;
    this.wall?.seen.add(this.clip.photo.id);
    this.clip.kill();
    this.clip = null;
  }

  // ---------------------------------------------------------------- focus mode
  /** Whether focus mode offers the clip of this photo. */
  offered(p: FramePhoto): boolean {
    return this.d.enabled() && !!p.motion?.src && !this.hasFailed(p.motion.src);
  }

  /** Focus mode opens on `photo`: fetch the clip while the print flies in. */
  focusOpen(photo: FramePhoto, img: HTMLImageElement): void {
    this.dropWallClip();
    this.clearTimers();
    // seen up close: no need to play it again on the wall afterwards
    this.wall?.seen.add(photo.id);
    this.focus = { photo, img, landed: false };
    if (this.d.online() && this.d.mode() !== "still") this.focusPlay();
    this.emitFocus();
  }

  focusLanded(): void {
    if (!this.focus) return;
    this.focus.landed = true;
    this.emitFocus();
    if (!this.held) this.begin();
  }

  /** A mode was chosen (`mode()` already says so). «Levande» chosen again plays it again. */
  modeChanged(): void {
    if (!this.focus) return;
    this.dropFocusClip();
    if (this.d.mode() !== "still") this.focusPlay();
  }

  /** This display's sound went on or off. On, the clip starts over: most of it has usually gone by then. */
  soundChanged(): void {
    if (!this.focus || this.d.mode() !== "live") return;
    const on = this.d.sound();
    this.clip?.mute(!on);
    if (!on) return;
    if (this.clip) this.clip.restart();
    else this.focusPlay();
  }

  private focusPlay(): void {
    if (!this.focus || this.clip || !this.offered(this.focus.photo)) return;
    this.clip = this.create(this.focus.photo);
    if (!this.held) this.armWait();
    this.emitFocus();
  }

  focusClose(): void {
    if (!this.focus) return;
    this.clip?.kill();
    this.clip = null;
    this.focus = null;
    this.clearTimers();
    this.emitFocus();
  }

  private dropFocusClip(): void {
    this.clip?.kill();
    this.clip = null;
    this.clearTimers();
    this.emitFocus();
  }

  private emitFocus(): void {
    const f = this.focus;
    this.d.onFocusState({ available: !!f?.landed && this.offered(f.photo), busy: !!f && !!this.clip && !this.clip.visible, playing: !!f && !!this.clip?.visible, mode: this.d.mode() });
  }

  // ----------------------------------------------------------------
  /** For the harness and tests. */
  state() {
    const c = this.clip;
    return {
      photo: c?.photo.id ?? null,
      ready: !!c?.ready,
      started: !!c?.started,
      visible: !!c?.visible,
      time: c?.el.currentTime ?? 0,
      ahead: this.ahead?.photo.id ?? null,
      seen: [...(this.wall?.seen ?? [])],
      muted: c ? c.el.muted : true,
      waiting: this.timer !== null || this.wait !== null,
    };
  }

  dispose(): void {
    this.focusClose();
    this.leave();
  }
}
