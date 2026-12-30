import type { Chapter, FramePhoto, FrameSettings, KioskConfig, Tempo } from "@frame/shared";
import type { SceneHandle, ScenePlan, ThemeInstance, Viewport } from "@frame/theme-api";
import { ApiError, type KioskApi } from "../api.js";

/** Base hold per scene at dwell weight 1 (ms). */
export const TEMPO_MS: Record<Tempo, number> = { roleg: 13000, normal: 9000, livleg: 6000 };

/**
 * Why the slideshow holds. All reasons are local to this display: `user` is its own pause button (decision
 * 0012), `screen` the embedding HA dashboard's screen pause; neither clears the other.
 */
export type PauseReason = "user" | "focus" | "hidden" | "overview" | "screen" | "settings";

/** Scenes kept for `prev()` (plans, not DOM). */
export const BACK_HISTORY = 24;
export type DirectorState = "loading" | "playing" | "empty" | "offline" | "unknown_frame";

/** What the director needs from the theme layer. Implemented by ThemeRuntime; mocked in tests. */
export interface ThemeHost {
  readonly currentId: string | null;
  readonly instance: ThemeInstance | null;
  /** Element whose animations pause with the director (theme layer). */
  readonly animationRoot: Element | null;
  /** Which theme should play this chapter (always returns an installed theme id). */
  select(chapter: Chapter): string;
  /** Exit the current scene (if any), dispose the current theme and activate `id`. */
  switchTo(id: string, scene: SceneHandle | null, signal: AbortSignal): Promise<ThemeInstance>;
  /** Decode photos; resolves when done or after `budgetMs` (default ~10 s). */
  preload(photos: FramePhoto[], budgetMs?: number): Promise<void>;
}

export interface Step {
  chapter: Chapter;
  plan: ScenePlan;
  index: number;
  chapterStart: boolean;
  themeId: string;
}

export interface DirectorOptions {
  api: Pick<KioskApi, "programme" | "shown">;
  host: ThemeHost;
  config: KioskConfig;
  /** false = never advance by itself (harness / tests drive it with next()). */
  autoplay?: boolean;
  now?: () => number;
  /** Wall clock for /shown timestamps. */
  wallClock?: () => Date;
  onState?: (s: DirectorState) => void;
  onEntered?: (step: Step, scene: SceneHandle) => void;
  onTransition?: (running: boolean) => void;
  /** Paused state changed (any reason): the GL backend stops its rAF while paused. */
  onPause?: (paused: boolean) => void;
  /** The set of pause reasons changed (live photos treat them differently). */
  onPauseReasons?: (reasons: PauseReason[]) => void;
  /** The current scene is about to be replaced, or was told to: whatever plays on it must stop. May repeat. */
  onLeave?: () => void;
  pageSize?: number;
  /** Chapters kept for offline replay. */
  historySize?: number;
  retryMs?: number;
  /** Max wait for previews before the very first scene when thumbhash placeholders exist (ms). */
  firstSceneBudgetMs?: number;
  /** Multiplier on every hold (evening mode slows the wall a little, decision 0019). Default 1. */
  dwellScale?: () => number;
}

export class Director {
  readonly opts: DirectorOptions;
  settings: FrameSettings;
  private chapters: Chapter[] = [];
  private history: Chapter[] = [];
  private steps: Step[] = [];
  private lastChapterId: string | null = null;
  private fetching: Promise<void> | null = null;
  private stopped = true;
  private pauses = new Set<PauseReason>();
  private state: DirectorState = "loading";
  private hint: string | undefined;
  private wantNew = false;
  /** next() was requested: advance one scene even if paused, and skip the coming dwell. */
  private advanceOnce = false;
  private replayIdx = 0;
  private retryAt = 0;
  /** When the queued chapters stop being right (`ProgrammePage.until`), ms since the epoch. */
  private until = Infinity;
  private everShown = false;
  /** Scenes shown before the current one, oldest first (bounded): what prev() walks back through. */
  private past: Step[] = [];
  private hiddenSteps = new WeakSet<Step>();
  /** The step prev() queued: when it enters, the scene it replaces is not pushed onto `past`. */
  private backTarget: Step | null = null;
  /** Between taking a step off the queue and committing it as `current` (preload + transition). */
  private showing = false;

  current: { step: Step; scene: SceneHandle } | null = null;
  transitioning = false;
  private transitionAbort: AbortController | null = null;
  private transitionDone: Promise<void> = Promise.resolve();

  // dwell bookkeeping
  private dwellResolve: (() => void) | null = null;
  private dwellTimer: ReturnType<typeof setTimeout> | null = null;
  private dwellRemaining = 0;
  private dwellStarted = 0;
  private resumeWaiters: Array<() => void> = [];
  private enteredWaiters: Array<() => void> = [];

  constructor(opts: DirectorOptions) {
    this.opts = opts;
    this.settings = opts.config.settings;
  }

  private now(): number {
    return (this.opts.now ?? (() => performance.now()))();
  }

  get paused(): boolean {
    return this.pauses.size > 0;
  }
  get pauseReasons(): PauseReason[] {
    return [...this.pauses];
  }
  get status(): DirectorState {
    return this.state;
  }

  private setState(s: DirectorState) {
    if (this.state === s) return;
    this.state = s;
    this.opts.onState?.(s);
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
    this.skipDwell();
    this.resumeWaiters.splice(0).forEach((r) => r());
  }

  // ---------------------------------------------------------------- control
  pause(reason: PauseReason): void {
    if (this.pauses.has(reason)) return;
    const was = this.paused;
    this.pauses.add(reason);
    if (!was) this.applyPause(true);
    this.opts.onPauseReasons?.(this.pauseReasons);
  }

  resume(reason: PauseReason): void {
    if (!this.pauses.delete(reason)) return;
    if (!this.paused) {
      this.applyPause(false);
      this.resumeWaiters.splice(0).forEach((r) => r());
    }
    this.opts.onPauseReasons?.(this.pauseReasons);
  }

  private applyPause(p: boolean) {
    this.opts.onPause?.(p);
    const root = this.opts.host.animationRoot;
    if (root) {
      for (const a of root.getAnimations({ subtree: true })) {
        try {
          if (p && a.playState === "running") a.pause();
          else if (!p && a.playState === "paused") a.play();
        } catch {
          /* ignore */
        }
      }
    }
    // dwell timer
    if (p && this.dwellTimer) {
      clearTimeout(this.dwellTimer);
      this.dwellTimer = null;
      this.dwellRemaining = Math.max(0, this.dwellRemaining - (this.now() - this.dwellStarted));
    } else if (!p && this.dwellResolve && !this.dwellTimer && this.opts.autoplay !== false) {
      this.armDwell();
    }
  }

  /** Skip to the next scene. During a transition, jumps the transition to its end first. */
  next(hint?: string): void {
    this.hint = hint;
    this.advanceOnce = true;
    this.opts.onLeave?.();
    if (this.transitioning) this.transitionAbort?.abort();
    this.skipDwell();
    // a "next" while paused advances one scene but stays paused
    this.resumeWaiters.splice(0).forEach((r) => r());
  }

  /** True when prev() has a scene to return to. */
  get canGoBack(): boolean {
    return this.past.length > 0;
  }

  /**
   * Go back one scene (decision 0012): re-enter the last shown scene and put the current one back at the
   * head of the queue, so next() returns to it. While a scene is being prepared or entered, the request
   * waits for it to land first. Returns false when there is no history.
   */
  prev(hint?: string): boolean {
    if (!this.past.length) return false;
    if (this.showing) {
      if (this.transitioning) this.transitionAbort?.abort();
      void new Promise<void>((r) => this.enteredWaiters.push(r)).then(() => this.prev(hint));
      return true;
    }
    const back = this.past.pop()!;
    if (this.current) this.steps.unshift(this.current.step);
    this.steps.unshift(back);
    this.backTarget = back;
    this.next(hint);
    return true;
  }

  /** prev() and wait until that scene has fully entered (harness, tests). */
  back(hint?: string): Promise<void> {
    if (!this.canGoBack) return Promise.resolve();
    const p = new Promise<void>((r) => this.enteredWaiters.push(r));
    this.prev(hint);
    return p;
  }

  /** next() and wait until the following scene has fully entered (harness). */
  advance(hint?: string): Promise<void> {
    const p = new Promise<void>((r) => this.enteredWaiters.push(r));
    this.next(hint);
    return p;
  }

  /** Wait for the first/next scene entry without skipping. */
  whenEntered(): Promise<void> {
    if (this.current && !this.transitioning) return Promise.resolve();
    return new Promise<void>((r) => this.enteredWaiters.push(r));
  }

  /** Cut the running transition short and wait until it has settled. */
  async settle(): Promise<void> {
    if (this.transitioning) this.transitionAbort?.abort();
    await this.transitionDone;
  }

  /** Jump to the newest "new" chapter as soon as possible (HA `show_new`, or new_photos). */
  showNew(): void {
    this.wantNew = true;
    this.chapters = [];
    this.steps = [];
    this.lastChapterId = null;
    this.next();
  }

  /**
   * Hidden photos: drop them from queued chapters, planned scenes and the offline replay history; skip
   * the current scene if it shows one. Returns whether the current scene was affected.
   */
  dropAssets(ids: Iterable<string>): boolean {
    const gone = new Set(ids);
    if (!gone.size) return false;
    const keep = (c: Chapter): Chapter => ({ ...c, photos: c.photos.filter((p) => !gone.has(p.id)) });
    const affected = (s: Step) => s.plan.photos.some((p) => gone.has(p.id));
    if (this.steps.some(affected)) this.replanAtNextScene();
    this.past = this.past.filter((step) => !affected(step));
    if (this.backTarget && affected(this.backTarget)) this.backTarget = null;
    this.chapters = this.chapters.map(keep).filter((c) => c.photos.length > 0);
    this.history = this.history.map(keep).filter((c) => c.photos.length > 0);
    const onScreen = this.visibleAssetIds().some((id) => gone.has(id));
    if (onScreen) {
      if (this.current) this.hiddenSteps.add(this.current.step);
      this.next();
    }
    return onScreen;
  }

  updateSettings(s: FrameSettings): void {
    this.settings = s;
  }

  /** Drop queued plans so the next scene is re-planned (e.g. theme changed). */
  replanAtNextScene(): void {
    const first = this.steps[0];
    if (first) {
      // put the remaining photos of the chapter back as a chapter so the new theme can plan them
      const rest = this.steps.filter((s) => s.chapter.id === first.chapter.id).flatMap((s) => s.plan.photos);
      const seen = new Set<string>();
      const photos = rest.filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)));
      this.chapters.unshift({ ...first.chapter, photos });
    }
    this.steps = [];
  }

  // ---------------------------------------------------------------- loop
  private async loop(): Promise<void> {
    while (!this.stopped) {
      if (this.paused && this.current && !this.advanceOnce) await this.waitResume();
      if (this.stopped) break;
      this.advanceOnce = false;
      let step: Step | null = null;
      try {
        step = await this.nextStep();
      } catch (err) {
        console.error("[director] planning failed", err);
      }
      if (this.stopped) break;
      if (!step) {
        if (this.state === "unknown_frame") return;
        await this.sleepUntilNudged(this.opts.retryMs ?? 60000);
        continue;
      }
      // a scene from history can belong to a theme that is no longer active (prev() across a theme change)
      const host = this.opts.host;
      if (host.currentId !== step.themeId) {
        this.showing = true;
        try {
          await this.settle();
          this.opts.onLeave?.();
          await host.switchTo(step.themeId, this.current?.scene ?? null, new AbortController().signal);
          this.current = null;
        } catch (err) {
          console.error("[director] theme switch failed", err);
        } finally {
          this.showing = false;
        }
        if (this.stopped) break;
      }
      await this.show(step);
      if (this.stopped) break;
      await this.dwell(step);
    }
  }

  private waitResume(): Promise<void> {
    return new Promise<void>((r) => this.resumeWaiters.push(r));
  }

  private sleepUntilNudged(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const t = setTimeout(done, ms);
      this.dwellResolve = done;
      function done() {
        clearTimeout(t);
        resolve();
      }
    }).then(() => {
      this.dwellResolve = null;
    });
  }

  /** The queued chapters are past their time (`ProgrammePage.until`). */
  private get expired(): boolean {
    return (this.opts.wallClock?.() ?? new Date()).getTime() >= this.until;
  }

  private async fetchMore(): Promise<void> {
    if (this.fetching) return this.fetching;
    if (!this.wantNew && this.now() < this.retryAt) return;
    this.fetching = (async () => {
      try {
        let page = await this.opts.api.programme(this.lastChapterId, this.opts.pageSize ?? 4);
        if (!page.offline && !page.empty && page.chapters.length === 0 && this.lastChapterId) {
          page = await this.opts.api.programme(null, this.opts.pageSize ?? 4);
        }
        // show_new raced an in-flight continuation fetch: that page cannot hold the new chapter (the
        // server paces `new` after a cursor), so ask again from the start, where it is featured first.
        if (!page.offline && this.wantNew && !page.empty && !page.chapters.some((c) => c.info.kind === "new")) {
          this.chapters = [];
          this.steps = [];
          this.lastChapterId = null;
          page = await this.opts.api.programme(null, this.opts.pageSize ?? 4);
        }
        if (page.offline) {
          if (this.state !== "offline") this.replayIdx = 0;
          this.history = page.chapters.filter(c => c.photos.length).slice(-(this.opts.historySize ?? 6));
          this.chapters = [];
          this.wantNew = false;
          this.retryAt = this.now() + (this.opts.retryMs ?? 30_000);
          this.setState("offline");
          return;
        }
        this.retryAt = 0;
        if (this.expired) {
          // prefetched just after the hour: what was queued before it must not play first
          this.chapters = [];
          this.steps = [];
        }
        this.until = page.until ? Date.parse(page.until) : Infinity;
        if (page.empty) {
          this.setState("empty");
          return;
        }
        let chapters = page.chapters.filter((c) => c.photos.length > 0);
        if (this.wantNew) {
          const idx = chapters.findIndex((c) => c.info.kind === "new");
          if (idx > 0) chapters = [chapters[idx]!, ...chapters.slice(0, idx), ...chapters.slice(idx + 1)];
          this.wantNew = false;
        }
        const queued = new Set(this.chapters.map((c) => c.id));
        for (const c of chapters) if (!queued.has(c.id)) this.chapters.push(c);
        const last = page.chapters[page.chapters.length - 1];
        if (last) this.lastChapterId = last.id;
        if (this.state !== "playing" && this.current) this.setState("playing");
      } catch (err) {
        if (err instanceof ApiError && err.unknownFrame) {
          this.setState("unknown_frame");
          this.stopped = true;
        } else {
          this.setState("offline");
        }
      } finally {
        this.fetching = null;
      }
    })();
    return this.fetching;
  }

  private async nextChapter(): Promise<Chapter | null> {
    if (this.chapters.length < 2) {
      const p = this.fetchMore();
      if (this.chapters.length === 0) await p;
    }
    const c = this.chapters.shift();
    if (c) return c;
    // offline / nothing new: replay recent chapters
    if (this.state === "offline" && this.history.length) {
      const h = this.history[this.replayIdx++ % this.history.length]!;
      return h;
    }
    return null;
  }

  private async nextStep(): Promise<Step | null> {
    // prev() asked for a scene the family has seen: that one still shows
    if (!this.backTarget && this.expired) {
      this.until = Infinity;
      await this.fetching; // a page asked for before the hour would refill the queue
      this.chapters = [];
      this.steps = [];
      this.lastChapterId = null;
    }
    if (this.steps.length === 0) {
      const chapter = await this.nextChapter();
      if (!chapter) return null;
      const host = this.opts.host;
      const themeId = host.select(chapter);
      let inst = host.instance;
      if (!inst || host.currentId !== themeId) {
        await this.settle();
        this.opts.onLeave?.();
        const ac = new AbortController();
        inst = await host.switchTo(themeId, this.current?.scene ?? null, ac.signal);
        this.current = null;
      }
      const plans = inst.planScenes(chapter);
      this.steps = plans
        .filter((p) => p.photos.length > 0)
        .map((plan, i) => ({ chapter, plan, index: i, chapterStart: i === 0, themeId }));
      if (!this.history.some((h) => h.id === chapter.id)) {
        this.history.push(chapter);
        if (this.history.length > (this.opts.historySize ?? 6)) this.history.shift();
      }
      if (this.steps.length === 0) return this.nextStep();
    }
    return this.steps.shift() ?? null;
  }

  /** Photos the step after `step` will need (for preloading during the dwell). */
  private peekPhotos(): FramePhoto[] {
    const inst = this.opts.host.instance;
    const s = this.steps[0];
    if (s && inst) return inst.preload?.(s.plan) ?? s.plan.photos;
    const c = this.chapters[0];
    return c ? c.photos.slice(0, 5) : [];
  }

  private async show(step: Step): Promise<void> {
    this.showing = true;
    try {
      await this.showStep(step);
    } finally {
      this.showing = false;
    }
  }

  private async showStep(step: Step): Promise<void> {
    const host = this.opts.host;
    const inst = host.instance;
    if (!inst) return;
    const need = inst.preload?.(step.plan) ?? step.plan.photos;
    // First impression: when nothing is on screen yet and every photo carries a thumbhash, do not sit on
    // the loading screen while previews crawl through the proxy; the theme hangs placeholders and swaps
    // in the previews as they decode.
    const instant = !this.everShown && need.length > 0 && need.every((p) => !!p.thumbhash);
    await host.preload(need, instant ? (this.opts.firstSceneBudgetMs ?? 350) : undefined);
    if (this.stopped) return;
    const ac = new AbortController();
    this.transitionAbort = ac;
    this.transitioning = true;
    let finish!: () => void;
    this.transitionDone = new Promise<void>((r) => (finish = r));
    this.opts.onTransition?.(true);
    const from = this.current && this.current.step.themeId === step.themeId ? this.current.scene : null;
    const hint = this.hint;
    this.hint = undefined;
    let scene: SceneHandle | null = null;
    this.opts.onLeave?.();
    try {
      scene = await inst.enter(step.plan, {
        from,
        chapterStart: step.chapterStart,
        chapter: step.chapter,
        signal: ac.signal,
        dwellMs: this.dwellMs(step),
        hint,
      });
    } catch (err) {
      console.error("[director] enter failed", err);
      from?.destroy();
    } finally {
      this.transitioning = false;
      this.transitionAbort = null;
      this.opts.onTransition?.(false);
      finish();
    }
    if (!scene) return;
    this.everShown = true;
    const before = this.current?.step;
    if (before && !this.hiddenSteps.has(before) && step !== this.backTarget && before !== step) {
      this.past.push(before);
      if (this.past.length > BACK_HISTORY) this.past.shift();
    }
    if (step === this.backTarget) this.backTarget = null;
    this.current = { step, scene };
    if (this.paused) this.applyPause(true);
    if (this.state === "loading" || this.state === "empty") this.setState("playing");
    this.opts.onEntered?.(step, scene);
    this.enteredWaiters.splice(0).forEach((r) => r());
    const ids = step.plan.photos.map((p) => p.id);
    const at = (this.opts.wallClock?.() ?? new Date()).toISOString();
    this.opts.api.shown({ assetIds: ids, at }).catch(() => {});
    void host.preload(this.peekPhotos());
    if (this.chapters.length < 2 && this.steps.length < 2) void this.fetchMore();
  }

  /** What is left of the current scene's hold (ms), paused or not; Infinity when it never ends by itself. */
  get dwellLeft(): number {
    if (this.opts.autoplay === false) return Infinity;
    if (!this.current || !this.dwellResolve || this.showing) return 0;
    return this.dwellTimer ? Math.max(0, this.dwellRemaining - (this.now() - this.dwellStarted)) : this.dwellRemaining;
  }

  dwellMs(step: Step): number {
    return Math.round(TEMPO_MS[this.settings.tempo] * (step.plan.dwell || 1) * (this.opts.dwellScale?.() ?? 1));
  }

  private dwell(step: Step): Promise<void> {
    this.dwellRemaining = this.dwellMs(step);
    if (this.advanceOnce) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.dwellResolve = () => {
        if (this.dwellTimer) clearTimeout(this.dwellTimer);
        this.dwellTimer = null;
        this.dwellResolve = null;
        resolve();
      };
      if (!this.paused && this.opts.autoplay !== false) this.armDwell();
    });
  }

  private armDwell() {
    this.dwellStarted = this.now();
    this.dwellTimer = setTimeout(() => {
      this.dwellTimer = null;
      this.dwellRemaining = 0;
      this.dwellResolve?.();
    }, this.dwellRemaining);
  }

  private skipDwell() {
    this.dwellResolve?.();
  }

  /** Viewport changed: settle a running transition, then let the theme re-layout. */
  async resize(viewport: Viewport): Promise<void> {
    if (this.transitioning) await this.settle();
    this.opts.host.instance?.resize(viewport, this.current?.scene ?? null);
  }

  visibleAssetIds(): string[] {
    return this.current ? this.current.scene.photoElements().map((p) => p.photo.id) : [];
  }
}
