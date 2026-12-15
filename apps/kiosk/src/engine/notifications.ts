import type { FrameNotification, NotificationList } from "@frame/shared";
import type { NotificationState } from "@frame/theme-api";
import type { KioskApi } from "../api.js";

/**
 * Engine-level unread model for likes/comments by others (decision 0013). The server owns the truth
 * (per frame, shared by every display); this mirrors it from `GET /notifications` and the
 * `notifications` SSE event, and marks the list seen when the overview shows it.
 */
export class NotificationModel {
  unread = 0;
  latestSeq = 0;
  items: FrameNotification[] = [];
  /** Items fetched at least once (the overview shows a loading line before that). */
  loaded = false;
  private listeners = new Set<() => void>();
  private refreshing: Promise<void> | null = null;

  constructor(private api: Pick<KioskApi, "notifications" | "markSeen">) {}

  get state(): NotificationState {
    return { unread: this.unread, latest: this.items[0] ?? null };
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const l of this.listeners) {
      try {
        l();
      } catch (err) {
        console.error(err);
      }
    }
  }

  private apply(list: NotificationList) {
    this.items = list.items;
    this.unread = list.unread;
    this.latestSeq = list.latestSeq;
    this.loaded = true;
    this.emit();
  }

  /** Fetch the newest `limit` items and the counts. Concurrent calls share one request. */
  refresh(limit = 30): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.api
      .notifications(limit)
      .then((l) => this.apply(l))
      .catch(() => {
        /* offline: keep what we have */
      })
      .finally(() => {
        this.refreshing = null;
      });
    return this.refreshing;
  }

  /** SSE: the server's unread count changed. Returns true when there is something newer than the list. */
  onEvent(unread: number, latestSeq: number): boolean {
    const newer = latestSeq !== this.latestSeq || (this.items[0]?.seq ?? 0) !== latestSeq;
    this.unread = unread;
    this.latestSeq = latestSeq;
    this.emit();
    return newer;
  }

  /**
   * Mark everything up to the newest known item seen (the overview is showing it). The items keep their
   * `unread` flag for this viewing so the viewer can still tell which ones are new.
   */
  async markSeen(): Promise<void> {
    const upTo = Math.max(this.latestSeq, this.items[0]?.seq ?? 0);
    if (!upTo || this.unread === 0) return;
    this.unread = 0;
    this.emit();
    try {
      await this.api.markSeen(upTo);
    } catch {
      /* the next refresh brings the server's count back */
    }
  }
}
