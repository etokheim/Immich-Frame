import { t } from "@frame/shared/i18n";
import type { Motion } from "./motion.js";
import { avatarColor, escapeHtml, initials } from "./util.js";

export interface ToastSpec {
  /** Who did it (avatar). */
  user?: { id: string; name: string } | null;
  /** Already-localised HTML-safe text parts: bold name + rest. */
  html: string;
  thumb?: string | null;
  sub?: string;
  durationMs?: number;
}

const EASE_OUT = "cubic-bezier(.16,.84,.3,1)";

/**
 * One toast at a time, queued (max 4). Positioned by the theme through chrome vars
 * (`--chrome-toast-top`, `--chrome-toast-left`). While a toast shows, the stage root carries
 * `data-toast` so a theme can fade its own masthead out of the way.
 */
export class ToastHost {
  private el: HTMLElement;
  private queue: ToastSpec[] = [];
  private showing = false;
  private suspended = false;

  constructor(
    chrome: HTMLElement,
    private stageRoot: HTMLElement,
    private motion: Motion,
  ) {
    this.el = document.createElement("div");
    this.el.className = "k-toast";
    this.el.setAttribute("role", "status");
    this.el.setAttribute("aria-live", "polite");
    this.el.hidden = true;
    chrome.appendChild(this.el);
  }

  get element(): HTMLElement {
    return this.el;
  }

  show(spec: ToastSpec): void {
    this.queue.push(spec);
    if (this.queue.length > 4) this.queue.shift();
    void this.pump();
  }

  /** Hold toasts (focus mode open). */
  suspend(v: boolean): void {
    this.suspended = v;
    if (v && this.showing) {
      this.el.hidden = true;
      delete this.stageRoot.dataset.toast;
    }
    if (!v) void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.showing || this.suspended) return;
    const spec = this.queue.shift();
    if (!spec) return;
    this.showing = true;
    const av = spec.user
      ? `<span class="k-av" style="--c:${avatarColor(spec.user.id)}">${escapeHtml(initials(spec.user.name))}</span>`
      : `<span class="k-av k-av-dot"></span>`;
    this.el.innerHTML = `${av}<div class="k-tt"><div>${spec.html}</div><div class="k-ts">${escapeHtml(spec.sub ?? t("toast.justNow"))}</div></div>${
      spec.thumb ? `<img class="k-th" alt="" src="${escapeHtml(spec.thumb)}">` : ""
    }`;
    this.el.hidden = false;
    this.stageRoot.dataset.toast = "";
    await this.motion.animate(this.el, [{ opacity: 0, transform: "translateY(-14px)" }, { opacity: 1, transform: "none" }], {
      duration: 650,
      delay: 200,
      easing: EASE_OUT,
      fill: "backwards",
      essential: true,
    });
    await new Promise((r) => setTimeout(r, spec.durationMs ?? 6000));
    if (!this.el.hidden) {
      await this.motion.animate(this.el, [{ opacity: 1 }, { opacity: 0, transform: "translateY(-8px)" }], {
        duration: 420,
        fill: "forwards",
        essential: true,
      });
    }
    this.el.hidden = true;
    for (const a of this.el.getAnimations()) a.cancel();
    delete this.stageRoot.dataset.toast;
    this.showing = false;
    setTimeout(() => void this.pump(), 600);
  }
}

export type ScreenState = "loading" | "empty" | "unknown_frame" | "error" | null;

/** Full-screen states (loading / empty / unknown frame) and the small offline note. */
export class StateHost {
  private el: HTMLElement;
  private offlineEl: HTMLElement;
  private leaveTimer: ReturnType<typeof setTimeout> | null = null;
  constructor(chrome: HTMLElement) {
    this.el = document.createElement("div");
    this.el.className = "k-state";
    this.el.hidden = true;
    this.offlineEl = document.createElement("div");
    this.offlineEl.className = "k-offline";
    this.offlineEl.hidden = true;
    this.offlineEl.setAttribute("role", "status");
    chrome.append(this.el, this.offlineEl);
  }

  set(state: ScreenState, params: { user?: string } = {}): void {
    if (this.leaveTimer) clearTimeout(this.leaveTimer);
    this.leaveTimer = null;
    if (!state) {
      if (this.el.hidden) return;
      // fade out (the first scene is already hanging underneath)
      this.el.dataset.leaving = "";
      this.leaveTimer = setTimeout(() => {
        this.el.hidden = true;
        delete this.el.dataset.leaving;
      }, 450);
      return;
    }
    delete this.el.dataset.leaving;
    const msg =
      state === "loading"
        ? t("state.loading")
        : state === "empty"
          ? t("state.empty", { user: params.user ?? "" })
          : state === "unknown_frame"
            ? t("state.unknownFrame")
            : t("error.generic");
    this.el.dataset.state = state;
    this.el.innerHTML = `<div class="k-state-card"><div class="k-state-mark" aria-hidden="true"></div><p>${escapeHtml(msg)}</p></div>`;
    this.el.hidden = false;
  }

  offline(on: boolean): void {
    this.offlineEl.textContent = t("state.offline");
    this.offlineEl.hidden = !on;
  }
}
