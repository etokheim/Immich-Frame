import type { FrameNotification, OverviewPhoto, TimelineYear } from "@frame/shared";
import { formatMonthYear, formatTakenDate, relativeTime, t } from "@frame/shared/i18n";
import type { KioskApi } from "../api.js";
import type { Motion } from "./motion.js";
import type { NotificationModel } from "./notifications.js";
import { GEAR } from "./settings.js";
import { avatarColor, escapeHtml, initials } from "./util.js";

const PAGE = 60;
const NOTES_SHORT = 6;
const NOTES_LONG = 30;
const EASE_OUT = "cubic-bezier(.16,.84,.3,1)";

export interface OverviewDeps {
  chrome: HTMLElement;
  root: HTMLElement;
  api: Pick<KioskApi, "recent" | "timeline">;
  notes: NotificationModel;
  motion: Motion;
  now: () => Date;
  /** Opened: pause the slideshow, hold toasts. */
  onOpen(): void;
  /** Closed (back to the slideshow). */
  onClose(): void;
  /** Tap on a photo: open focus mode from `el`. */
  openPhoto(photo: OverviewPhoto, el: HTMLElement): void;
  isFocusOpen(): boolean;
  closeFocus(): Promise<void>;
  /** Back to the slideshow after this long without interaction (default 2 min). */
  idleMs?: number;
  /** Open this device's settings page (decision 0019); shows a gear in the header when set. */
  openSettings?: () => void;
}

const STEP_PREV = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 5.5 8 12l6.5 6.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const STEP_NEXT = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 5.5 16 12l-6.5 6.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ARROW = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l10.6-6.8a.8.8 0 0 0 0-1.4L9.2 4.5A.8.8 0 0 0 8 5.2z" fill="currentColor"/></svg>`;

/**
 * The overview ("Oversikt", decision 0014): Nyleg delt, Varsel and a year/month timeline. Engine-owned,
 * skinned with chrome variables; photos open the existing focus mode on top of it.
 */
export class OverviewHost {
  readonly el: HTMLElement;
  private scroll!: HTMLElement;
  private q!: <T extends HTMLElement = HTMLElement>(k: string) => T;
  private photos = new Map<string, OverviewPhoto>();
  private open_ = false;
  private closing = false;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private notesExpanded = false;
  private unsubscribe: (() => void) | null = null;
  private lastSource: HTMLElement | null = null;
  /** Notifications that were unread when this viewing started: they stay marked until the overview closes. */
  private freshSeqs = new Set<number>();
  // timeline paging
  private cursor: string | null = null;
  private done = false;
  private loading = false;
  private failed = false;
  private loadedAt = 0;
  private startYear: number | null = null;
  private count = 0;
  private lastMonth: { key: string; grid: HTMLElement; count: HTMLElement; n: number } | null = null;
  private io: IntersectionObserver | null = null;
  private gen = 0;

  constructor(private d: OverviewDeps) {
    const el = document.createElement("section");
    el.className = "k-ov";
    el.hidden = true;
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", t("overview.title"));
    el.innerHTML = `
      <header class="k-ov-head">
        <h1 class="k-ov-title">${escapeHtml(t("overview.title"))}</h1>
        ${d.openSettings ? `<button type="button" class="k-ov-gear" data-a="settings" aria-label="${escapeHtml(t("settings.open"))}" title="${escapeHtml(t("settings.open"))}">${GEAR}</button>` : ""}
        <button type="button" class="k-ov-back" data-a="back">${ARROW}<span>${escapeHtml(t("overview.back"))}</span></button>
      </header>
      <div class="k-ov-scroll" data-k="scroll">
        <section class="k-ov-sec" data-sec="recent">
          <div class="k-ov-hrow">
            <h2 class="k-ov-h">${escapeHtml(t("overview.recent"))}</h2>
            <span class="k-ov-steps">
              <button type="button" class="k-ov-step" data-a="strip-prev" aria-label="${escapeHtml(t("nav.prev"))}" disabled>${STEP_PREV}</button>
              <button type="button" class="k-ov-step" data-a="strip-next" aria-label="${escapeHtml(t("nav.next"))}" disabled>${STEP_NEXT}</button>
            </span>
          </div>
          <div class="k-ov-stripbox"><div class="k-ov-strip" data-k="recent"></div></div>
        </section>
        <section class="k-ov-sec" data-sec="varsel">
          <h2 class="k-ov-h">${escapeHtml(t("overview.notifications"))}<span class="k-ov-unread" data-k="unread" hidden></span></h2>
          <ul class="k-ov-notes" data-k="notes"></ul>
          <button type="button" class="k-ov-more" data-a="more-notes" hidden>${escapeHtml(t("overview.more"))}</button>
        </section>
        <section class="k-ov-sec" data-sec="timeline">
          <h2 class="k-ov-h">${escapeHtml(t("overview.timeline"))}</h2>
          <div class="k-ov-years" data-k="years" role="group" aria-label="${escapeHtml(t("overview.yearJump"))}"></div>
          <div data-k="months"></div>
          <div class="k-ov-sentinel" data-k="sentinel"></div>
        </section>
      </div>`;
    d.chrome.appendChild(el);
    this.el = el;
    this.q = <T extends HTMLElement>(k: string) => el.querySelector(`[data-k="${k}"]`) as T;
    this.scroll = this.q("scroll");

    el.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      const a = target.closest<HTMLElement>("[data-a]")?.dataset.a;
      if (a === "back") return void this.close();
      if (a === "settings") return void this.d.openSettings?.();
      if (a === "more-notes") {
        this.notesExpanded = true;
        void this.d.notes.refresh(NOTES_LONG).then(() => this.renderNotes());
        return;
      }
      if (a === "retry") return void this.loadMore();
      if (a === "strip-next" || a === "strip-prev") {
        const strip = this.q("recent");
        strip.scrollBy({ left: (a === "strip-next" ? 1 : -1) * strip.clientWidth * 0.8, behavior: this.d.motion.level() === "full" ? "smooth" : "auto" });
        return;
      }
      if (a === "newest") return this.jump(null);
      const year = target.closest<HTMLElement>("[data-year]")?.dataset.year;
      if (year !== undefined) return this.jump(year === "" ? null : Number(year));
      const ph = target.closest<HTMLElement>("[data-id]");
      if (ph) {
        const photo = this.photos.get(ph.dataset.id!);
        if (photo) {
          this.lastSource = ph.querySelector<HTMLElement>(".k-ov-img") ?? ph;
          this.d.openPhoto(photo, this.lastSource);
        }
      }
    });
    const touch = () => this.touch();
    el.addEventListener("pointerdown", touch, { passive: true });
    el.addEventListener("keydown", touch);
    this.scroll.addEventListener("scroll", touch, { passive: true });
    // the strip continues past the edge: explicit step buttons, shown only where there is more
    const strip = this.q("recent");
    strip.addEventListener("scroll", () => { touch(); this.syncStrip(); }, { passive: true });
    window.addEventListener("keydown", (e) => {
      // the settings page on top closes first
      if (e.key === "Escape" && this.open_ && !this.d.isFocusOpen() && !("settings" in this.d.root.dataset)) void this.close();
    });
  }

  get isOpen(): boolean {
    return this.open_;
  }

  /** The element a photo was opened from (focus mode flies back to it). */
  elementFor(id: string): HTMLElement | null {
    if (this.lastSource?.isConnected && this.lastSource.closest<HTMLElement>("[data-id]")?.dataset.id === id) return this.lastSource;
    const el = this.el.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
    return el?.querySelector<HTMLElement>(".k-ov-img") ?? el;
  }

  /** Reset the idle timer (also called for interaction inside focus mode opened from here). */
  touch(): void {
    if (!this.open_) return;
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.idleReturn(), this.d.idleMs ?? 120000);
  }

  private async idleReturn() {
    if (!this.open_) return;
    if (this.d.isFocusOpen()) await this.d.closeFocus();
    await this.close();
  }

  async open(section?: "varsel"): Promise<void> {
    if (this.open_) {
      if (section) this.scrollTo(section);
      this.touch();
      return;
    }
    this.open_ = true;
    this.closing = false;
    this.d.onOpen();
    this.el.hidden = false;
    this.d.root.dataset.overview = "";
    this.touch();
    this.unsubscribe = this.d.notes.subscribe(() => this.renderNotes());
    void this.loadRecent();
    // the list on screen is the list that gets marked seen
    void this.d.notes.refresh(this.notesExpanded ? NOTES_LONG : NOTES_SHORT + 1).then(() => {
      this.renderNotes();
      if (this.open_) void this.d.notes.markSeen();
    });
    this.renderNotes();
    if (!this.loadedAt || performance.now() - this.loadedAt > 5 * 60000 || this.failed) this.resetTimeline(this.startYear);
    this.observe();
    if (section) this.scrollTo(section);
    else this.scroll.scrollTop = 0;
    await this.d.motion.animate(this.el, [{ opacity: 0, transform: "translateY(18px)" }, { opacity: 1, transform: "none" }], {
      duration: 380,
      easing: EASE_OUT,
      essential: true,
    });
  }

  async close(): Promise<void> {
    if (!this.open_ || this.closing) return;
    this.closing = true;
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    (document.activeElement as HTMLElement | null)?.blur?.();
    await this.d.motion.animate(this.el, [{ opacity: 1 }, { opacity: 0, transform: "translateY(12px)" }], { duration: 260, easing: "ease-in", fill: "forwards", essential: true });
    this.el.hidden = true;
    for (const a of this.el.getAnimations()) a.cancel();
    this.io?.disconnect();
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.open_ = false;
    this.closing = false;
    this.freshSeqs.clear();
    delete this.d.root.dataset.overview;
    // bound memory on the wall tablet: a long scroll is not kept around
    if (this.count > 300) this.resetTimeline(null, false);
    this.d.onClose();
  }

  /** New notifications while the overview is showing them: refresh and mark seen. */
  async notificationsChanged(): Promise<void> {
    if (!this.open_) return;
    await this.d.notes.refresh(this.notesExpanded ? NOTES_LONG : NOTES_SHORT + 1);
    this.renderNotes();
    if (this.open_) await this.d.notes.markSeen();
  }

  private scrollTo(section: string) {
    const s = this.el.querySelector<HTMLElement>(`[data-sec="${section}"]`);
    if (s) this.scroll.scrollTop = Math.max(0, s.offsetTop - 8);
  }

  private syncStrip() {
    const strip = this.q("recent");
    const more = strip.scrollWidth - strip.clientWidth;
    this.el.querySelector<HTMLButtonElement>('[data-a="strip-prev"]')!.disabled = strip.scrollLeft < 4;
    this.el.querySelector<HTMLButtonElement>('[data-a="strip-next"]')!.disabled = more - strip.scrollLeft < 4;
    this.el.querySelector<HTMLElement>(".k-ov-steps")!.hidden = more < 4;
  }

  // ------------------------------------------------------------------ recent
  assetsChanged(ids: string[]): void {
    if (!ids.length) return;
    for (const el of this.el.querySelectorAll<HTMLElement>("[data-id]")) {
      if (ids.includes(el.dataset.id ?? "")) el.remove();
    }
    for (const id of ids) this.photos.delete(id);
    this.loadedAt = 0;
    this.resetTimeline(this.startYear, this.open_);
    if (this.open_) void this.loadRecent();
  }

  private async loadRecent() {
    const strip = this.q("recent");
    if (!strip.childElementCount) strip.innerHTML = `<p class="k-ov-note">${escapeHtml(t("overview.loading"))}</p>`;
    try {
      const { photos } = await this.d.api.recent(24);
      if (!this.open_) return;
      for (const p of photos) this.photos.set(p.id, p);
      strip.innerHTML = photos.length
        ? photos.map((p) => this.printHtml(p)).join("")
        : `<p class="k-ov-note">${escapeHtml(t("overview.recentEmpty"))}</p>`;
      strip.scrollLeft = 0;
      this.syncStrip();
    } catch {
      if (!strip.querySelector("[data-id]")) strip.innerHTML = `<p class="k-ov-note">${escapeHtml(t("overview.error"))}</p>`;
    }
  }

  private printHtml(p: OverviewPhoto): string {
    const ratio = Math.max(0.62, Math.min(1.6, p.width / Math.max(1, p.height)));
    const now = this.d.now();
    const when = p.sharedAt ? relativeTime(p.sharedAt, now) : p.takenAt ? formatTakenDate(p.takenAt) : "";
    const who = p.uploader?.name ?? "";
    const line = [who, when].filter(Boolean).join(" · ");
    return `<button type="button" class="k-ov-print" data-id="${escapeHtml(p.id)}" style="--r:${ratio.toFixed(3)}" aria-label="${escapeHtml(line || p.albumName)}">
      <span class="k-ov-img"><img src="${escapeHtml(p.src)}" alt="" loading="lazy" decoding="async"></span>
      <span class="k-ov-cap"><span class="k-ov-who">${p.isNew ? `<b class="k-ov-new">${escapeHtml(t("note.new"))}</b>` : ""}${escapeHtml(who)}</span><span class="k-ov-when">${escapeHtml(when)}</span></span>
    </button>`;
  }

  // ------------------------------------------------------------------ notifications
  private renderNotes() {
    const ul = this.q("notes");
    const notes = this.d.notes;
    const items = notes.items.slice(0, this.notesExpanded ? NOTES_LONG : NOTES_SHORT);
    const unread = items.filter((n) => n.unread || this.freshSeqs.has(n.seq)).length;
    const badge = this.q("unread");
    badge.hidden = unread === 0;
    badge.textContent = unread === 1 ? t("note.unread.one") : t("note.unread.other", { n: unread });
    for (const n of items) {
      this.photos.set(n.photo.id, n.photo);
      if (n.unread) this.freshSeqs.add(n.seq);
    }
    if (!notes.loaded) ul.innerHTML = `<li class="k-ov-note">${escapeHtml(t("overview.loading"))}</li>`;
    else if (!items.length) ul.innerHTML = `<li class="k-ov-note">${escapeHtml(t("overview.notificationsEmpty"))}</li>`;
    else ul.innerHTML = items.map((n) => this.noteHtml(n)).join("");
    this.el.querySelector<HTMLElement>('[data-a="more-notes"]')!.hidden = this.notesExpanded || notes.items.length <= NOTES_SHORT;
  }

  private noteHtml(n: FrameNotification): string {
    const name = `<b>${escapeHtml(n.user.name)}</b>`;
    const text =
      n.type === "like"
        ? escapeHtml(t("note.liked", { name: "\u0000" })).replace("\u0000", name)
        : escapeHtml(t("note.commented", { name: "\u0000", comment: n.comment ?? "" })).replace("\u0000", name);
    const fresh = n.unread || this.freshSeqs.has(n.seq);
    return `<li><button type="button" class="k-ov-noteb${fresh ? " unread" : ""}" data-id="${escapeHtml(n.photo.id)}">
      <span class="k-av" style="--c:${avatarColor(n.user.id)}">${escapeHtml(initials(n.user.name))}</span>
      <span class="k-ov-nt"><span class="k-ov-ntt">${text}</span><span class="k-ov-ntw">${fresh ? `<b class="k-ov-new">${escapeHtml(t("note.new"))}</b>` : ""}${escapeHtml(relativeTime(n.createdAt, this.d.now()))}</span></span>
      <span class="k-ov-img k-ov-nth"><img src="${escapeHtml(n.photo.thumb)}" alt="" loading="lazy" decoding="async"></span>
    </button></li>`;
  }

  // ------------------------------------------------------------------ timeline
  private resetTimeline(year: number | null, load = true) {
    this.gen++;
    this.cursor = null;
    this.done = false;
    this.loading = false;
    this.failed = false;
    this.count = 0;
    this.lastMonth = null;
    this.startYear = year;
    this.loadedAt = 0;
    this.q("months").innerHTML = "";
    this.q("sentinel").innerHTML = "";
    for (const b of this.q("years").querySelectorAll<HTMLElement>("[data-year]")) b.setAttribute("aria-pressed", String(b.dataset.year === String(year ?? "")));
    if (load) void this.loadMore();
  }

  private jump(year: number | null) {
    this.resetTimeline(year);
    const sec = this.el.querySelector<HTMLElement>('[data-sec="timeline"]')!;
    this.scroll.scrollTop = Math.max(0, sec.offsetTop - 8);
  }

  private observe() {
    if (typeof IntersectionObserver === "undefined") return;
    this.io?.disconnect();
    this.io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) void this.loadMore();
    }, { root: this.scroll, rootMargin: "0px 0px 900px 0px" });
    this.io.observe(this.q("sentinel"));
  }

  private nearEnd(): boolean {
    const s = this.q("sentinel").getBoundingClientRect();
    const r = this.scroll.getBoundingClientRect();
    return s.top < r.bottom + 900;
  }

  private async loadMore(): Promise<void> {
    if (this.loading || this.done || !this.open_) return;
    this.loading = true;
    this.failed = false;
    const gen = this.gen;
    const sentinel = this.q("sentinel");
    sentinel.innerHTML = `<span>${escapeHtml(t("overview.loading"))}</span>`;
    try {
      const page = await this.d.api.timeline(this.cursor, PAGE, this.cursor ? null : this.startYear);
      if (gen !== this.gen) return;
      if (page.years) this.renderYears(page.years);
      this.append(page.photos);
      this.cursor = page.nextCursor;
      this.done = !page.nextCursor;
      this.loadedAt = performance.now();
      sentinel.innerHTML = this.done && !this.count ? `<p class="k-ov-note">${escapeHtml(t("overview.timelineEmpty"))}</p>` : "";
    } catch {
      if (gen !== this.gen) return;
      this.failed = true;
      sentinel.innerHTML = `<p class="k-ov-note">${escapeHtml(t("overview.error"))}</p><button type="button" class="k-ov-more" data-a="retry">${escapeHtml(t("overview.retry"))}</button>`;
    } finally {
      if (gen === this.gen) this.loading = false;
    }
    // short pages leave the sentinel in view without a new intersection: keep going
    if (gen === this.gen && !this.done && !this.failed && this.open_ && this.nearEnd()) void this.loadMore();
  }

  private renderYears(years: TimelineYear[]) {
    const box = this.q("years");
    const list = years.filter((y) => y.year !== null);
    if (list.length < 2) {
      box.innerHTML = "";
      box.hidden = true;
      return;
    }
    box.hidden = false;
    const cur = String(this.startYear ?? "");
    box.innerHTML =
      `<button type="button" class="k-ov-year" data-year="" aria-pressed="${cur === ""}">${escapeHtml(t("overview.newest"))}</button>` +
      list.map((y) => `<button type="button" class="k-ov-year" data-year="${y.year}" aria-pressed="${cur === String(y.year)}">${y.year}</button>`).join("");
  }

  private append(photos: OverviewPhoto[]) {
    const months = this.q("months");
    for (const p of photos) {
      this.photos.set(p.id, p);
      const key = p.takenAt ? p.takenAt.slice(0, 7) : "undated";
      if (!this.lastMonth || this.lastMonth.key !== key) {
        const group = document.createElement("section");
        group.className = "k-ov-month";
        const label = key === "undated" ? t("overview.undated") : formatMonthYear(Number(key.slice(0, 4)), Number(key.slice(5, 7)));
        group.innerHTML = `<h3 class="k-ov-mh">${escapeHtml(label)}<span></span></h3><div class="k-ov-grid"></div>`;
        months.appendChild(group);
        this.lastMonth = { key, grid: group.querySelector(".k-ov-grid")!, count: group.querySelector("h3 span")!, n: 0 };
      }
      const b = document.createElement("button");
      b.type = "button";
      b.className = "k-ov-cell";
      b.dataset.id = p.id;
      b.setAttribute("aria-label", p.takenAt ? formatTakenDate(p.takenAt) : p.albumName);
      b.innerHTML = `<span class="k-ov-img"><img src="${escapeHtml(p.thumb)}" alt="" loading="lazy" decoding="async"></span>`;
      this.lastMonth.grid.appendChild(b);
      this.lastMonth.n++;
      this.lastMonth.count.textContent = this.lastMonth.n === 1 ? t("overview.photoCount.one") : t("overview.photoCount.other", { n: this.lastMonth.n });
      this.count++;
    }
  }
}
