import type { FrameActivity, FramePhoto, PhotoActivity } from "@frame/shared";
import { formatTakenDate, joinNames, relativeTime, t, yearsAgoLabel, yearsBetween } from "@frame/shared/i18n";
import type { MessageKey } from "@frame/shared/i18n";
import type { KioskApi } from "../api.js";
import type { ImageCache } from "./images.js";
import { LIVE_MODES, type FocusLiveState, type LiveHost, type LiveMode } from "./live.js";
import type { Motion } from "./motion.js";
import { renderSound } from "./sound.js";
import { avatarColor, escapeHtml, initials } from "./util.js";

const HEART =
  "M12 21s-7.5-4.6-9.6-9.1C.9 8.6 2.7 4.5 6.6 4.5c2.3 0 3.8 1.3 5.4 3.2 1.6-1.9 3.1-3.2 5.4-3.2 3.9 0 5.7 4.1 4.2 7.4C19.5 16.4 12 21 12 21z";
/** Live photo mark (a dot, a ring and a dotted ring), an endless loop, and a plain photo. */
const MODE_ICON: Record<LiveMode, string> = {
  live: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3" fill="currentColor"/><circle cx="12" cy="12" r="6.2" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="12" cy="12" r="9.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-dasharray=".1 3.75"/></svg>`,
  boomerang: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12c-1.8-2.6-3.3-4-5.3-4a4 4 0 0 0 0 8c2 0 3.5-1.4 5.3-4s3.3-4 5.3-4a4 4 0 0 1 0 8c-2 0-3.5-1.4-5.3-4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`,
  still: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M4 16.5l5-5 4 4 2.6-2.6 4.4 4.1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`,
};
const MODE_LABEL: Record<LiveMode, MessageKey> = { live: "focus.live", boomerang: "focus.boomerang", still: "focus.still" };
const QUICK: MessageKey[] = ["quick.sofint", "quick.nydeleg", "quick.haha", "quick.when"];
const EASE = "cubic-bezier(.65,.02,.23,1)";
const EASE_OUT = "cubic-bezier(.16,.84,.3,1)";

export interface FocusDeps {
  chrome: HTMLElement;
  api: Pick<KioskApi, "activity" | "createActivity" | "deleteActivity">;
  images: ImageCache;
  motion: Motion;
  now: () => Date;
  frameUser: () => { id: string; name: string };
  /** Called before opening (director settles transitions and pauses). */
  onOpen: () => Promise<void> | void;
  onClose: () => void;
  /** Omitted in the admin preview. */
  onHide?: (photoId: string) => Promise<void>;
  /** The current on-screen element for a photo (it can change on resize). */
  elementFor: (photoId: string) => HTMLElement | null;
  /** Activity for this asset changed (likes/comments) — engine refreshes caches/decorations. */
  onActivityChanged: (assetId: string) => void;
  onError: (message: string) => void;
  inactivityMs?: number;
  /** Plays the photo's motion clip on the enlarged print (decision 0022). */
  live?: Pick<LiveHost, "focusOpen" | "focusLanded" | "focusClose" | "offered">;
  onLiveMode?: (mode: LiveMode) => void;
  /** This display's sound switch, repeated beside the selector: the control bar is out of reach here. */
  onToggleSound?: () => void;
}

interface OpenState {
  photo: FramePhoto;
  source: HTMLElement | null;
  activity: PhotoActivity | null;
  pending: Set<string>;
  closing: boolean;
  idle: ReturnType<typeof setTimeout> | null;
}

/** Engine-owned focus mode (tap a photo): enlarged print, likes, comments, quick replies. */
export class FocusHost {
  readonly el: HTMLElement;
  private q: <T extends HTMLElement = HTMLElement>(sel: string) => T;
  private s: OpenState | null = null;
  /** Extra bottom-sheet height (px) so the newest comment fits whole in a low sheet (reset per photo). */
  private sheetGrow = 0;
  private sheetRoom = 0;
  private lastTap = 0;

  constructor(private d: FocusDeps) {
    const el = document.createElement("div");
    el.className = "k-focus";
    el.hidden = true;
    el.innerHTML = `
      <div class="k-focus-scrim"></div>
      <figure class="k-focus-print"><img alt=""><div class="k-bigheart" aria-hidden="true"><svg viewBox="0 0 24 24"><path fill="currentColor" d="${HEART}"/></svg></div></figure>
      <div class="k-modes" data-k="modes" hidden>
        <div class="k-modes-set" role="group" aria-label="${escapeHtml(t("focus.liveModes"))}">${LIVE_MODES.map((m) => `<button type="button" data-mode="${m}" aria-pressed="false">${MODE_ICON[m]}<span>${escapeHtml(t(MODE_LABEL[m]))}</span></button>`).join("")}</div>
        <button class="k-modes-sound" type="button" data-k="sound"></button>
      </div>
      <aside class="k-panel" role="dialog" aria-modal="true" aria-label="${escapeHtml(t("focus.label"))}">
        <div class="k-panel-top">
          <div class="k-head">
            <div class="k-kicker" data-k="kicker"></div>
            <div class="k-title" data-k="title"></div>
          </div>
          <button class="k-close" type="button" data-k="close"><span>${escapeHtml(t("action.close"))}</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>
        </div>
        <div class="k-meta" data-k="meta"></div>
        <div class="k-photo-actions" data-k="actions">
          <div class="k-likes" data-k="likes">
            <button class="k-like" type="button" aria-pressed="false" data-k="like"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${HEART}"/></svg><span></span></button>
            <span class="k-liketext" data-k="liketext"></span>
          </div>
          <div class="k-more" data-k="more"><button class="k-more-b" type="button" data-k="more-b" aria-haspopup="menu" aria-expanded="false" aria-label="${escapeHtml(t("focus.more"))}" title="${escapeHtml(t("focus.more"))}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></button></div>
        </div>
        <div class="k-thread" data-k="thread"><div class="k-thread-h">${escapeHtml(t("comments.title"))}</div><ul class="k-comments" data-k="comments"></ul></div>
        <div class="k-chips" data-k="chips">${QUICK.map((k) => `<button class="k-chip" type="button">${escapeHtml(t(k))}</button>`).join("")}</div>
        <div class="k-panel-footer" data-k="footer">
          <form class="k-compose" data-k="form" autocomplete="off">
            <input data-k="input" type="text" enterkeyhint="send" maxlength="500" placeholder="${escapeHtml(t("comment.placeholder"))}" aria-label="${escapeHtml(t("comment.placeholder"))}">
            <button class="k-send" type="submit" data-k="send" disabled>${escapeHtml(t("action.send"))}</button>
          </form>
          <p class="k-off" data-k="off" hidden>${escapeHtml(t("activity.off"))}</p>
        </div>
        <div class="k-menu" data-k="menu" role="menu" aria-label="${escapeHtml(t("focus.more"))}" hidden>
          <button class="k-menu-i k-hide" type="button" role="menuitem" data-k="hide" ${d.onHide ? "" : "disabled"}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3l18 18M10.6 5.1A10.8 10.8 0 0 1 12 5c5.5 0 9 5.5 9.6 7-.3.7-1.2 2.3-2.7 3.8M6.4 6.4C4.3 7.8 2.9 10.1 2.4 12c.6 1.5 4.1 7 9.6 7 1.9 0 3.6-.6 5-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg><span>${escapeHtml(t("focus.hide"))}</span></button>
        </div>
        <div class="k-hide-confirm" data-k="hide-confirm" hidden>
          <p>${escapeHtml(t("focus.hideConfirm"))}</p>
          <p role="alert" data-k="hide-error" hidden>${escapeHtml(t("focus.hideError"))}</p>
          <div class="k-hide-actions"><button class="k-chip" type="button" data-k="hide-cancel">${escapeHtml(t("focus.hideCancel"))}</button><button class="k-chip k-danger" type="button" data-k="hide-accept">${escapeHtml(t("focus.hideAccept"))}</button></div>
        </div>
      </aside>`;
    d.chrome.appendChild(el);
    this.el = el;
    this.q = <T extends HTMLElement>(sel: string) => el.querySelector(`[data-k="${sel}"]`) as T;

    this.q("close").addEventListener("click", () => void this.close());
    el.querySelector(".k-focus-scrim")!.addEventListener("click", () => void this.close());
    // «Skjul frå ramma» lives in the ⋯ menu: a secondary, destructive action kept away from Lik and Lukk
    this.q("more-b").addEventListener("click", () => this.showMenu(this.q("menu").hidden));
    el.addEventListener("pointerdown", (e) => {
      const t = e.target as Node;
      if (!this.q("menu").hidden && !this.q("menu").contains(t) && !this.q("more-b").contains(t)) this.showMenu(false);
    });
    this.q("hide").addEventListener("click", () => {
      if (!this.s || this.s.closing || !d.onHide) return;
      this.showMenu(false, false);
      this.showHideConfirm(true);
      this.q("hide-error").hidden = true;
      this.q("hide-cancel").focus();
    });
    this.q("hide-cancel").addEventListener("click", () => this.cancelHide());
    this.q("hide-accept").addEventListener("click", () => void this.confirmHide());
    this.q("like").addEventListener("click", () => void this.toggleLike());
    const print = el.querySelector<HTMLElement>(".k-focus-print")!;
    print.addEventListener("click", () => {
      const now = performance.now();
      if (now - this.lastTap < 350) void this.toggleLike(true);
      this.lastTap = now;
    });
    this.q("modes").addEventListener("click", (e) => {
      const mode = (e.target as HTMLElement).closest<HTMLElement>("[data-mode]")?.dataset.mode as LiveMode | undefined;
      if (mode && this.s && !this.s.closing) this.d.onLiveMode?.(mode);
    });
    this.q("sound").addEventListener("click", () => this.d.onToggleSound?.());
    this.q("chips").addEventListener("click", (e) => {
      const chip = (e.target as HTMLElement).closest<HTMLButtonElement>(".k-chip");
      if (!chip) return;
      void this.d.motion.animate(chip, [{ transform: "scale(.94)" }, { transform: "none" }], { duration: 260, easing: EASE_OUT });
      void this.sendComment(chip.textContent ?? "");
    });
    const input = this.q<HTMLInputElement>("input");
    input.addEventListener("input", () => this.syncSend());
    this.q("form").addEventListener("submit", (e) => {
      e.preventDefault();
      const v = input.value.trim();
      if (!v) return;
      input.value = "";
      this.syncSend();
      void this.sendComment(v);
    });
    this.q("thread").addEventListener("scroll", () => {
      const th = this.q("thread");
      th.classList.toggle("scrolled", th.scrollTop > 4);
      for (const li of th.querySelectorAll<HTMLElement>("li")) if (li.style.visibility && li.offsetTop >= th.scrollTop - 1) li.style.visibility = "";
    });
    el.addEventListener("pointerdown", () => this.touch(), { passive: true });
    el.addEventListener("keydown", () => this.touch());
    window.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !this.s) return;
      if (!this.q("hide-confirm").hidden) this.cancelHide();
      else if (!this.q("menu").hidden) this.showMenu(false);
      else void this.close();
    });
  }

  get isOpen(): boolean {
    return !!this.s;
  }
  get photoId(): string | null {
    return this.s?.photo.id ?? null;
  }

  /** The selector below the photo: only when its clip can be played. */
  setLive(st: FocusLiveState): void {
    const el = this.q("modes");
    const show = st.available && !!this.s && !this.s.closing;
    if (show && el.hidden) void this.d.motion.animate(el, [{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: "ease-out", essential: true });
    // removed quietly; keyboard focus must not fall out of the dialog with it
    if (!show && el.contains(document.activeElement)) this.q("close").focus({ preventScroll: true });
    el.hidden = !show;
    el.setAttribute("aria-busy", String(st.busy));
    for (const b of el.querySelectorAll<HTMLElement>("[data-mode]")) b.setAttribute("aria-pressed", String(b.dataset.mode === st.mode));
  }

  setSound(on: boolean): void {
    renderSound(this.q("sound"), on);
  }

  private showHideConfirm(show: boolean) {
    const confirm = this.q("hide-confirm");
    confirm.hidden = !show;
    confirm.parentElement!.classList.toggle("confirming", show);
    for (const child of confirm.parentElement!.children) {
      if (child !== confirm) (child as HTMLElement).inert = show;
    }
  }

  /** The ⋯ menu: opens under its button (above it when the panel has no room below), inside the panel. */
  private showMenu(show: boolean, refocus = true) {
    const menu = this.q("menu"), btn = this.q("more-b");
    if (menu.hidden === !show) return;
    const restoreFocus = !show && refocus && this.s && !this.s.closing && menu.contains(document.activeElement);
    menu.hidden = !show;
    btn.setAttribute("aria-expanded", String(show));
    if (!show) {
      if (restoreFocus) btn.focus({ preventScroll: true });
      return;
    }
    const panel = menu.parentElement!, pr = panel.getBoundingClientRect(), br = btn.getBoundingClientRect();
    const gap = 6, h = menu.offsetHeight;
    const below = br.bottom + gap + h <= pr.bottom - 8;
    Object.assign(menu.style, {
      right: `${Math.max(8, Math.round(pr.right - br.right))}px`,
      top: below ? `${Math.round(br.bottom - pr.top + gap)}px` : `${Math.max(8, Math.round(br.top - pr.top - gap - h))}px`,
    });
    this.q<HTMLButtonElement>("hide").focus({ preventScroll: true });
  }

  private cancelHide() {
    if (this.q<HTMLButtonElement>("hide-accept").disabled) return;
    this.showHideConfirm(false);
    this.q("more-b").focus();
  }

  private async confirmHide() {
    const s = this.s, hide = this.d.onHide;
    const accept = this.q<HTMLButtonElement>("hide-accept"), cancel = this.q<HTMLButtonElement>("hide-cancel");
    if (!s || s.closing || !hide || accept.disabled) return;
    accept.disabled = cancel.disabled = true;
    this.q("hide-error").hidden = true;
    try {
      await hide(s.photo.id);
    } catch {
      if (this.s === s) this.q("hide-error").hidden = false;
    } finally {
      accept.disabled = cancel.disabled = false;
    }
  }

  private syncSend() {
    this.q<HTMLButtonElement>("send").disabled = !this.q<HTMLInputElement>("input").value.trim();
  }

  private touch() {
    if (!this.s) return;
    if (this.s.idle) clearTimeout(this.s.idle);
    this.s.idle = setTimeout(() => void this.close(), this.d.inactivityMs ?? 60000);
  }

  async open(photo: FramePhoto, source: HTMLElement | null): Promise<void> {
    if (this.s) return;
    const s: OpenState = { photo, source, activity: null, pending: new Set(), closing: false, idle: null };
    this.s = s;
    this.sheetGrow = 0;
    await this.d.onOpen();
    if (this.s !== s || s.closing) return;
    this.showMenu(false, false);
    this.showHideConfirm(false);
    this.renderHeader(photo);
    this.renderActivity();
    const input = this.q<HTMLInputElement>("input");
    input.value = "";
    this.syncSend();

    const fimg = this.el.querySelector<HTMLImageElement>(".k-focus-print img")!;
    const img = await this.d.images.get(photo).catch(() => null);
    if (this.s !== s || s.closing) return;
    fimg.src = img?.src ?? photo.src;
    this.el.hidden = false;
    this.layout();
    this.touch();
    this.d.live?.focusOpen(photo, fimg);

    const srcImg = source?.querySelector("img") ?? source;
    const print = this.el.querySelector<HTMLElement>(".k-focus-print")!;
    const panel = this.el.querySelector<HTMLElement>(".k-panel")!;
    const scrim = this.el.querySelector<HTMLElement>(".k-focus-scrim")!;
    const anims: Promise<void>[] = [];
    anims.push(this.d.motion.animate(scrim, [{ opacity: 0 }, { opacity: 1 }], { duration: 450, easing: "ease-out", essential: true }));
    if (srcImg) {
      const from = srcImg.getBoundingClientRect();
      if (source) source.style.visibility = "hidden";
      anims.push(this.d.motion.flip(fimg.parentElement as HTMLElement, from, { duration: 760, easing: EASE }));
    }
    const land = panel.dataset.side === "right";
    anims.push(
      this.d.motion.animate(
        panel,
        [
          { opacity: 0, transform: land ? "translateX(28px)" : "translateY(28px)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: 600, delay: 220, easing: EASE_OUT, fill: "backwards", essential: true },
      ),
    );
    void print;
    // load activity in parallel with the flight
    this.d.api
      .activity(photo.id)
      .then((a) => {
        if (this.s !== s) return;
        s.activity = a;
        this.renderActivity();
      })
      .catch(() => {
        if (this.s !== s) return;
        s.activity = { assetId: photo.id, albumId: photo.albumId, activityEnabled: photo.activityEnabled, items: [] };
        this.renderActivity();
      });
    await Promise.all(anims);
    if (this.s === s && !s.closing) this.d.live?.focusLanded();
  }

  async close(skipFlight = false): Promise<void> {
    const s = this.s;
    if (!s || s.closing) return;
    s.closing = true;
    if (s.idle) clearTimeout(s.idle);
    // the still flies home, not the clip
    this.d.live?.focusClose();
    this.showMenu(false, false);
    (document.activeElement as HTMLElement | null)?.blur?.();
    const print = this.el.querySelector<HTMLElement>(".k-focus-print")!;
    const panel = this.el.querySelector<HTMLElement>(".k-panel")!;
    const scrim = this.el.querySelector<HTMLElement>(".k-focus-scrim")!;
    const target = this.d.elementFor(s.photo.id) ?? s.source;
    const targetImg = target?.isConnected ? (target.querySelector("img") ?? target) : null;
    if (!skipFlight && !this.el.hidden) {
      const anims: Promise<void>[] = [
        this.d.motion.animate(panel, [{ opacity: 1 }, { opacity: 0, transform: panel.dataset.side === "right" ? "translateX(20px)" : "translateY(20px)" }], {
          duration: 280,
          easing: "ease-in",
          fill: "forwards",
          essential: true,
        }),
        this.d.motion.animate(scrim, [{ opacity: 1 }, { opacity: 0 }], { duration: 520, delay: 140, fill: "forwards", essential: true }),
      ];
      if (targetImg) {
        const to = targetImg.getBoundingClientRect();
        const cur = print.querySelector("img")!.getBoundingClientRect();
        const dx = to.left + to.width / 2 - (cur.left + cur.width / 2);
        const dy = to.top + to.height / 2 - (cur.top + cur.height / 2);
        const sc = to.width / Math.max(1, cur.width);
        anims.push(
          this.d.motion.animate(print, [{ transform: "none" }, { transform: `translate(${dx}px, ${dy}px) scale(${sc})` }], {
            duration: 640,
            easing: EASE,
            fill: "forwards",
          }),
        );
      } else {
        anims.push(this.d.motion.animate(print, [{ opacity: 1 }, { opacity: 0 }], { duration: 400, fill: "forwards", essential: true }));
      }
      await Promise.all(anims);
    }
    if (target) target.style.visibility = "";
    if (s.source && s.source !== target) s.source.style.visibility = "";
    this.el.hidden = true;
    for (const a of this.el.getAnimations({ subtree: true })) a.cancel();
    this.s = null;
    this.d.onClose();
  }

  /** Re-layout after a viewport change. */
  layout(): void {
    if (!this.s) return;
    const W = this.d.chrome.clientWidth || window.innerWidth;
    const H = this.d.chrome.clientHeight || window.innerHeight;
    const u = Math.max(0.6, Math.min(1.2, Math.min(W / 1280, H / 720)));
    const pad = Math.round(Math.max(12, 32 * u));
    const p = this.s.photo;
    const a = p.width / Math.max(1, p.height);
    const print = this.el.querySelector<HTMLElement>(".k-focus-print")!;
    const panel = this.el.querySelector<HTMLElement>(".k-panel")!;
    const land = W / H >= 1.05 && W >= 720;
    let side = land;
    let pr: { x: number; y: number; w: number; h: number };
    let pn: { x: number; y: number; w: number; h: number };
    const m = Math.round(Math.max(8, 16 * u));
    /** Photo size (px) inside a print box: fitted to the box minus the mat. */
    const fit = (b: { w: number; h: number }) => {
      let iw = b.w - 2 * m;
      let ih = iw / a;
      if (ih > b.h - 2 * m) {
        ih = b.h - 2 * m;
        iw = ih * a;
      }
      return { iw, ih };
    };
    if (land) {
      // a theme can narrow the side panel (chrome var --chrome-panel-max, px; default 560)
      const max = parseFloat(getComputedStyle(this.d.chrome).getPropertyValue("--chrome-panel-max")) || 560;
      const pw = Math.round(Math.min(max, Math.max(340, W * 0.38)));
      pn = { x: W - pad - pw, y: pad, w: pw, h: H - 2 * pad };
      pr = { x: pad, y: pad, w: W - 3 * pad - pw, h: H - 2 * pad };
    } else {
      // bottom sheet: the photo keeps the top of the frame, the panel is its own full-width surface
      // small frames get the one-row header (title · like · close), so the sheet can stay low
      // a theme can float the sheet as an inset card (chrome var --chrome-sheet-inset, px; default 0)
      const inset = Math.max(0, parseFloat(getComputedStyle(this.d.chrome).getPropertyValue("--chrome-sheet-inset")) || 0);
      // the tight sheet holds header, one comment, quick replies and composer in ~270 px (a floating card
      // also gives its inset to the wall); more height only padded the thread while the photo shrank to a
      // fifth of a 560×560 frame
      const base = H < 640 ? Math.max(270, H * 0.47) + inset : Math.min(H - 170, Math.max(H * 0.55, 360));
      // ...unless the newest comment would not fit whole: then the sheet grows by what it lacks (see alignThread)
      const ph = Math.round(Math.min(Math.max(base, H * 0.62), base + this.sheetGrow));
      this.sheetRoom = Math.max(base, H * 0.62) - ph;
      pn = { x: inset, y: H - ph - inset, w: W - 2 * inset, h: ph };
      // short frames: the photo takes the top edge and sits close to the sheet (every px counts at 560)
      const top = H < 640 ? Math.round(pad * 0.6) : pad;
      pr = { x: pad, y: top, w: W - 2 * pad, h: H - ph - inset - top - (H < 640 ? Math.round(pad * 0.6) : pad * 0.6) };
      // near-square small frames: a portrait photo is much larger beside a slim side panel (the bottom sheet
      // left it ~190 px tall at 560×560); take that when it clearly wins
      if (W / H >= 0.85 && W >= 520) {
        const sPad = Math.min(pad, 12);
        const pw = Math.round(Math.max(320, W * 0.56));
        const sp = { x: W - sPad - pw, y: sPad, w: pw, h: H - 2 * sPad };
        const sr = { x: sPad, y: sPad, w: W - 3 * sPad - pw, h: H - 2 * sPad };
        const A = (b: { w: number; h: number }) => {
          const f = fit(b);
          return f.iw * f.ih;
        };
        if (A(sr) > A(pr) * 1.25) {
          pn = sp;
          pr = sr;
          side = true;
        }
      }
    }
    // room for the live photo selector below the print, from the start: the photo must not jump when it appears
    const modes = this.q("modes");
    const bar = this.d.live?.offered(p) ? (H < 640 ? 44 : 56) : 0;
    const gap = bar ? Math.round(H < 640 ? 6 : 14) : 0;
    pr.h -= bar + gap;
    const { iw, ih } = fit(pr);
    Object.assign(print.style, {
      left: `${pr.x + (pr.w - iw - 2 * m) / 2}px`,
      top: `${pr.y + (pr.h - ih - 2 * m) / 2}px`,
      width: `${iw + 2 * m}px`,
      height: `${ih + 2 * m}px`,
      padding: `${m}px`,
    });
    Object.assign(modes.style, { left: `${pr.x}px`, width: `${pr.w}px`, height: `${bar}px`, top: `${pr.y + (pr.h + ih + 2 * m) / 2 + gap}px` });
    modes.classList.toggle("icons", pr.w < 420);
    // the clip lies inside the mat, also when the sheet grows and the print shrinks while it plays
    print.style.setProperty("--k-mat", `${m}px`);
    Object.assign(panel.style, { left: `${pn.x}px`, top: `${pn.y}px`, width: `${pn.w}px`, height: `${pn.h}px` });
    panel.dataset.side = side ? "right" : "bottom";
    panel.classList.toggle("compact", pn.h < 550);
    const tight = pn.h < 400;
    panel.classList.toggle("tight", tight);
    this.showMenu(false);
    panel.classList.toggle("narrow", pn.w < 420);
    // slim: the small-square side panel (≈ 320 px), where label pills size to their text
    panel.classList.toggle("slim", side && pn.w < 340);
    if (this.s.activity) this.alignThread();
  }

  private renderHeader(photo: FramePhoto) {
    const h = focusHeader(photo, this.d.now());
    this.q("kicker").textContent = h.kicker;
    this.q("title").textContent = h.title;
    this.q("meta").innerHTML =
      escapeHtml(h.meta) + (photo.isNew ? ` <span class="k-new">${escapeHtml(t("badge.newToday"))}</span>` : "");
  }

  private renderActivity() {
    const s = this.s;
    if (!s) return;
    const a = s.activity;
    const enabled = a ? a.activityEnabled : s.photo.activityEnabled;
    const panel = this.el.querySelector<HTMLElement>(".k-panel")!;
    panel.classList.toggle("off", !enabled);
    this.q("off").hidden = enabled;
    for (const k of ["likes", "thread", "chips", "form"]) this.q(k).hidden = !enabled;
    if (!enabled) return;
    const items = a?.items ?? [];
    const mine = items.find((i) => i.type === "like" && i.isMine);
    const likers = items.filter((i) => i.type === "like" && !i.isMine).map((i) => i.user.name);
    const uniq = [...new Set(likers)];
    const btn = this.q<HTMLButtonElement>("like");
    btn.classList.toggle("on", !!mine);
    btn.setAttribute("aria-pressed", String(!!mine));
    btn.querySelector("span")!.textContent = t(mine ? "action.liked" : "action.like");
    this.q("liketext").textContent = !a
      ? ""
      : mine
        ? uniq.length
          ? t("likes.youAnd", { names: joinNames(uniq) })
          : t("likes.you")
        : uniq.length
          ? t("likes.others", { names: joinNames(uniq) })
          : t("likes.none");
    const ul = this.q("comments");
    const comments = items.filter((i) => i.type === "comment");
    if (!a) {
      ul.innerHTML = `<li class="k-empty">${escapeHtml(t("focus.loading"))}</li>`;
    } else if (!comments.length) {
      ul.innerHTML = `<li class="k-empty">${escapeHtml(t("comment.none"))}</li>`;
    } else {
      ul.innerHTML = comments.map((c) => this.commentHtml(c, s.pending.has(c.id))).join("");
      this.alignThread();
    }
  }

  /**
   * Newest comments sit right above the reply controls. Older ones that do not fit are hidden whole
   * (never a half-cut author line under a fade); scrolling up still reveals them.
   */
  private alignThread() {
    const th = this.q("thread");
    const ul = this.q("comments");
    const lis = [...ul.children] as HTMLElement[];
    for (const li of lis) li.style.visibility = "";
    // a low bottom sheet (small frames) is sized for one comment, but comment heights vary by theme and
    // text: when the newest one does not fit whole, grow the sheet once by the difference
    const last = lis[lis.length - 1];
    const panel = this.el.querySelector<HTMLElement>(".k-panel")!;
    if (last && panel.dataset.side === "bottom" && th.clientHeight > 0) {
      const lack = Math.ceil(Math.max(50, last.offsetHeight) - th.clientHeight);
      if (lack > 1 && this.sheetRoom > 1) {
        this.sheetGrow += Math.min(lack, this.sheetRoom);
        this.sheetRoom = 0;
        this.layout(); // re-enters alignThread with the taller thread
        return;
      }
    }
    th.scrollTop = th.scrollHeight;
    let top = th.scrollTop;
    if (last && last.offsetTop < top) {
      // the newest comment is taller than the thread (compact side panels, or a sheet that could not grow):
      // give up its top padding before its author line, so the words stay whole
      const pt = parseFloat(getComputedStyle(last).paddingTop) || 0;
      th.scrollTop = last.offsetTop + Math.min(pt, top - last.offsetTop);
      top = th.scrollTop;
    }
    th.classList.toggle("scrolled", top > 4);
    if (top <= 4) return;
    // a comment that starts above the visible top is only partly on show: hide it until scrolled to
    // (never the newest one, which always shows)
    for (const li of lis) if (li !== last && li.offsetTop < top) li.style.visibility = "hidden";
  }

  private commentHtml(c: FrameActivity, pending: boolean): string {
    const when = pending ? t("comment.sending") : relativeTime(c.createdAt, this.d.now());
    const text = escapeHtml(c.comment ?? "").replace(/ (\S{1,3})$/u, "\u00a0$1");
    return `<li data-id="${escapeHtml(c.id)}"><span class="k-av" style="--c:${avatarColor(c.user.id)}">${escapeHtml(initials(c.user.name))}</span><div><div class="k-cn">${escapeHtml(c.user.name)}<span>${escapeHtml(when)}</span></div><div class="k-ct">${text}</div></div></li>`;
  }

  private animateLastComment() {
    const li = this.q("comments").lastElementChild as HTMLElement | null;
    if (li) void this.d.motion.animate(li, [{ opacity: 0, transform: "translateY(12px)" }, { opacity: 1, transform: "none" }], { duration: 480, easing: EASE_OUT });
    this.alignThread();
  }

  private async toggleLike(fromPhoto = false): Promise<void> {
    const s = this.s;
    if (!s || !s.activity || !s.activity.activityEnabled) return;
    this.touch();
    const mine = s.activity.items.find((i) => i.type === "like" && i.isMine);
    if (fromPhoto && mine) {
      this.bigHeart();
      return;
    }
    if (mine) {
      // only our own like can be removed
      s.activity.items = s.activity.items.filter((i) => i !== mine);
      this.renderActivity();
      try {
        await this.d.api.deleteActivity(mine.id);
        this.d.onActivityChanged(s.photo.id);
      } catch {
        if (this.s === s && s.activity) {
          s.activity.items.push(mine);
          this.renderActivity();
        }
        this.d.onError(t("error.generic"));
      }
      return;
    }
    const me = this.d.frameUser();
    const temp: FrameActivity = {
      id: `pending-like-${Date.now()}`,
      type: "like",
      assetId: s.photo.id,
      albumId: s.activity.albumId,
      comment: null,
      createdAt: this.d.now().toISOString(),
      user: me,
      isMine: true,
    };
    s.activity.items.push(temp);
    this.renderActivity();
    this.likeBurst();
    try {
      const created = await this.d.api.createActivity({ assetId: s.photo.id, type: "like" });
      if (s.activity) s.activity.items = s.activity.items.map((i) => (i === temp ? created : i));
      if (this.s === s) this.renderActivity();
      this.d.onActivityChanged(s.photo.id);
    } catch {
      if (s.activity) s.activity.items = s.activity.items.filter((i) => i !== temp);
      if (this.s === s) this.renderActivity();
      this.d.onError(t("error.generic"));
    }
  }

  private likeBurst() {
    const btn = this.q("like");
    const svg = btn.querySelector("svg")!;
    void this.d.motion.animate(
      svg,
      [{ transform: "scale(1)" }, { transform: "scale(.68)", offset: 0.18 }, { transform: "scale(1.42)", offset: 0.52 }, { transform: "scale(.94)", offset: 0.78 }, { transform: "scale(1)" }],
      { duration: 700, easing: "ease-out" },
    );
    if (this.d.motion.level() === "full") {
      const cols = ["#c23f38", "#e0806a", "#d9a441", "#a4502b", "#f0b7a4"];
      for (let i = 0; i < 12; i++) {
        const sp = document.createElement("i");
        sp.className = "k-spark";
        sp.style.background = cols[i % cols.length]!;
        btn.appendChild(sp);
        const ang = (i / 12) * Math.PI * 2 + (i % 2) * 0.2;
        const r = 30 + (i % 3) * 10;
        sp.animate(
          [
            { transform: "translate(0,0) scale(1)", opacity: 1 },
            { transform: `translate(${Math.cos(ang) * r}px, ${Math.sin(ang) * r}px) scale(.2)`, opacity: 0 },
          ],
          { duration: 700 + (i % 4) * 60, easing: "cubic-bezier(.2,.8,.3,1)" },
        ).onfinish = () => sp.remove();
      }
      const ring = document.createElement("i");
      ring.className = "k-ring";
      btn.appendChild(ring);
      ring.animate([{ transform: "scale(.4)", opacity: 0.7 }, { transform: "scale(1.6)", opacity: 0 }], { duration: 650, easing: "ease-out" }).onfinish = () =>
        ring.remove();
    }
    this.bigHeart();
  }

  private bigHeart() {
    const h = this.el.querySelector<HTMLElement>(".k-bigheart")!;
    void this.d.motion.animate(
      h,
      [
        { transform: "translate(-50%,-50%) scale(.2)", opacity: 0 },
        { transform: "translate(-50%,-50%) scale(1.15)", opacity: 0.95, offset: 0.32 },
        { transform: "translate(-50%,-50%) scale(.97)", opacity: 0.92, offset: 0.52 },
        { transform: "translate(-50%,-50%) scale(1.06)", opacity: 0 },
      ],
      { duration: 1150, easing: "cubic-bezier(.2,.8,.3,1)" },
    );
  }

  private async sendComment(text: string): Promise<void> {
    const s = this.s;
    const v = text.trim();
    if (!s || !s.activity || !v) return;
    this.touch();
    const temp: FrameActivity = {
      id: `pending-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      type: "comment",
      assetId: s.photo.id,
      albumId: s.activity.albumId,
      comment: v,
      createdAt: this.d.now().toISOString(),
      user: this.d.frameUser(),
      isMine: true,
    };
    s.activity.items.push(temp);
    s.pending.add(temp.id);
    this.renderActivity();
    this.animateLastComment();
    try {
      const created = await this.d.api.createActivity({ assetId: s.photo.id, type: "comment", comment: v });
      s.pending.delete(temp.id);
      if (s.activity) s.activity.items = s.activity.items.map((i) => (i === temp ? created : i));
      if (this.s === s) this.renderActivity();
      this.d.onActivityChanged(s.photo.id);
    } catch {
      s.pending.delete(temp.id);
      if (s.activity) s.activity.items = s.activity.items.filter((i) => i !== temp);
      if (this.s === s) this.renderActivity();
      this.d.onError(t("error.generic"));
    }
  }

  /** Live activity from someone else. Returns true if it was shown inside the open panel. */
  receive(activity: FrameActivity): boolean {
    const s = this.s;
    if (!s || !s.activity || activity.assetId !== s.photo.id) return false;
    if (s.activity.items.some((i) => i.id === activity.id)) return true;
    s.activity.items.push(activity);
    this.renderActivity();
    if (activity.type === "comment") this.animateLastComment();
    else this.bigHeart();
    return true;
  }
}

/**
 * Focus header texts. The title is the photo's own: its Immich description, else who is in it, where it was
 * taken, or the day it was taken. The album is named once, in the attribution line; it is the title only
 * when nothing else is known (and then the attribution leaves it out).
 */
export function focusHeader(photo: FramePhoto, now: Date): { kicker: string; title: string; meta: string } {
  const nb = (s: string) => s.replace(/ /g, "\u00a0");
  const people = photo.people.map((x) => x.name).filter(Boolean);
  const years = photo.takenAt ? yearsBetween(photo.takenAt, now) : null;
  const ago = years === null ? "" : years > 0 ? yearsAgoLabel(years) : t("time.thisYear");
  const date = photo.takenAt ? formatTakenDate(photo.takenAt) : "";
  const title = photo.description?.trim() || (people.length ? joinNames(people.slice(0, 3)) : photo.place?.city || date || t("focus.from", { album: photo.albumName }));
  const kicker = !photo.takenAt ? "" : title === date ? nb(ago) : `${nb(date)}\u00a0· ${nb(ago.toLowerCase())}`;
  const meta: string[] = [];
  if (photo.uploader) meta.push(t("photo.sharedBy", { name: photo.uploader.name }));
  if (title !== t("focus.from", { album: photo.albumName })) meta.push(`«${photo.albumName}»`);
  return { kicker, title, meta: meta.join(" · ") };
}
