import { t } from "@frame/shared/i18n";
import type { NotificationState } from "@frame/theme-api";
import type { Motion } from "./motion.js";
import { renderMusic } from "./music.js";
import { renderSound } from "./sound.js";
import { escapeHtml } from "./util.js";

/** Swipe thresholds (decision 0012). */
export const SWIPE = {
  /** Minimum travel in px, or this fraction of the stage width when larger. */
  minPx: 64,
  minFrac: 0.09,
  /** A quick flick: at least this fast (px/ms) over at least `flickPx`. */
  flickSpeed: 0.45,
  flickPx: 32,
  /** Horizontal dominance: |dx| ≥ ratio × |dy|. */
  ratio: 1.4,
  /** Movement below this is a tap. */
  tapPx: 10,
} as const;

/** Classifies a finished pointer gesture: right-to-left is "next", left-to-right is "prev". */
export function classifySwipe(g: { dx: number; dy: number; dt: number; width: number }): "next" | "prev" | null {
  const ax = Math.abs(g.dx);
  const ay = Math.abs(g.dy);
  if (ax < SWIPE.ratio * ay) return null;
  const far = ax >= Math.max(SWIPE.minPx, g.width * SWIPE.minFrac);
  const flick = ax >= SWIPE.flickPx && ax / Math.max(1, g.dt) >= SWIPE.flickSpeed;
  if (!far && !flick) return null;
  return g.dx < 0 ? "next" : "prev";
}

const ICON = {
  prev: `<path d="M14.5 5.5 8 12l6.5 6.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
  next: `<path d="M9.5 5.5 16 12l-6.5 6.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
  pause: `<rect x="6.5" y="5" width="3.6" height="14" rx="1" fill="currentColor"/><rect x="13.9" y="5" width="3.6" height="14" rx="1" fill="currentColor"/>`,
  play: `<path d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l10.6-6.8a.8.8 0 0 0 0-1.4L9.2 4.5A.8.8 0 0 0 8 5.2z" fill="currentColor"/>`,
  home: `<rect x="4" y="4" width="6.6" height="6.6" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.9"/><rect x="13.4" y="4" width="6.6" height="6.6" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.9"/><rect x="4" y="13.4" width="6.6" height="6.6" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.9"/><rect x="13.4" y="13.4" width="6.6" height="6.6" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.9"/>`,
  heart: `<path d="M12 21s-7.5-4.6-9.6-9.1C.9 8.6 2.7 4.5 6.6 4.5c2.3 0 3.8 1.3 5.4 3.2 1.6-1.9 3.1-3.2 5.4-3.2 3.9 0 5.7 4.1 4.2 7.4C19.5 16.4 12 21 12 21z" fill="currentColor"/>`,
};
const svg = (body: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;

export interface NavDeps {
  root: HTMLElement;
  /** Layer the gestures listen on (the theme layer: photos and the wall). */
  surface: HTMLElement;
  chrome: HTMLElement;
  motion: Motion;
  /** False while focus mode or the overview is open: gestures, keys and the bar stand down. */
  canInteract(): boolean;
  isPaused(): boolean;
  canGoBack(): boolean;
  onNext(): void;
  onPrev(): void;
  onTogglePause(): void;
  onHome(section?: "varsel"): void;
  /** This display's sound switch; null when nothing here can have sound. */
  sound?(): boolean | null;
  onToggleSound?(): void;
  /** The same for the music (decision 0023). */
  music?(): boolean | null;
  onToggleMusic?(): void;
  /** Any interaction with the slideshow (idle timers). */
  onActivity?(): void;
  hideMs?: number;
}

/**
 * Engine-owned slideshow navigation (decision 0012): swipe and arrow keys, the tap/hover-revealed control
 * bar (‹ · pause/play · Oversikt · sound · music · ›), the paused pill and the default notification badge (decision 0013).
 * Skinned through `--chrome-nav-*` / `--chrome-badge-*` variables.
 */
export class NavHost {
  readonly bar: HTMLElement;
  readonly badge: HTMLButtonElement;
  readonly pausedPill: HTMLButtonElement;
  /** Holds the paused pill and the badge, placed beside the theme's clock (or in the corner). */
  readonly status: HTMLElement;
  private visible = false;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private hovering = false;
  private swallowUntil = 0;
  private gesture: { id: number; x: number; y: number; t: number; type: string } | null = null;
  private lastMouse = { x: -1, y: -1 };
  private themeBadge = false;
  private unread = 0;
  private disposers: Array<() => void> = [];

  constructor(private d: NavDeps) {
    const bar = document.createElement("div");
    bar.className = "k-nav";
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", t("nav.label"));
    bar.hidden = true;
    bar.innerHTML = `
      <button type="button" class="k-nav-b k-nav-prev" data-a="prev" aria-label="${escapeHtml(t("nav.prev"))}">${svg(ICON.prev)}</button>
      <button type="button" class="k-nav-b k-nav-pause" data-a="pause" aria-label="${escapeHtml(t("nav.pause"))}">${svg(ICON.pause)}</button>
      <button type="button" class="k-nav-b k-nav-home" data-a="home">${svg(ICON.home)}<span>${escapeHtml(t("nav.home"))}</span><b class="k-nav-count" hidden></b></button>
      <button type="button" class="k-nav-b k-nav-sound" data-a="sound" hidden></button>
      <button type="button" class="k-nav-b k-nav-music" data-a="music" hidden></button>
      <button type="button" class="k-nav-b k-nav-next" data-a="next" aria-label="${escapeHtml(t("nav.next"))}">${svg(ICON.next)}</button>`;
    this.bar = bar;

    const badge = document.createElement("button");
    badge.type = "button";
    badge.className = "k-badge";
    badge.hidden = true;
    badge.innerHTML = `${svg(ICON.heart)}<span class="k-badge-n"></span>`;
    this.badge = badge;

    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = "k-paused";
    pill.hidden = true;
    pill.innerHTML = `${svg(ICON.pause)}<span>${escapeHtml(t("nav.paused"))}</span>`;
    this.pausedPill = pill;
    const status = document.createElement("div");
    status.className = "k-status";
    status.append(pill, badge);
    this.status = status;
    d.chrome.append(status, bar);

    bar.addEventListener("click", (e) => {
      e.stopPropagation();
      const a = (e.target as HTMLElement).closest<HTMLButtonElement>("button")?.dataset.a;
      if (!a) return;
      this.d.onActivity?.();
      if (a === "prev") this.d.onPrev();
      else if (a === "next") this.d.onNext();
      else if (a === "pause") this.d.onTogglePause();
      else if (a === "sound") this.d.onToggleSound?.();
      else if (a === "music") this.d.onToggleMusic?.();
      else if (a === "home") {
        this.hide(true);
        this.d.onHome();
        return;
      }
      this.sync();
      this.armHide();
    });
    bar.addEventListener("pointerenter", (e) => {
      if (e.pointerType === "mouse") this.hovering = true;
    });
    bar.addEventListener("pointerleave", () => {
      this.hovering = false;
      if (this.visible) this.armHide();
    });
    badge.addEventListener("click", (e) => {
      e.stopPropagation();
      this.d.onActivity?.();
      this.hide(true);
      this.d.onHome("varsel");
    });
    pill.addEventListener("click", (e) => {
      e.stopPropagation();
      this.d.onActivity?.();
      this.show();
    });

    // gestures on the wall: pointer events (touch, pen and a mouse drag)
    const s = d.surface;
    const down = (e: PointerEvent) => {
      if (!e.isPrimary || (e.pointerType === "mouse" && e.button !== 0) || !this.d.canInteract()) return;
      this.gesture = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), type: e.pointerType };
    };
    const up = (e: PointerEvent) => {
      const g = this.gesture;
      if (!g || g.id !== e.pointerId) return;
      this.gesture = null;
      if (!this.d.canInteract()) return;
      const dx = e.clientX - g.x;
      const dy = e.clientY - g.y;
      const dir = classifySwipe({ dx, dy, dt: performance.now() - g.t, width: d.root.clientWidth || innerWidth });
      if (Math.hypot(dx, dy) > SWIPE.tapPx) this.swallowUntil = performance.now() + 450;
      if (!dir) return;
      this.d.onActivity?.();
      if (dir === "next") this.d.onNext();
      else this.d.onPrev();
      // a swipe reveals the bar briefly so the viewer sees where the controls are (and that it worked)
      this.show();
    };
    const cancel = () => (this.gesture = null);
    s.addEventListener("pointerdown", down, { passive: true });
    window.addEventListener("pointerup", up, { passive: true });
    window.addEventListener("pointercancel", cancel, { passive: true });
    // the click that follows a swipe (mouse drags end on the same element) must not open focus mode
    const swallow = (e: MouseEvent) => {
      if (performance.now() < this.swallowUntil) {
        e.stopImmediatePropagation();
        e.preventDefault();
      }
    };
    s.addEventListener("click", swallow, true);

    // a moving mouse reveals the bar (hover); touch never produces these
    const move = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || !this.d.canInteract()) return;
      if (Math.abs(e.clientX - this.lastMouse.x) + Math.abs(e.clientY - this.lastMouse.y) < 4) return;
      this.lastMouse = { x: e.clientX, y: e.clientY };
      this.d.onActivity?.();
      if (!this.gesture) this.show();
    };
    window.addEventListener("pointermove", move, { passive: true });

    const key = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || e.altKey || e.ctrlKey || e.metaKey || !this.d.canInteract()) return;
      if (e.key === "ArrowRight") this.d.onNext();
      else if (e.key === "ArrowLeft") this.d.onPrev();
      else if (e.key === " " && tag !== "BUTTON") this.d.onTogglePause();
      else return;
      e.preventDefault();
      this.d.onActivity?.();
      this.show();
    };
    window.addEventListener("keydown", key);
    this.disposers.push(
      () => window.removeEventListener("pointerup", up),
      () => window.removeEventListener("pointercancel", cancel),
      () => window.removeEventListener("pointermove", move),
      () => window.removeEventListener("keydown", key),
    );
    this.sync();
  }

  get isVisible(): boolean {
    return this.visible;
  }

  /** True right after a swipe: the click it produces is not a tap. */
  swallowsClick(): boolean {
    return performance.now() < this.swallowUntil;
  }

  /** A tap on empty wall: toggles the bar. */
  tap(): void {
    if (!this.d.canInteract()) return;
    this.d.onActivity?.();
    if (this.visible) this.hide();
    else this.show();
  }

  show(): void {
    if (!this.d.canInteract()) return;
    this.sync();
    if (!this.visible) {
      this.visible = true;
      this.bar.hidden = false;
      this.d.root.dataset.controls = "";
      this.syncPill();
      void this.d.motion.animate(this.bar, [{ opacity: 0, transform: "translate(-50%, 14px)" }, { opacity: 1, transform: "translate(-50%, 0)" }], {
        duration: 260,
        easing: "cubic-bezier(.16,.84,.3,1)",
        essential: true,
      });
    }
    this.armHide();
  }

  hide(instant = false): void {
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = null;
    if (!this.visible) return;
    this.visible = false;
    delete this.d.root.dataset.controls;
    const done = () => {
      if (!this.visible) this.bar.hidden = true;
      this.syncPill();
    };
    if (instant) return done();
    void this.d.motion
      .animate(this.bar, [{ opacity: 1 }, { opacity: 0, transform: "translate(-50%, 10px)" }], { duration: 220, easing: "ease-in", essential: true })
      .then(done);
  }

  private armHide() {
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => {
      this.hideTimer = null;
      // a hovering mouse or keyboard focus keeps the bar; a tapped (pointer-focused) button does not
      if (this.hovering || this.bar.querySelector(":focus-visible")) return this.armHide();
      this.hide();
    }, this.d.hideMs ?? 4000);
  }

  /** Reflect paused / history / unread state on the buttons. */
  sync(): void {
    const paused = this.d.isPaused();
    const p = this.bar.querySelector<HTMLButtonElement>('[data-a="pause"]')!;
    p.innerHTML = svg(paused ? ICON.play : ICON.pause);
    p.setAttribute("aria-label", t(paused ? "nav.play" : "nav.pause"));
    p.setAttribute("aria-pressed", String(paused));
    const sound = this.bar.querySelector<HTMLButtonElement>('[data-a="sound"]')!;
    const on = this.d.sound?.() ?? null;
    sound.hidden = on === null;
    renderSound(sound, on === true);
    const music = this.bar.querySelector<HTMLButtonElement>('[data-a="music"]')!;
    const playing = this.d.music?.() ?? null;
    music.hidden = playing === null;
    renderMusic(music, playing === true);
    const prev = this.bar.querySelector<HTMLButtonElement>('[data-a="prev"]')!;
    prev.setAttribute("aria-disabled", String(!this.d.canGoBack()));
    const home = this.bar.querySelector<HTMLButtonElement>('[data-a="home"]')!;
    const count = home.querySelector<HTMLElement>(".k-nav-count")!;
    count.hidden = this.unread === 0;
    count.textContent = this.unread > 99 ? "99+" : String(this.unread);
    home.setAttribute("aria-label", this.unread ? `${t("nav.home")} · ${this.unreadLabel()}` : t("nav.home"));
    this.syncPill();
  }

  private syncPill() {
    const hidden = !(this.d.isPaused() && !this.visible && this.d.canInteract());
    if (this.pausedPill.hidden !== hidden) {
      this.pausedPill.hidden = hidden;
      this.placeBadge();
    }
  }

  /** Something changed that hides or reveals chrome (focus/overview opened or closed). */
  refresh(): void {
    if (!this.d.canInteract()) this.hide(true);
    this.sync();
    this.placeBadge();
  }

  private unreadLabel(): string {
    return this.unread === 1 ? t("note.unread.one") : t("note.unread.other", { n: this.unread });
  }

  /** Unread state changed; `themeRenders` = the active theme draws its own indicator. */
  setNotifications(state: NotificationState, themeRenders: boolean): void {
    this.unread = state.unread;
    this.themeBadge = themeRenders;
    const show = state.unread > 0 && !themeRenders;
    this.badge.hidden = !show;
    if (show) {
      this.badge.querySelector(".k-badge-n")!.textContent = state.unread > 99 ? "99+" : String(state.unread);
      this.badge.setAttribute("aria-label", this.unreadLabel());
      this.placeBadge();
    }
    this.sync();
  }

  /**
   * Default placement of the status cluster (paused pill + unread badge): just left of the theme's clock
   * (`data-chrome-anchor="clock"`), centred on its first line; without a clock, the
   * `--chrome-badge-top/right` corner. It never sits over the slideshow's bottom edge for hours.
   */
  placeBadge(): void {
    if (this.badge.hidden && this.pausedPill.hidden) return;
    const anchor = this.d.surface.querySelector<HTMLElement>('[data-chrome-anchor="clock"]');
    const root = this.d.root.getBoundingClientRect();
    const r = anchor?.getBoundingClientRect();
    if (!anchor || !r || !r.width || getComputedStyle(anchor).visibility === "hidden") {
      this.status.style.removeProperty("top");
      this.status.style.removeProperty("right");
      delete this.badge.dataset.anchored;
      return;
    }
    // beside the clock's first line (the time), not the whole block: a long date below would push it away
    const first = anchor.firstElementChild as HTMLElement | null;
    let line = first?.getBoundingClientRect() ?? r;
    if (first) {
      const range = document.createRange();
      range.selectNodeContents(first);
      const text = range.getBoundingClientRect();
      if (text.width) line = text;
    }
    const h = this.status.offsetHeight || 46;
    const top = Math.max(4, Math.round(line.top - root.top + line.height / 2 - h / 2));
    // clear of the lines below the time (the date) when they reach further left
    const below = [...anchor.children].slice(1).map((c) => c.getBoundingClientRect()).filter((b) => b.width && b.top < top + root.top + h);
    const left = Math.min(line.left, ...below.map((b) => b.left));
    this.badge.dataset.anchored = "clock";
    this.status.style.top = `${top}px`;
    this.status.style.right = `${Math.round(root.right - left + 14)}px`;
  }

  dispose(): void {
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.disposers.forEach((f) => f());
    this.bar.remove();
    this.status.remove();
  }
}
