import type {
  DisplayHiddenPhoto,
  FrameNotification,
  HistoryItem,
  LikedPerson,
  LikedPhoto,
  LikedSort,
  OverviewAlbum,
  OverviewPhoto,
  TimelineYear,
} from "@frame/shared";
import { formatMonthYear, formatTakenDate, joinNames, relativeTime, t } from "@frame/shared/i18n";
import type { KioskApi } from "../api.js";
import type { Motion } from "./motion.js";
import type { NotificationModel } from "./notifications.js";
import { thumbHashDataUrl } from "./thumbhash.js";
import { avatarColor, escapeHtml, initials } from "./util.js";

const PAGE = 60;
const LIKED_PAGE = 36;
const HISTORY_PAGE = 20;
/** A tab's data is refetched when it is shown again after this long (or after a change). */
const STALE_MS = 60000;
const ALBUM_NEW_MS = 7 * 86400000;
const EASE_OUT = "cubic-bezier(.16,.84,.3,1)";

export type OverviewTab = "nytt" | "album" | "likt" | "varsel" | "skjulte";
const TABS: { id: OverviewTab; label: Parameters<typeof t>[0] }[] = [
  { id: "nytt", label: "overview.tab.new" },
  { id: "album", label: "overview.tab.albums" },
  { id: "likt", label: "overview.tab.liked" },
  { id: "varsel", label: "overview.tab.notes" },
  { id: "skjulte", label: "overview.tab.hidden" },
];

export interface OverviewDeps {
  chrome: HTMLElement;
  root: HTMLElement;
  api: Pick<KioskApi, "recent" | "timeline" | "albums" | "album" | "liked" | "history" | "hidden" | "unhide">;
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
  /**
   * Per-device settings (decision 0020 leaves the slot): when set, a gear button in the header calls it.
   * Omitted until the settings page exists, so the header never shows a dead button.
   */
  openSettings?: () => void;
  /** A photo was shown on the frame again from «Skjulte». */
  onUnhidden?: (id: string) => void;
  /** Back to the slideshow after this long without interaction (default 2 min). */
  idleMs?: number;
}

const STEP_PREV = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 5.5 8 12l6.5 6.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const STEP_NEXT = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 5.5 16 12l-6.5 6.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ARROW = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l10.6-6.8a.8.8 0 0 0 0-1.4L9.2 4.5A.8.8 0 0 0 8 5.2z" fill="currentColor"/></svg>`;
const GEAR = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M19.4 13.5a7.6 7.6 0 0 0 0-3l2-1.6-2-3.4-2.4 1a7.5 7.5 0 0 0-2.6-1.5L14 2.5h-4l-.4 2.5A7.5 7.5 0 0 0 7 6.5l-2.4-1-2 3.4 2 1.6a7.6 7.6 0 0 0 0 3l-2 1.6 2 3.4 2.4-1a7.5 7.5 0 0 0 2.6 1.5l.4 2.5h4l.4-2.5a7.5 7.5 0 0 0 2.6-1.5l2.4 1 2-3.4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`;
const HEART = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7.5-4.6-9.6-9.1C.9 8.6 2.7 4.5 6.6 4.5c2.3 0 3.8 1.3 5.4 3.2 1.6-1.9 3.1-3.2 5.4-3.2 3.9 0 5.7 4.1 4.2 7.4C19.5 16.4 12 21 12 21z" fill="currentColor"/></svg>`;

const VEILED = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3l18 18M10.6 6.1A9.8 9.8 0 0 1 12 6c5 0 8.6 4.2 9.6 6a14 14 0 0 1-2.9 3.5M6.6 7.6A14.6 14.6 0 0 0 2.4 12c1 1.8 4.6 6 9.6 6 1.6 0 3-.4 4.3-1M9.9 9.9a3 3 0 0 0 4.2 4.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`;

interface PageResult<T> {
  items: T[];
  next: string | null;
}

/**
 * Cursor paging into a sentinel-terminated list (lazy, on scroll). The first page of the last good load
 * is kept: offline, the tab shows it again with a note instead of an empty error.
 */
class Pager<T> {
  private cursor: string | null = null;
  private done = false;
  private loading = false;
  private gen = 0;
  private firstPage: PageResult<T> | null = null;
  /** The query (filter, album) the kept first page belongs to: offline, never show another query's page. */
  private firstKey = "";
  private banner: HTMLElement;
  failed = false;
  count = 0;
  loadedAt = 0;

  constructor(
    private o: {
      sentinel: HTMLElement;
      fetch(cursor: string | null): Promise<PageResult<T>>;
      /** Append a page; `first` = the list was empty. */
      append(items: T[], first: boolean): void;
      clear(): void;
      empty(): string;
      active(): boolean;
      nearEnd(): boolean;
      /** Identifies the current query (default: one query per pager). */
      key?(): string;
    },
  ) {
    // offline with a kept page: the note sits above the list, where it is seen (the sentinel is at the end)
    this.banner = document.createElement("div");
    this.banner.className = "k-ov-offbar";
    this.banner.hidden = true;
    this.banner.setAttribute("role", "status");
    o.sentinel.previousElementSibling?.before(this.banner);
  }

  reset(load = true): void {
    this.gen++;
    this.cursor = null;
    this.done = false;
    this.loading = false;
    this.failed = false;
    this.count = 0;
    this.loadedAt = 0;
    this.o.clear();
    this.o.sentinel.innerHTML = "";
    this.banner.hidden = true;
    if (load) void this.more();
  }

  get stale(): boolean {
    return this.failed || !this.loadedAt || performance.now() - this.loadedAt > STALE_MS;
  }

  async more(): Promise<void> {
    if (this.loading || this.done || !this.o.active()) return;
    this.loading = true;
    this.failed = false;
    const gen = this.gen;
    const first = this.cursor === null;
    const key = this.o.key?.() ?? "";
    const sentinel = this.o.sentinel;
    sentinel.innerHTML = `<span>${escapeHtml(t("overview.loading"))}</span>`;
    try {
      const page = await this.o.fetch(this.cursor);
      if (gen !== this.gen) return;
      if (first) {
        this.firstPage = page;
        this.firstKey = key;
      }
      this.o.append(page.items, first);
      this.count += page.items.length;
      this.cursor = page.next;
      this.done = !page.next;
      this.loadedAt = performance.now();
      sentinel.innerHTML = this.done && !this.count ? `<p class="k-ov-note">${escapeHtml(this.o.empty())}</p>` : "";
    } catch {
      if (gen !== this.gen) return;
      this.failed = true;
      const cached = first && this.firstKey === key ? this.firstPage : null;
      const retry = `<button type="button" class="k-ov-more" data-a="retry">${escapeHtml(t("overview.retry"))}</button>`;
      if (cached) {
        this.o.append(cached.items, true);
        this.count += cached.items.length;
        this.done = true;
        this.banner.innerHTML = `<p class="k-ov-note">${escapeHtml(t("overview.offline"))}</p>${retry}`;
        this.banner.hidden = false;
        sentinel.innerHTML = "";
      } else sentinel.innerHTML = `<p class="k-ov-note k-ov-err">${escapeHtml(t("overview.error"))}</p>${retry}`;
    } finally {
      if (gen === this.gen) this.loading = false;
    }
    // short pages leave the sentinel in view without a new intersection: keep going
    if (gen === this.gen && !this.done && !this.failed && this.o.active() && this.o.nearEnd()) void this.more();
  }
}

/**
 * The overview ("Oversikt", decisions 0014 and 0020): tabs for new photos (recent strip + timeline),
 * albums, liked photos, a history of likes/comments/shares and the frame's hidden photos. Engine-owned,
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
  private unsubscribe: (() => void) | null = null;
  private lastSource: HTMLElement | null = null;
  private tab: OverviewTab = "nytt";
  private scrollPos = new Map<OverviewTab, number>();
  /** Notifications that were unread when this viewing started: they stay marked until the overview closes. */
  private freshSeqs = new Set<number>();
  private io: IntersectionObserver | null = null;
  // nytt: recent strip + timeline
  private cursor: string | null = null;
  private done = false;
  private loading = false;
  private failed = false;
  private loadedAt = 0;
  private recentAt = 0;
  private startYear: number | null = null;
  private count = 0;
  private lastMonth: { key: string; grid: HTMLElement; count: HTMLElement; n: number } | null = null;
  private gen = 0;
  // album
  private albums: OverviewAlbum[] | null = null;
  private albumsAt = 0;
  private albumsFailed = false;
  private albumId: string | null = null;
  private albumPager: Pager<OverviewPhoto>;
  // likt
  private who = "all";
  private sort: LikedSort = "newest";
  private people: LikedPerson[] = [];
  private likedPager: Pager<LikedPhoto>;
  // varsel
  private historyPager: Pager<HistoryItem>;
  // skjulte
  private hidden: DisplayHiddenPhoto[] | null = null;
  private hiddenAt = 0;
  private hiddenFailed = false;
  private revealed = false;

  constructor(private d: OverviewDeps) {
    const el = document.createElement("section");
    el.className = "k-ov";
    el.hidden = true;
    el.dataset.ovTab = this.tab;
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", t("overview.title"));
    const tabs = TABS.map(
      ({ id, label }) =>
        `<button type="button" role="tab" class="k-ov-tab" id="k-ov-tab-${id}" data-tab="${id}" aria-controls="k-ov-panel-${id}" aria-selected="${id === this.tab}" tabindex="${id === this.tab ? 0 : -1}"><span>${escapeHtml(t(label))}</span>${id === "varsel" ? `<b class="k-ov-tabn" data-k="tab-unread" hidden></b>` : ""}</button>`,
    ).join("");
    el.innerHTML = `
      <header class="k-ov-head">
        <h1 class="k-ov-title">${escapeHtml(t("overview.title"))}</h1>
        <div class="k-ov-tabs" role="tablist" aria-label="${escapeHtml(t("overview.tabs"))}">${tabs}</div>
        <div class="k-ov-tools">
          <button type="button" class="k-ov-gear" data-a="settings" aria-label="${escapeHtml(t("overview.settings"))}" ${d.openSettings ? "" : "hidden"}>${GEAR}</button>
          <button type="button" class="k-ov-back" data-a="back">${ARROW}<span>${escapeHtml(t("overview.back"))}</span></button>
        </div>
      </header>
      <div class="k-ov-scroll" data-k="scroll">
        <div class="k-ov-panel" role="tabpanel" id="k-ov-panel-nytt" aria-labelledby="k-ov-tab-nytt" data-panel="nytt">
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
          <section class="k-ov-sec" data-sec="timeline">
            <h2 class="k-ov-h">${escapeHtml(t("overview.timeline"))}</h2>
            <div class="k-ov-years" data-k="years" role="group" aria-label="${escapeHtml(t("overview.yearJump"))}"></div>
            <div data-k="months"></div>
            <div class="k-ov-sentinel" data-k="sentinel" data-pager="timeline"></div>
          </section>
        </div>
        <div class="k-ov-panel" role="tabpanel" id="k-ov-panel-album" aria-labelledby="k-ov-tab-album" data-panel="album" hidden>
          <div class="k-ov-sec" data-k="album-list"><div class="k-ov-albums" data-k="albums"></div></div>
          <div class="k-ov-sec" data-k="album-detail" hidden>
            <div class="k-ov-albumhead">
              <button type="button" class="k-ov-chip k-ov-backchip" data-a="albums">${STEP_PREV}<span>${escapeHtml(t("overview.allAlbums"))}</span></button>
              <h2 class="k-ov-h" data-k="album-title"></h2>
            </div>
            <div class="k-ov-grid k-ov-biggrid" data-k="album-grid"></div>
            <div class="k-ov-sentinel" data-k="album-sentinel" data-pager="album"></div>
          </div>
        </div>
        <div class="k-ov-panel" role="tabpanel" id="k-ov-panel-likt" aria-labelledby="k-ov-tab-likt" data-panel="likt" hidden>
          <div class="k-ov-sec">
            <div class="k-ov-filterbar">
              <div class="k-ov-filters" data-k="who" role="group" aria-label="${escapeHtml(t("overview.likedFilter"))}"></div>
              <div class="k-ov-seg" role="group" aria-label="${escapeHtml(t("overview.likedSort"))}">
                <button type="button" class="k-ov-segb" data-sort="newest" aria-pressed="true">${escapeHtml(t("overview.sortNewest"))}</button>
                <button type="button" class="k-ov-segb" data-sort="most" aria-pressed="false">${escapeHtml(t("overview.sortMost"))}</button>
              </div>
            </div>
            <div class="k-ov-grid k-ov-biggrid" data-k="liked"></div>
            <div class="k-ov-sentinel" data-k="liked-sentinel" data-pager="likt"></div>
          </div>
        </div>
        <div class="k-ov-panel" role="tabpanel" id="k-ov-panel-varsel" aria-labelledby="k-ov-tab-varsel" data-panel="varsel" hidden>
          <div class="k-ov-sec" data-sec="varsel">
            <ul class="k-ov-notes" data-k="notes"></ul>
            <div class="k-ov-sentinel" data-k="notes-sentinel" data-pager="varsel"></div>
          </div>
        </div>
        <div class="k-ov-panel" role="tabpanel" id="k-ov-panel-skjulte" aria-labelledby="k-ov-tab-skjulte" data-panel="skjulte" hidden>
          <div class="k-ov-sec">
            <p class="k-ov-lead">${escapeHtml(t("overview.hiddenLead"))}</p>
            <div class="k-ov-reveal" data-k="reveal" hidden>
              <button type="button" class="k-ov-more k-ov-primary" data-a="reveal" aria-pressed="false">${escapeHtml(t("overview.hiddenReveal"))}</button>
              <span data-k="reveal-hint">${escapeHtml(t("overview.hiddenRevealHint"))}</span>
            </div>
            <ul class="k-ov-hidden" data-k="hidden"></ul>
            <p class="k-ov-note" data-k="hidden-note" role="status"></p>
          </div>
        </div>
      </div>`;
    d.chrome.appendChild(el);
    this.el = el;
    this.q = <T extends HTMLElement>(k: string) => el.querySelector(`[data-k="${k}"]`) as T;
    this.scroll = this.q("scroll");

    const nearEnd = (k: string) => () => {
      const s = this.q(k).getBoundingClientRect();
      const r = this.scroll.getBoundingClientRect();
      return s.top < r.bottom + 900;
    };
    this.albumPager = new Pager<OverviewPhoto>({
      sentinel: this.q("album-sentinel"),
      fetch: async (cursor) => {
        const id = this.albumId!;
        const page = await d.api.album(id, cursor, PAGE);
        if (page.album) this.renderAlbumHead(page.album);
        return { items: page.photos, next: page.nextCursor };
      },
      append: (items) => this.appendCells(this.q("album-grid"), items),
      clear: () => (this.q("album-grid").innerHTML = ""),
      empty: () => t("overview.timelineEmpty"),
      active: () => this.open_ && this.tab === "album" && this.albumId !== null,
      key: () => this.albumId ?? "",
      nearEnd: nearEnd("album-sentinel"),
    });
    this.likedPager = new Pager<LikedPhoto>({
      sentinel: this.q("liked-sentinel"),
      fetch: async (cursor) => {
        const page = await d.api.liked(this.who, this.sort, cursor, LIKED_PAGE);
        if (page.people) {
          this.people = page.people;
          this.renderWho();
        }
        return { items: page.photos, next: page.nextCursor };
      },
      append: (items) => this.appendLiked(items),
      clear: () => (this.q("liked").innerHTML = ""),
      empty: () => this.likedEmpty(),
      active: () => this.open_ && this.tab === "likt",
      key: () => `${this.who}|${this.sort}`,
      nearEnd: nearEnd("liked-sentinel"),
    });
    this.historyPager = new Pager<HistoryItem>({
      sentinel: this.q("notes-sentinel"),
      fetch: async (cursor) => {
        const page = await d.api.history(cursor, HISTORY_PAGE);
        return { items: page.items, next: page.nextCursor };
      },
      append: (items, first) => {
        const ul = this.q("notes");
        if (first) ul.innerHTML = "";
        ul.insertAdjacentHTML("beforeend", items.map((n) => this.historyHtml(n)).join(""));
        if (first) void this.markSeen();
      },
      clear: () => (this.q("notes").innerHTML = ""),
      empty: () => t("overview.historyEmpty"),
      active: () => this.open_ && this.tab === "varsel",
      nearEnd: nearEnd("notes-sentinel"),
    });
    this.renderWho();

    el.addEventListener("click", (e) => this.onClick(e));
    el.querySelector(".k-ov-tabs")!.addEventListener("keydown", (e) => {
      const k = (e as KeyboardEvent).key;
      if (k !== "ArrowRight" && k !== "ArrowLeft") return;
      const i = TABS.findIndex((x) => x.id === this.tab);
      const next = TABS[(i + (k === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length]!.id;
      this.show(next);
      el.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
    });
    const touch = () => this.touch();
    el.addEventListener("pointerdown", touch, { passive: true });
    el.addEventListener("keydown", touch);
    this.scroll.addEventListener("scroll", touch, { passive: true });
    // the strip continues past the edge: explicit step buttons, shown only where there is more
    const strip = this.q("recent");
    strip.addEventListener("scroll", () => { touch(); this.syncStrip(); }, { passive: true });
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.open_ && !this.d.isFocusOpen()) void this.close();
    });
  }

  get isOpen(): boolean {
    return this.open_;
  }

  get activeTab(): OverviewTab {
    return this.tab;
  }

  private panel(tab = this.tab): HTMLElement {
    return this.el.querySelector<HTMLElement>(`[data-panel="${tab}"]`)!;
  }

  /** The element a photo was opened from (focus mode flies back to it). */
  elementFor(id: string): HTMLElement | null {
    if (this.lastSource?.isConnected && this.lastSource.closest<HTMLElement>("[data-id]")?.dataset.id === id) return this.lastSource;
    const el = this.panel().querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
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

  async open(section?: OverviewTab): Promise<void> {
    if (this.open_) {
      if (section) this.show(section);
      this.touch();
      return;
    }
    this.open_ = true;
    this.closing = false;
    this.d.onOpen();
    this.el.hidden = false;
    this.d.root.dataset.overview = "";
    this.touch();
    this.unsubscribe = this.d.notes.subscribe(() => this.renderTabBadge());
    this.renderTabBadge();
    this.observe();
    this.scrollPos.clear();
    this.show(section ?? "nytt", true);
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
    // hidden photos are only shown on request, each viewing
    this.revealed = false;
    // bound memory on the wall tablet: long scrolls are not kept around
    if (this.count > 300) this.resetTimeline(null, false);
    if (this.albumPager.count > 300) this.albumPager.reset(false);
    if (this.likedPager.count > 300) this.likedPager.reset(false);
    this.d.onClose();
  }

  /** Switch tab (keeps each tab's scroll position for this viewing; refetches stale data). */
  show(tab: OverviewTab, force = false): void {
    if (tab === this.tab && !force) {
      // a second tap on the active tab goes back to its top (and out of an album)
      if (tab === "album" && this.albumId) this.closeAlbum();
      this.scroll.scrollTop = 0;
      this.enter(tab);
      return;
    }
    if (tab !== this.tab) this.scrollPos.set(this.tab, this.scroll.scrollTop);
    this.tab = tab;
    this.el.dataset.ovTab = tab;
    for (const b of this.el.querySelectorAll<HTMLElement>("[data-tab]")) {
      const on = b.dataset.tab === tab;
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
    }
    for (const p of this.el.querySelectorAll<HTMLElement>("[data-panel]")) p.hidden = p.dataset.panel !== tab;
    this.el.querySelector<HTMLElement>(`[data-tab="${tab}"]`)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    this.enter(tab);
    this.scroll.scrollTop = this.scrollPos.get(tab) ?? 0;
  }

  private enter(tab: OverviewTab) {
    switch (tab) {
      case "nytt":
        if (!this.recentAt || performance.now() - this.recentAt > STALE_MS) void this.loadRecent();
        if (!this.loadedAt || performance.now() - this.loadedAt > 5 * 60000 || this.failed) this.resetTimeline(this.startYear);
        break;
      case "album":
        if (this.albumId) {
          if (this.albumPager.stale) this.albumPager.reset();
        } else if (!this.albums || this.albumsFailed || performance.now() - this.albumsAt > STALE_MS) void this.loadAlbums();
        break;
      case "likt":
        if (this.likedPager.stale) this.likedPager.reset();
        break;
      case "varsel":
        // always fresh: this is the list that gets marked seen
        this.historyPager.reset();
        break;
      case "skjulte":
        if (!this.hidden || this.hiddenFailed || performance.now() - this.hiddenAt > STALE_MS) void this.loadHidden();
        else this.renderHidden();
        break;
    }
  }

  private onClick(e: Event) {
    const target = e.target as HTMLElement;
    const a = target.closest<HTMLElement>("[data-a]")?.dataset.a;
    if (a === "back") return void this.close();
    if (a === "settings") return this.d.openSettings?.();
    if (a === "retry") return this.retry();
    if (a === "albums") return this.closeAlbum();
    if (a === "reveal") {
      this.revealed = !this.revealed;
      return this.renderHidden();
    }
    if (a === "strip-next" || a === "strip-prev") {
      const strip = this.q("recent");
      strip.scrollBy({ left: (a === "strip-next" ? 1 : -1) * strip.clientWidth * 0.8, behavior: this.d.motion.level() === "full" ? "smooth" : "auto" });
      return;
    }
    if (a === "newest") return this.jump(null);
    const tab = target.closest<HTMLElement>(".k-ov-tab")?.dataset.tab as OverviewTab | undefined;
    if (tab) return this.show(tab);
    const year = target.closest<HTMLElement>("[data-year]")?.dataset.year;
    if (year !== undefined) return this.jump(year === "" ? null : Number(year));
    const who = target.closest<HTMLElement>("[data-who]")?.dataset.who;
    if (who !== undefined) return this.setLiked(who, this.sort);
    const sort = target.closest<HTMLElement>("[data-sort]")?.dataset.sort as LikedSort | undefined;
    if (sort) return this.setLiked(this.who, sort);
    const album = target.closest<HTMLElement>("[data-album]")?.dataset.album;
    if (album) return this.openAlbum(album);
    const unhide = target.closest<HTMLElement>("[data-unhide]")?.dataset.unhide;
    if (unhide) return void this.unhide(unhide, target.closest<HTMLButtonElement>("button")!);
    const ph = target.closest<HTMLElement>("[data-id]");
    if (ph) {
      const photo = this.photos.get(ph.dataset.id!);
      if (photo) {
        this.lastSource = ph.querySelector<HTMLElement>(".k-ov-img") ?? ph;
        this.d.openPhoto(photo, this.lastSource);
      }
    }
  }

  private retry() {
    switch (this.tab) {
      case "nytt":
        return void this.loadMore();
      case "album":
        return this.albumId ? this.albumPager.reset() : void this.loadAlbums();
      case "likt":
        return this.likedPager.reset();
      case "varsel":
        return this.historyPager.reset();
      case "skjulte":
        return void this.loadHidden();
    }
  }

  // ------------------------------------------------------------------ change hooks
  /** New notifications while the overview is open: refresh «Varsel» if it is showing, and mark them seen. */
  async notificationsChanged(): Promise<void> {
    if (!this.open_) return;
    if (this.tab === "varsel") this.historyPager.reset();
  }

  /** Likes changed on a photo (focus mode): «Likt» refetches when shown. */
  activityChanged(): void {
    this.likedPager.loadedAt = 0;
    if (this.open_ && this.tab === "likt" && !this.d.isFocusOpen()) this.likedPager.reset();
  }

  /** Focus mode over the overview closed: show a like/unlike made there. */
  focusClosed(): void {
    if (this.open_ && this.tab === "likt" && !this.likedPager.loadedAt) this.likedPager.reset();
  }

  /** Photos left the frame (hidden): drop them everywhere and refetch lists when shown. */
  assetsChanged(ids: string[]): void {
    if (!ids.length) return;
    for (const el of this.el.querySelectorAll<HTMLElement>("[data-id]")) {
      if (ids.includes(el.dataset.id ?? "")) el.remove();
    }
    for (const id of ids) this.photos.delete(id);
    this.invalidate();
    if (this.open_) this.enter(this.tab);
  }

  private invalidate() {
    this.loadedAt = 0;
    this.recentAt = 0;
    this.albumsAt = 0;
    this.albumPager.loadedAt = 0;
    this.likedPager.loadedAt = 0;
    this.hiddenAt = 0;
  }

  private renderTabBadge() {
    const n = this.d.notes.unread;
    const b = this.q("tab-unread");
    b.hidden = n === 0;
    b.textContent = String(n);
    b.setAttribute("aria-label", n === 1 ? t("note.unread.one") : t("note.unread.other", { n }));
  }

  private async markSeen() {
    if (!this.open_ || this.tab !== "varsel") return;
    // the badge count comes from the model: bring it up to date with the list on screen first
    await this.d.notes.refresh(1);
    if (this.open_ && this.tab === "varsel") await this.d.notes.markSeen();
  }

  private observe() {
    if (typeof IntersectionObserver === "undefined") return;
    this.io?.disconnect();
    this.io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const which = (e.target as HTMLElement).dataset.pager;
        if (which === "timeline" && this.tab === "nytt") void this.loadMore();
        else if (which === "album" && this.tab === "album") void this.albumPager.more();
        else if (which === "likt" && this.tab === "likt") void this.likedPager.more();
        else if (which === "varsel" && this.tab === "varsel") void this.historyPager.more();
      }
    }, { root: this.scroll, rootMargin: "0px 0px 900px 0px" });
    for (const s of this.el.querySelectorAll("[data-pager]")) this.io.observe(s);
  }

  private syncStrip() {
    const strip = this.q("recent");
    const more = strip.scrollWidth - strip.clientWidth;
    this.el.querySelector<HTMLButtonElement>('[data-a="strip-prev"]')!.disabled = strip.scrollLeft < 4;
    this.el.querySelector<HTMLButtonElement>('[data-a="strip-next"]')!.disabled = more - strip.scrollLeft < 4;
    this.el.querySelector<HTMLElement>(".k-ov-steps")!.hidden = more < 4;
  }

  private cellHtml(p: OverviewPhoto, extra = "", label?: string): string {
    this.photos.set(p.id, p);
    const aria = label ?? (p.takenAt ? formatTakenDate(p.takenAt) : p.albumName);
    return `<button type="button" class="k-ov-cell" data-id="${escapeHtml(p.id)}" aria-label="${escapeHtml(aria)}"><span class="k-ov-img"><img src="${escapeHtml(p.thumb)}" alt="" loading="lazy" decoding="async"></span>${extra}</button>`;
  }

  private appendCells(grid: HTMLElement, items: OverviewPhoto[]) {
    grid.insertAdjacentHTML("beforeend", items.map((p) => this.cellHtml(p)).join(""));
  }

  // ------------------------------------------------------------------ nytt: recent strip
  private async loadRecent() {
    const strip = this.q("recent");
    if (!strip.childElementCount) strip.innerHTML = `<p class="k-ov-note">${escapeHtml(t("overview.loading"))}</p>`;
    try {
      const { photos } = await this.d.api.recent(24);
      if (!this.open_) return;
      this.recentAt = performance.now();
      strip.innerHTML = photos.length
        ? photos.map((p) => this.printHtml(p)).join("")
        : `<p class="k-ov-note">${escapeHtml(t("overview.recentEmpty"))}</p>`;
      strip.scrollLeft = 0;
      this.syncStrip();
    } catch {
      if (!strip.querySelector("[data-id]")) strip.innerHTML = `<p class="k-ov-note k-ov-err">${escapeHtml(t("overview.error"))}</p>`;
    }
  }

  private printHtml(p: OverviewPhoto): string {
    this.photos.set(p.id, p);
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

  // ------------------------------------------------------------------ nytt: timeline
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

  private nearEnd(): boolean {
    const s = this.q("sentinel").getBoundingClientRect();
    const r = this.scroll.getBoundingClientRect();
    return s.top < r.bottom + 900;
  }

  private async loadMore(): Promise<void> {
    if (this.loading || this.done || !this.open_ || this.tab !== "nytt") return;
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
      sentinel.innerHTML = `<p class="k-ov-note k-ov-err">${escapeHtml(t("overview.error"))}</p><button type="button" class="k-ov-more" data-a="retry">${escapeHtml(t("overview.retry"))}</button>`;
    } finally {
      if (gen === this.gen) this.loading = false;
    }
    if (gen === this.gen && !this.done && !this.failed && this.open_ && this.tab === "nytt" && this.nearEnd()) void this.loadMore();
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
      const key = p.takenAt ? p.takenAt.slice(0, 7) : "undated";
      if (!this.lastMonth || this.lastMonth.key !== key) {
        const group = document.createElement("section");
        group.className = "k-ov-month";
        const label = key === "undated" ? t("overview.undated") : formatMonthYear(Number(key.slice(0, 4)), Number(key.slice(5, 7)));
        group.innerHTML = `<h3 class="k-ov-mh">${escapeHtml(label)}<span></span></h3><div class="k-ov-grid"></div>`;
        months.appendChild(group);
        this.lastMonth = { key, grid: group.querySelector(".k-ov-grid")!, count: group.querySelector("h3 span")!, n: 0 };
      }
      this.lastMonth.grid.insertAdjacentHTML("beforeend", this.cellHtml(p));
      this.lastMonth.n++;
      this.lastMonth.count.textContent = this.lastMonth.n === 1 ? t("overview.photoCount.one") : t("overview.photoCount.other", { n: this.lastMonth.n });
      this.count++;
    }
  }

  // ------------------------------------------------------------------ album
  private async loadAlbums() {
    const box = this.q("albums");
    if (!this.albums) box.innerHTML = `<p class="k-ov-note">${escapeHtml(t("overview.loading"))}</p>`;
    try {
      const { albums } = await this.d.api.albums();
      this.albums = albums;
      this.albumsAt = performance.now();
      this.albumsFailed = false;
      this.renderAlbums();
    } catch {
      this.albumsFailed = true;
      if (this.albums) this.renderAlbums(true);
      else box.innerHTML = `<p class="k-ov-note k-ov-err">${escapeHtml(t("overview.error"))}</p><button type="button" class="k-ov-more" data-a="retry">${escapeHtml(t("overview.retry"))}</button>`;
    }
  }

  private renderAlbums(offline = false) {
    const box = this.q("albums");
    const albums = this.albums ?? [];
    const now = this.d.now().getTime();
    if (!albums.length) {
      box.innerHTML = `<p class="k-ov-note">${escapeHtml(t("overview.albumsEmpty"))}</p>`;
      return;
    }
    box.innerHTML =
      (offline ? `<div class="k-ov-offbar k-ov-wide" role="status"><p class="k-ov-note">${escapeHtml(t("overview.offline"))}</p><button type="button" class="k-ov-more" data-a="retry">${escapeHtml(t("overview.retry"))}</button></div>` : "") +
      albums
        .map((a) => {
          const isNew = !!a.latestSharedAt && now - Date.parse(a.latestSharedAt) < ALBUM_NEW_MS;
          const count = a.count === 1 ? t("overview.photoCount.one") : t("overview.photoCount.other", { n: a.count });
          const ph = a.cover?.thumbhash ? thumbHashDataUrl(a.cover.thumbhash) : null;
          return `<button type="button" class="k-ov-album" data-album="${escapeHtml(a.id)}" aria-label="${escapeHtml(`${a.name}, ${count}`)}">
            <span class="k-ov-img k-ov-cover"${ph ? ` style="background-image:url(${ph})"` : ""}>${a.cover ? `<img src="${escapeHtml(a.cover.thumb)}" alt="" loading="lazy" decoding="async">` : ""}</span>
            <span class="k-ov-aname">${escapeHtml(a.name)}</span>
            <span class="k-ov-acount">${isNew ? `<b class="k-ov-new">${escapeHtml(t("overview.albumNew"))}</b>` : ""}${escapeHtml(count)}</span>
          </button>`;
        })
        .join("");
  }

  private openAlbum(id: string) {
    this.albumId = id;
    this.scrollPos.set("album", this.scroll.scrollTop);
    const a = this.albums?.find((x) => x.id === id);
    this.q("album-title").textContent = a?.name ?? "";
    this.q("album-list").hidden = true;
    this.q("album-detail").hidden = false;
    this.el.dataset.ovAlbum = "";
    this.scroll.scrollTop = 0;
    this.albumPager.reset();
  }

  private closeAlbum() {
    this.albumId = null;
    this.albumPager.reset(false);
    this.q("album-list").hidden = false;
    this.q("album-detail").hidden = true;
    delete this.el.dataset.ovAlbum;
    this.scroll.scrollTop = this.scrollPos.get("album") ?? 0;
    if (!this.albums || performance.now() - this.albumsAt > STALE_MS) void this.loadAlbums();
  }

  private renderAlbumHead(a: OverviewAlbum) {
    const count = a.count === 1 ? t("overview.photoCount.one") : t("overview.photoCount.other", { n: a.count });
    this.q("album-title").innerHTML = `${escapeHtml(a.name)}<span class="k-ov-hcount">${escapeHtml(count)}</span>`;
  }

  // ------------------------------------------------------------------ likt
  private setLiked(who: string, sort: LikedSort) {
    if (who === this.who && sort === this.sort) return;
    this.who = who;
    this.sort = sort;
    this.renderWho();
    for (const b of this.el.querySelectorAll<HTMLElement>("[data-sort]")) b.setAttribute("aria-pressed", String(b.dataset.sort === sort));
    this.likedPager.reset();
  }

  private renderWho() {
    const chips: { id: string; label: string; n?: number }[] = [
      { id: "all", label: t("overview.likedAll") },
      { id: "mine", label: t("overview.likedMine") },
      ...this.people.filter((p) => !p.isMine).map((p) => ({ id: p.id, label: p.name, n: p.count })),
    ];
    if (!chips.some((c) => c.id === this.who)) chips.push({ id: this.who, label: this.who });
    this.q("who").innerHTML = chips
      .map(
        (c) =>
          `<button type="button" class="k-ov-chip" data-who="${escapeHtml(c.id)}" aria-pressed="${c.id === this.who}">${
            c.n !== undefined ? `<span class="k-av" style="--c:${avatarColor(c.id)}" aria-hidden="true">${escapeHtml(initials(c.label))}</span>` : ""
          }<span>${escapeHtml(c.label)}</span></button>`,
      )
      .join("");
  }

  private likedEmpty(): string {
    if (this.who === "mine") return t("overview.likedMineEmpty");
    if (this.who === "all") return t("overview.likedEmpty");
    const p = this.people.find((x) => x.id === this.who);
    return t("overview.likedPersonEmpty", { name: p?.name ?? "" });
  }

  private appendLiked(items: LikedPhoto[]) {
    const html = items.map((p) => {
      const names = joinNames(p.likedBy.map((u) => (u.isMine ? t("overview.likedMine") : u.name)));
      const label = p.likes > p.likedBy.length ? t("overview.likes.other", { n: p.likes }) : t("overview.likedBy", { names });
      return this.cellHtml(p, `<span class="k-ov-likes">${HEART}<span>${p.likes}</span></span>`, label);
    });
    this.q("liked").insertAdjacentHTML("beforeend", html.join(""));
  }

  // ------------------------------------------------------------------ varsel
  private historyHtml(n: HistoryItem): string {
    const now = this.d.now();
    if (n.kind === "share") {
      const first = n.photos[0];
      for (const p of n.photos) this.photos.set(p.id, p);
      const user = n.user;
      const head = user
        ? escapeHtml(t(n.count === 1 ? "overview.shared.one" : "overview.shared.other", { name: "\u0000", n: n.count })).replace("\u0000", `<b>${escapeHtml(user.name)}</b>`)
        : escapeHtml(t(n.count === 1 ? "overview.sharedNoName.one" : "overview.sharedNoName.other", { n: n.count }));
      const where = n.albumName ? ` ${escapeHtml(t("overview.inAlbum", { album: n.albumName }))}` : "";
      const thumbs = n.photos
        .slice(0, 3)
        .map((p) => `<span class="k-ov-img k-ov-nth"><img src="${escapeHtml(p.thumb)}" alt="" loading="lazy" decoding="async"></span>`)
        .join("");
      return `<li><button type="button" class="k-ov-noteb k-ov-share" data-kind="share"${first ? ` data-id="${escapeHtml(first.id)}"` : ""}>
        <span class="k-av${user ? "" : " k-av-anon"}" style="--c:${avatarColor(user?.id ?? n.id)}">${escapeHtml(initials(user?.name ?? "+"))}</span>
        <span class="k-ov-nt"><span class="k-ov-ntt">${head}${where}</span><span class="k-ov-ntw">${escapeHtml(relativeTime(n.createdAt, now))}</span></span>
        <span class="k-ov-nths">${thumbs}</span>
      </button></li>`;
    }
    const note = n as Omit<FrameNotification, "type"> & { kind: "like" | "comment" };
    this.photos.set(note.photo.id, note.photo);
    if (note.unread) this.freshSeqs.add(note.seq);
    const name = `<b>${escapeHtml(note.user.name)}</b>`;
    const text =
      note.kind === "like"
        ? escapeHtml(t("note.liked", { name: "\u0000" })).replace("\u0000", name)
        : escapeHtml(t("note.commented", { name: "\u0000", comment: note.comment ?? "" })).replace("\u0000", name);
    const fresh = note.unread || this.freshSeqs.has(note.seq);
    return `<li><button type="button" class="k-ov-noteb${fresh ? " unread" : ""}" data-kind="${note.kind}" data-id="${escapeHtml(note.photo.id)}">
      <span class="k-av" style="--c:${avatarColor(note.user.id)}">${escapeHtml(initials(note.user.name))}</span>
      <span class="k-ov-nt"><span class="k-ov-ntt">${text}</span><span class="k-ov-ntw">${fresh ? `<b class="k-ov-new">${escapeHtml(t("note.new"))}</b>` : ""}${escapeHtml(relativeTime(note.createdAt, now))}</span></span>
      <span class="k-ov-img k-ov-nth"><img src="${escapeHtml(note.photo.thumb)}" alt="" loading="lazy" decoding="async"></span>
    </button></li>`;
  }

  // ------------------------------------------------------------------ skjulte
  private async loadHidden() {
    const note = this.q("hidden-note");
    if (!this.hidden) note.textContent = t("overview.loading");
    try {
      this.hidden = await this.d.api.hidden();
      this.hiddenAt = performance.now();
      this.hiddenFailed = false;
      this.renderHidden();
    } catch {
      this.hiddenFailed = true;
      if (this.hidden) {
        this.renderHidden();
        note.textContent = t("overview.offline");
      } else note.textContent = t("overview.error");
    }
  }

  private renderHidden() {
    const list = this.hidden ?? [];
    const ul = this.q("hidden");
    this.q("reveal").hidden = !list.some((h) => h.thumb);
    // the toggle stays after revealing, so the photos can be veiled again without leaving the tab
    const toggle = this.q("reveal").querySelector<HTMLButtonElement>('[data-a="reveal"]')!;
    toggle.textContent = t(this.revealed ? "overview.hiddenVeil" : "overview.hiddenReveal");
    toggle.setAttribute("aria-pressed", String(this.revealed));
    toggle.classList.toggle("k-ov-primary", !this.revealed);
    this.q("reveal-hint").hidden = this.revealed;
    this.q("hidden-note").textContent = list.length ? "" : t("overview.hiddenEmpty");
    ul.innerHTML = list
      .map((h) => {
        const when = h.takenAt ? formatTakenDate(h.takenAt.slice(0, 10)) : t("overview.undated");
        const meta = [h.thumb ? h.albumName : t("overview.hiddenGone"), t(h.source === "display" ? "overview.hiddenByDisplay" : "overview.hiddenByAdmin")]
          .filter(Boolean)
          .join(" · ");
        const ph = h.thumbhash ? thumbHashDataUrl(h.thumbhash) : null;
        const img = this.revealed && h.thumb ? `<img src="${escapeHtml(h.thumb)}" alt="" loading="lazy" decoding="async">` : this.revealed ? "" : VEILED;
        return `<li class="k-ov-hid" data-asset="${escapeHtml(h.assetId)}">
          <span class="k-ov-img k-ov-hthumb${this.revealed ? "" : " veiled"}"${ph ? ` style="background-image:url(${ph})"` : ""}>${img}</span>
          <span class="k-ov-hmeta"><span class="k-ov-hdate">${escapeHtml(when)}</span><span class="k-ov-hsub">${escapeHtml(meta)}</span></span>
          <button type="button" class="k-ov-more k-ov-unhide" data-unhide="${escapeHtml(h.assetId)}" aria-label="${escapeHtml(t("overview.unhideLabel", { when }))}">${escapeHtml(t("overview.unhide"))}</button>
        </li>`;
      })
      .join("");
  }

  private async unhide(id: string, button: HTMLButtonElement) {
    if (button.disabled) return;
    button.disabled = true;
    try {
      await this.d.api.unhide(id);
      this.hidden = (this.hidden ?? []).filter((h) => h.assetId !== id);
      this.invalidate();
      this.hiddenAt = performance.now();
      this.renderHidden();
      this.d.onUnhidden?.(id);
    } catch {
      button.disabled = false;
      this.q("hidden-note").textContent = t("overview.unhideError");
    }
  }
}
