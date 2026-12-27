import type { AppearanceMode, DeviceOverrides, DeviceOverridesPatch, EveningMode, FrameSettings, KioskDevice, MotionLevel, Scheme, Tempo } from "@frame/shared";
import { APPEARANCE_MODES, EVENING_MODES } from "@frame/shared";
import { t, type MessageKey } from "@frame/shared/i18n";
import type { Motion } from "./motion.js";
import { escapeHtml } from "./util.js";

const EASE_OUT = "cubic-bezier(.16,.84,.3,1)";
const ARROW = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l10.6-6.8a.8.8 0 0 0 0-1.4L9.2 4.5A.8.8 0 0 0 8 5.2z" fill="currentColor"/></svg>`;
/** Gear icon for the overview header (exported so the overview can reuse it). */
export const GEAR = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8Zm8.1 4.6-.1-2.4 2-1.6-2-3.4-2.4.8a8 8 0 0 0-2-1.2L15 2.9h-4l-.6 2.5a8 8 0 0 0-2 1.2L6 5.8 4 9.2l2 1.6a8 8 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-.8a8 8 0 0 0 2 1.2l.6 2.5h4l.6-2.5a8 8 0 0 0 2-1.2l2.4.8 2-3.4-1.9-1.4Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`;

export interface SettingsTheme {
  id: string;
  name: string;
  schemes: readonly Scheme[];
  /** Offered in the theme row (main themes); the others only name an inherited or HA theme. */
  main: boolean;
}

/** What the page shows as "now" (resolved by the kiosk). */
export interface SettingsState {
  /** Appearance the current theme shows. */
  scheme: Scheme;
  evening: boolean;
  /** Theme that has the wall now (may be a content-matched or evening theme). */
  themeId: string | null;
  /** HA's frame-wide `evening` command, if set. */
  haEvening: boolean | null;
  /** HA's frame-wide `theme` command, if set. */
  haTheme: string | null;
  /** A change has not reached the server yet. */
  pending: boolean;
  /** Cannot save (admin preview / no device id): the page is read-only. */
  readOnly: boolean;
}

export interface SettingsDeps {
  chrome: HTMLElement;
  root: HTMLElement;
  motion: Motion;
  themes: () => SettingsTheme[];
  /** The frame's shared defaults (what «Standard» inherits). */
  defaults: () => FrameSettings;
  device: () => KioskDevice | null;
  state: () => SettingsState;
  onChange(patch: DeviceOverridesPatch): void;
  onRename(name: string): void;
  onOpen(): void;
  onClose(): void;
  /** Any interaction (keeps an overview underneath awake). */
  onActivity?(): void;
  timeZones?: () => string[];
  /** Back to the slideshow after this long without interaction (default 2 min). */
  idleMs?: number;
}

type Row<K extends keyof DeviceOverrides> = {
  key: K;
  label: MessageKey;
  hint?: MessageKey;
  options: Array<{ value: NonNullable<DeviceOverrides[K]>; label: string }>;
  fmt: (v: NonNullable<DeviceOverrides[K]>) => string;
};

const TEMPOS: Tempo[] = ["roleg", "normal", "livleg"];
const MOTIONS: MotionLevel[] = ["full", "redusert", "ingen"];
const DIMS = [1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4];
const pct = (v: number) => `${Math.round(v * 100)} %`;

/**
 * Per-device settings page («Innstillingar», decision 0019). Engine-owned, full screen, touch first,
 * skinned with the chrome variables like the overview. Every choice applies at once and is saved as an
 * override of this device; «Standard» clears it so the device follows the frame's shared setting again.
 */
export class SettingsHost {
  readonly el: HTMLElement;
  private rows: HTMLElement;
  private status: HTMLElement;
  private nameInput: HTMLInputElement;
  private open_ = false;
  private closing = false;
  private idle: ReturnType<typeof setTimeout> | null = null;

  constructor(private d: SettingsDeps) {
    const el = document.createElement("section");
    el.className = "k-set";
    el.hidden = true;
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", t("settings.title"));
    el.innerHTML = `
      <header class="k-ov-head k-set-head">
        <h1 class="k-ov-title">${escapeHtml(t("settings.title"))}</h1>
        <button type="button" class="k-ov-back" data-a="back">${ARROW}<span>${escapeHtml(t("settings.back"))}</span></button>
      </header>
      <div class="k-ov-scroll k-set-scroll">
        <div class="k-set-body">
          <p class="k-set-lead">${escapeHtml(t("settings.lead"))}</p>
          <label class="k-set-row k-set-name">
            <span class="k-set-h">${escapeHtml(t("settings.name"))}</span>
            <input type="text" maxlength="60" autocomplete="off" spellcheck="false" data-k="name">
          </label>
          <p class="k-set-status" data-k="status" role="status"></p>
          <div data-k="rows"></div>
          <button type="button" class="k-set-reset" data-a="reset">${escapeHtml(t("settings.reset"))}</button>
        </div>
      </div>`;
    d.chrome.appendChild(el);
    this.el = el;
    this.rows = el.querySelector<HTMLElement>('[data-k="rows"]')!;
    this.status = el.querySelector<HTMLElement>('[data-k="status"]')!;
    this.nameInput = el.querySelector<HTMLInputElement>('[data-k="name"]')!;

    el.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      const b = target.closest<HTMLElement>("[data-a]");
      if (!b) return;
      const a = b.dataset.a;
      if (a === "back") return void this.close();
      if (this.d.state().readOnly) return;
      if (a === "reset") return this.d.onChange({ themeId: null, appearance: null, evening: null, dim: null, tempo: null, motion: null, livePhotos: null, timeZone: null });
      if (a === "set") {
        const key = b.dataset.key as keyof DeviceOverrides;
        const raw = b.dataset.v ?? "";
        const value = raw === "" ? null : key === "dim" ? Number(raw) : key === "livePhotos" ? raw === "true" : raw;
        this.d.onChange({ [key]: value } as DeviceOverridesPatch);
      }
    });
    el.addEventListener("change", (e) => {
      const target = e.target as HTMLElement;
      if (this.d.state().readOnly) return;
      if (target === this.nameInput) {
        const name = this.nameInput.value.trim();
        if (name && name !== this.d.device()?.name) this.d.onRename(name.slice(0, 60));
        else this.nameInput.value = this.d.device()?.name ?? "";
      } else if (target instanceof HTMLSelectElement && target.dataset.key === "timeZone") {
        this.d.onChange({ timeZone: target.value || null });
      }
    });
    this.nameInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") this.nameInput.blur();
    });
    const touch = () => this.touch();
    el.addEventListener("pointerdown", touch, { passive: true });
    el.addEventListener("keydown", touch);
    el.querySelector(".k-set-scroll")!.addEventListener("scroll", touch, { passive: true });
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.open_ && document.activeElement !== this.nameInput) void this.close();
    });
  }

  get isOpen(): boolean {
    return this.open_;
  }

  touch(): void {
    if (!this.open_) return;
    this.d.onActivity?.();
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.close(), this.d.idleMs ?? 120000);
  }

  async open(): Promise<void> {
    if (this.open_) return this.touch();
    this.open_ = true;
    this.closing = false;
    this.d.onOpen();
    this.render();
    this.el.hidden = false;
    this.d.root.dataset.settings = "";
    (this.el.querySelector(".k-set-scroll") as HTMLElement).scrollTop = 0;
    this.touch();
    await this.d.motion.animate(this.el, [{ opacity: 0, transform: "translateY(18px)" }, { opacity: 1, transform: "none" }], {
      duration: 340,
      easing: EASE_OUT,
      essential: true,
    });
  }

  async close(): Promise<void> {
    if (!this.open_ || this.closing) return;
    this.closing = true;
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    if (document.activeElement === this.nameInput) this.nameInput.blur();
    await this.d.motion.animate(this.el, [{ opacity: 1 }, { opacity: 0, transform: "translateY(12px)" }], { duration: 240, easing: "ease-in", fill: "forwards", essential: true });
    this.el.hidden = true;
    for (const a of this.el.getAnimations()) a.cancel();
    this.open_ = false;
    this.closing = false;
    delete this.d.root.dataset.settings;
    this.d.onClose();
  }

  /** Re-render after a change (device record, frame defaults, resolved state). */
  refresh(): void {
    if (this.open_) this.render();
  }

  private render(): void {
    const dev = this.d.device();
    const o: DeviceOverrides = dev?.overrides ?? {};
    const def = this.d.defaults();
    const st = this.d.state();
    const themes = this.d.themes();
    const themeName = (id: string) => themes.find((x) => x.id === id)?.name ?? id;
    if (document.activeElement !== this.nameInput) this.nameInput.value = dev?.name ?? "";
    this.nameInput.disabled = st.readOnly;
    this.el.toggleAttribute("data-readonly", st.readOnly);

    const schemeLabel = (s: Scheme) => t(s === "dark" ? "settings.scheme.dark" : "settings.scheme.light");
    const lines = [
      t("settings.nowScheme", { scheme: schemeLabel(st.scheme) }),
      t(st.evening ? "settings.nowEveningOn" : "settings.nowEveningOff"),
    ];
    if (st.readOnly) lines.push(t("settings.readOnly"));
    else if (st.pending) lines.push(t("settings.pending"));
    this.status.innerHTML = lines.map((l) => `<span>${escapeHtml(l)}</span>`).join("");

    const effTheme = o.themeId ?? def.themeId;
    const schemes = themes.find((x) => x.id === effTheme)?.schemes ?? [];
    const rows: string[] = [];
    rows.push(this.rowHtml({
      key: "themeId", label: "settings.theme",
      options: themes.filter((x) => x.main).map((x) => ({ value: x.id, label: x.name })),
      fmt: themeName,
    }, o, def.themeId, st.haTheme ? t("settings.haTheme", { theme: themeName(st.haTheme) }) : null));
    rows.push(this.rowHtml<"appearance">({
      key: "appearance", label: "settings.appearance", hint: "settings.appearanceHint",
      options: APPEARANCE_MODES.map((m) => ({ value: m, label: t(`settings.appearance.${m}` as MessageKey) })),
      fmt: (m: AppearanceMode) => t(`settings.appearance.${m}` as MessageKey),
    }, o, def.appearance?.mode ?? "schedule", schemes.length === 1 ? t("settings.oneScheme", { theme: themeName(effTheme), scheme: schemeLabel(schemes[0]!) }) : null));
    rows.push(this.rowHtml<"evening">({
      key: "evening", label: "settings.evening", hint: "settings.eveningHint",
      options: EVENING_MODES.map((m) => ({ value: m, label: t(`settings.evening.${m}` as MessageKey) })),
      fmt: (m: EveningMode) => t(`settings.evening.${m}` as MessageKey),
    }, o, def.evening.mode, st.haEvening === null ? null : t(st.haEvening ? "settings.haEveningOn" : "settings.haEveningOff")));
    rows.push(this.rowHtml<"dim">({
      key: "dim", label: "settings.dim", hint: "settings.dimHint",
      options: DIMS.map((v) => ({ value: v, label: pct(v) })),
      fmt: pct,
    }, o, def.evening.dim, null));
    rows.push(this.rowHtml<"tempo">({
      key: "tempo", label: "settings.tempo", hint: "settings.tempoHint",
      options: TEMPOS.map((v) => ({ value: v, label: t(`settings.tempo.${v}` as MessageKey) })),
      fmt: (v: Tempo) => t(`settings.tempo.${v}` as MessageKey),
    }, o, def.tempo, null));
    rows.push(this.rowHtml<"motion">({
      key: "motion", label: "settings.motion", hint: "settings.motionHint",
      options: MOTIONS.map((v) => ({ value: v, label: t(`settings.motion.${v}` as MessageKey) })),
      fmt: (v: MotionLevel) => t(`settings.motion.${v}` as MessageKey),
    }, o, def.motion, null));
    const onOff = (v: boolean) => t(v ? "settings.livePhotos.on" : "settings.livePhotos.off");
    rows.push(this.rowHtml<"livePhotos">({
      key: "livePhotos", label: "settings.livePhotos", hint: "settings.livePhotosHint",
      options: [true, false].map((v) => ({ value: v, label: onOff(v) })),
      fmt: onOff,
    }, o, def.livePhotos ?? false, (o.motion ?? def.motion) === "ingen" && (o.livePhotos ?? def.livePhotos) ? t("settings.livePhotosStill") : null));
    rows.push(this.zoneHtml(o, def.timeZone));
    this.rows.innerHTML = rows.join("");
    for (const b of this.el.querySelectorAll<HTMLButtonElement | HTMLSelectElement>(".k-set-opt, .k-set-zone, .k-set-reset")) b.disabled = st.readOnly;
  }

  private rowHtml<K extends keyof DeviceOverrides>(r: Row<K>, o: DeviceOverrides, inherited: NonNullable<DeviceOverrides[K]>, note: string | null): string {
    const set = o[r.key] as NonNullable<DeviceOverrides[K]> | undefined;
    const id = `k-set-${r.key}`;
    const opt = (v: string, label: string, on: boolean, cls = "") =>
      `<button type="button" class="k-set-opt${cls}" data-a="set" data-key="${r.key}" data-v="${escapeHtml(v)}" aria-pressed="${on}">${label}</button>`;
    const inheritLabel = `<b>${escapeHtml(t("settings.inherit"))}</b><span>${escapeHtml(r.fmt(inherited))}</span>`;
    return `<section class="k-set-row${set === undefined ? "" : " is-set"}" data-row="${r.key}" role="group" aria-labelledby="${id}">
      <div class="k-set-hrow"><h2 class="k-set-h" id="${id}">${escapeHtml(t(r.label))}</h2>${set === undefined ? "" : `<span class="k-set-mark">${escapeHtml(t("settings.overridden"))}</span>`}</div>
      ${r.hint ? `<p class="k-set-hint">${escapeHtml(t(r.hint))}</p>` : ""}
      <div class="k-set-opts">${opt("", inheritLabel, set === undefined, " k-set-inherit")}${r.options.map((x) => opt(String(x.value), escapeHtml(x.label), set !== undefined && String(set) === String(x.value))).join("")}</div>
      ${note ? `<p class="k-set-note">${escapeHtml(note)}</p>` : ""}
    </section>`;
  }

  private zoneHtml(o: DeviceOverrides, inherited: string): string {
    const zones = this.d.timeZones?.() ?? [];
    const list = [...new Set([...(o.timeZone ? [o.timeZone] : []), ...zones])];
    const label = (z: string) => escapeHtml(z.replaceAll("_", " "));
    return `<section class="k-set-row${o.timeZone ? " is-set" : ""}" data-row="timeZone">
      <div class="k-set-hrow"><h2 class="k-set-h"><label for="k-set-zone">${escapeHtml(t("settings.timeZone"))}</label></h2>${o.timeZone ? `<span class="k-set-mark">${escapeHtml(t("settings.overridden"))}</span>` : ""}</div>
      <p class="k-set-hint">${escapeHtml(t("settings.timeZoneHint"))}</p>
      <select class="k-set-zone" id="k-set-zone" data-key="timeZone">
        <option value=""${o.timeZone ? "" : " selected"}>${escapeHtml(t("settings.inherit"))} · ${label(inherited)}</option>
        ${list.map((z) => `<option value="${escapeHtml(z)}"${o.timeZone === z ? " selected" : ""}>${label(z)}</option>`).join("")}
      </select>
    </section>`;
  }
}

/** IANA zones for the picker (falls back to a short list on old browsers). */
export function timeZoneList(): string[] {
  try {
    const all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone");
    if (all?.length) return all;
  } catch {
    /* old browser */
  }
  return ["Europe/Oslo", "Europe/Stockholm", "Europe/Copenhagen", "Europe/Helsinki", "Europe/London", "Europe/Berlin", "America/New_York", "UTC"];
}
