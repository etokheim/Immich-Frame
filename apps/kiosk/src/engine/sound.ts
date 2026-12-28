import { t } from "@frame/shared/i18n";

/** Sound goes off again by itself. */
export const SOUND_MS = 15 * 60_000;

/**
 * This display's one sound switch (decision 0022), and its music switch (0023). Always off at start, never stored;
 * on, it goes off by itself.
 * It only says whether sound is allowed: what plays decides whether it has any.
 */
export class Sound {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<(on: boolean) => void>();

  /** `ms`: how long it stays on. */
  constructor(private ms = SOUND_MS) {}

  get on(): boolean {
    return this.timer !== null;
  }

  set(on: boolean): void {
    const was = this.on;
    if (this.timer) clearTimeout(this.timer);
    this.timer = on ? setTimeout(() => this.set(false), this.ms) : null;
    if (was !== on) for (const fn of [...this.listeners]) fn(on);
  }

  toggle(): void {
    this.set(!this.on);
  }

  subscribe(fn: (on: boolean) => void): void {
    this.listeners.add(fn);
  }

  dispose(): void {
    this.listeners.clear();
    this.set(false);
  }
}

const CONE = `<path d="M4 9.5v5h3.4L12 18.6V5.4L7.4 9.5z" fill="currentColor" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>`;
const WAVES = `<path d="M15.2 9.2a4 4 0 0 1 0 5.6M17.8 6.6a7.6 7.6 0 0 1 0 10.8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>`;
const CROSS = `<path d="M15.6 9.6l4.8 4.8M20.4 9.6l-4.8 4.8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>`;

/** Show on `b` whether sound is on, and what a tap does. */
export function renderSound(b: HTMLElement, on: boolean): void {
  const label = t(on ? "sound.off" : "sound.on");
  b.classList.toggle("on", on);
  b.setAttribute("aria-label", label);
  b.title = label;
  b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${CONE}${on ? WAVES : CROSS}</svg>`;
}
