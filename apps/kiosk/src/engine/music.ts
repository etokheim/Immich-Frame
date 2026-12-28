import { t } from "@frame/shared/i18n";
import { Sound } from "./sound.js";

/** Music goes off again by itself. */
export const MUSIC_MS = 60 * 60_000;
/** Volume of the tracks (all mastered to −20 LUFS), and while an opened live photo is heard. */
const LEVEL = 0.6;
const DUCKED = 0.07;
const FADE_MS = 1200;
const DUCK_MS = 350;
const STEP_MS = 50;
const RETRY_MS = 30_000;

export interface MusicDeps {
  /** Track URLs per theme id. */
  tracks: Record<string, readonly string[]>;
  theme(): string | null;
  createAudio?(): HTMLAudioElement;
}

/**
 * Background music that follows the theme (decision 0023). One audio element for everything: browsers that only
 * allow sound after a tap allow it per element. No timers run while it is off or holds its volume.
 */
export class Music {
  readonly power = new Sound(MUSIC_MS);
  private el: HTMLAudioElement | null = null;
  /** The theme whose track is loaded. */
  private playing: string | null = null;
  private last = new Map<string, number>();
  private ducked = false;
  private leaving = false;
  private fading: ReturnType<typeof setInterval> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;

  constructor(private d: MusicDeps) {
    this.power.subscribe((on) => {
      if (on) this.start();
      else this.leave(() => this.stop());
    });
  }

  /** Another theme may be showing. */
  themeChanged(): void {
    if (!this.power.on || this.leaving || this.d.theme() === this.playing) return;
    if (!this.playing) return this.start();
    this.leave(() => {
      // back again before it was silent: go on
      if (this.d.theme() === this.playing) this.fade(this.level, FADE_MS);
      else this.start();
    });
  }

  /** Make room for the sound of an opened live photo. */
  duck(on: boolean): void {
    if (on === this.ducked) return;
    this.ducked = on;
    if (this.power.on && this.playing && !this.leaving) this.fade(this.level, on ? DUCK_MS : FADE_MS);
  }

  private get level(): number {
    return this.ducked ? DUCKED : LEVEL;
  }

  private audio(): HTMLAudioElement {
    if (this.el) return this.el;
    const el = (this.el = this.d.createAudio?.() ?? new Audio());
    el.preload = "auto";
    el.addEventListener("ended", () => this.power.on && !this.leaving && this.start());
    el.addEventListener("error", () => this.failed());
    return el;
  }

  /** The next track of the theme on show, from silence. */
  private start(): void {
    this.leaving = false;
    this.clear();
    const theme = this.d.theme();
    const list = (theme && this.d.tracks[theme]) || [];
    if (!theme || !list.length) return this.stop();
    const i = this.last.has(theme) ? (this.last.get(theme)! + 1) % list.length : Math.floor(Math.random() * list.length);
    this.last.set(theme, i);
    this.playing = theme;
    const el = this.audio();
    el.src = list[i]!;
    el.volume = 0;
    void el.play().then(
      () => this.power.on && !this.leaving && this.fade(this.level, FADE_MS),
      (err: { name?: string }) => {
        // a newer track replaced it (AbortError), or the file failed (the error event); only a refusal is ours
        if (err?.name === "NotAllowedError") this.power.set(false);
      },
    );
  }

  private failed(): void {
    if (!this.power.on || !this.playing) return;
    this.stop();
    this.retry = setTimeout(() => this.start(), RETRY_MS);
  }

  private leave(done: () => void): void {
    this.leaving = true;
    this.fade(0, FADE_MS, () => {
      this.leaving = false;
      done();
    });
  }

  private stop(): void {
    this.clear();
    this.playing = null;
    if (!this.el) return;
    this.el.pause();
    this.el.removeAttribute("src");
    this.el.load();
  }

  private clear(): void {
    if (this.fading) clearInterval(this.fading);
    if (this.retry) clearTimeout(this.retry);
    this.fading = this.retry = null;
  }

  private fade(to: number, ms: number, done?: () => void): void {
    this.clear();
    const el = this.el;
    if (!el || !this.playing) return done?.();
    const from = el.volume;
    const t0 = Date.now();
    this.fading = setInterval(() => {
      const q = Math.min(1, Math.max(0, (Date.now() - t0) / ms));
      el.volume = from + (to - from) * q;
      if (q < 1) return;
      this.clear();
      done?.();
    }, STEP_MS);
  }

  /** For the harness and tests. */
  state() {
    return { on: this.power.on, theme: this.playing, src: this.el?.getAttribute("src") ?? null, volume: this.el?.volume ?? 0, paused: this.el?.paused ?? true, time: this.el?.currentTime ?? 0 };
  }

  dispose(): void {
    this.power.dispose();
    this.leaving = false;
    this.stop();
    this.el = null;
  }
}

const NOTE = `<path d="M9 17.5V6.2l10-2v11.3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><ellipse cx="6.6" cy="17.5" rx="2.6" ry="2.1" fill="currentColor"/><ellipse cx="16.6" cy="15.5" rx="2.6" ry="2.1" fill="currentColor"/>`;
const SLASH = `<path d="M4 3.5l16.5 17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>`;

/** Show on `b` whether music is on, and what a tap does. */
export function renderMusic(b: HTMLElement, on: boolean): void {
  const label = t(on ? "music.off" : "music.on");
  b.classList.toggle("on", on);
  b.setAttribute("aria-label", label);
  b.title = label;
  b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${NOTE}${on ? "" : SLASH}</svg>`;
}
