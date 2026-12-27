import { useState } from "react";
import { relativeTime } from "@frame/shared/i18n";
import {
  APPEARANCE_MODES, EVENING_MODES, upgradeSettings,
  type AdminDevice, type AdminFrame, type AdminTheme, type DeviceOverrides, type DeviceOverridesPatch, type FrameSettings,
} from "@frame/shared";
import { api, codeOf } from "../api";
import { errorText, t, type AdminKey } from "../i18n";
import { overrideFromForm, overrideToForm, timeZones } from "../logic";
import { Button, Notice, Segmented } from "../ui";
import { Step } from "./FrameDetail";

type Key = keyof DeviceOverrides;
const FIELDS: Key[] = ["themeId", "appearance", "evening", "dim", "tempo", "motion", "livePhotos", "timeZone"];

const onOff = (v: boolean) => t(v ? "common.on" : "common.off");

/** Options per override and how the inherited value reads ("Standard (Galleriveggen)"). */
function choices(key: Key, themes: AdminTheme[], current: DeviceOverrides): { value: string; label: string }[] {
  switch (key) {
    case "themeId": return themes.filter(x => x.role === "main").map(x => ({ value: x.id, label: x.name }));
    case "appearance": return APPEARANCE_MODES.map(v => ({ value: v, label: t(`theme.appearanceMode.${v}`) }));
    case "evening": return EVENING_MODES.map(v => ({ value: v, label: t(`theme.eveningMode.${v}`) }));
    case "dim": return [1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4].map(v => ({ value: String(v), label: `${Math.round(v * 100)} %` }));
    case "tempo": return (["roleg", "normal", "livleg"] as const).map(v => ({ value: v, label: t(`theme.tempo.${v}`) }));
    case "motion": return (["full", "redusert", "ingen"] as const).map(v => ({ value: v, label: t(`theme.motion.${v}`) }));
    case "livePhotos": return [true, false].map(v => ({ value: String(v), label: onOff(v) }));
    case "timeZone": return timeZones(current.timeZone ?? "Europe/Oslo").map(z => ({ value: z, label: z.replaceAll("_", " ") }));
  }
}

function inherited(key: Key, s: FrameSettings, themes: AdminTheme[]): string {
  const name = (id: string) => themes.find(x => x.id === id)?.name ?? id;
  switch (key) {
    case "themeId": return name(s.themeId);
    case "appearance": return t(`theme.appearanceMode.${s.appearance?.mode ?? "schedule"}`);
    case "evening": return t(`theme.eveningMode.${s.evening.mode}`);
    case "dim": return `${Math.round(s.evening.dim * 100)} %`;
    case "tempo": return t(`theme.tempo.${s.tempo}`);
    case "motion": return t(`theme.motion.${s.motion}`);
    case "livePhotos": return onOff(s.livePhotos ?? false);
    case "timeZone": return s.timeZone.replaceAll("_", " ");
  }
}

function DeviceCard({ frame, device, themes, now, onSaved, onForgotten }: {
  frame: AdminFrame; device: AdminDevice; themes: AdminTheme[]; now: number;
  onSaved: (d: AdminDevice) => void; onForgotten: (id: string) => void;
}) {
  const [name, setName] = useState(device.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const defaults = upgradeSettings(frame.settings);
  const set = Object.keys(device.overrides).length;
  const url = `/frames/${encodeURIComponent(frame.id)}/devices/${encodeURIComponent(device.id)}`;
  const patch = async (body: { name?: string; overrides?: DeviceOverridesPatch }) => {
    setBusy(true); setError(null);
    try { onSaved(await api<AdminDevice>(url, { method: "PATCH", body })); }
    catch (e) { setError(errorText(codeOf(e))); }
    finally { setBusy(false); }
  };
  const forget = async () => {
    setBusy(true); setError(null);
    try { await api<void>(url, { method: "DELETE" }); onForgotten(device.id); }
    catch (e) { setError(errorText(codeOf(e))); setBusy(false); }
  };
  const st = device.status;
  const themeName = (id: string) => themes.find(x => x.id === id)?.name ?? id;
  return (
    <li className="device" data-device={device.id}>
      <div className="device-head">
        <div className="device-id">
          <strong className="device-name">{device.name}</strong>
          <span className="hint">
            {device.lastSeen ? t("devices.seen", { when: relativeTime(device.lastSeen, new Date(now)) }) : t("devices.never")}
            {st && ` · ${Math.round(st.viewport.width)} × ${Math.round(st.viewport.height)}`}
          </span>
          {st && <span className="hint">{t("devices.now", { theme: themeName(st.themeId), scheme: t(st.scheme === "dark" ? "devices.scheme.dark" : "devices.scheme.light"), evening: st.evening ? t("devices.nowEvening") : "" })}</span>}
          <span className="device-count">{set ? (set === 1 ? t("devices.overrides.one") : t("devices.overrides.other", { n: set })) : t("devices.overrides.none")}</span>
        </div>
        <Button variant="quiet" onClick={() => setOpen(o => !o)} aria-expanded={open}>{open ? t("devices.close") : t("devices.edit")}</Button>
      </div>
      {open && (
        <div className="device-body">
          <form className="device-rename" onSubmit={e => { e.preventDefault(); if (name.trim()) void patch({ name: name.trim() }); }}>
            <label className="select-field">
              <span>{t("devices.name")}</span>
              <input type="text" value={name} maxLength={60} onChange={e => setName(e.target.value)} />
            </label>
            <Button type="submit" disabled={busy || !name.trim() || name.trim() === device.name}>{t("devices.rename")}</Button>
          </form>
          <div className="device-fields">
            {FIELDS.map(key => {
              const v = device.overrides[key];
              const value = overrideToForm(v);
              const label = t(`devices.field.${key}` as AdminKey);
              const options = [{ value: "", label: t("devices.inherit", { value: inherited(key, defaults, themes) }) }, ...choices(key, themes, device.overrides)];
              const change = (next: string) => {
                if (next !== value) void patch({ overrides: { [key]: overrideFromForm(key, next) } });
              };
              return key === "themeId" || key === "timeZone" || key === "dim" ? (
                <label key={key} className={`select-field${v === undefined ? "" : " is-set"}`} data-field={key}>
                  <span>{label}</span>
                  <select value={value} disabled={busy} onChange={e => change(e.target.value)}>
                    {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </label>
              ) : (
                <div key={key} className={`device-segment${v === undefined ? "" : " is-set"}`} data-field={key}>
                  <Segmented label={label} value={value} options={options} disabled={busy} onChange={change} />
                </div>
              );
            })}
          </div>
          <div className="actions">
            <Button variant="quiet" disabled={busy || !set} onClick={() => void patch({ overrides: Object.fromEntries(FIELDS.map(k => [k, null])) as DeviceOverridesPatch })}>{t("devices.reset")}</Button>
            <Button variant="danger" disabled={busy} onClick={() => void forget()} title={t("devices.forgetHint")}>{t("devices.forget")}</Button>
          </div>
        </div>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </li>
  );
}

/** «Einingar» (decision 0019): every browser showing the frame, with its own overrides. */
export function DevicesSection({ frame, themes, now, onFrame }: { frame: AdminFrame; themes: AdminTheme[]; now: number; onFrame: (f: AdminFrame) => void }) {
  const devices = frame.devices ?? [];
  const replace = (list: AdminDevice[]) => onFrame({ ...frame, devices: list });
  return (
    <Step id="einingar" title={t("devices.title")} lead={t("devices.lead")} done={devices.length > 0}>
      {devices.length === 0 ? <p className="hint">{t("devices.none")}</p> : (
        <ul className="devices">
          {devices.map(d => (
            <DeviceCard key={d.id} frame={frame} device={d} themes={themes} now={now}
              onSaved={x => replace(devices.map(y => y.id === x.id ? x : y))}
              onForgotten={id => replace(devices.filter(y => y.id !== id))} />
          ))}
        </ul>
      )}
    </Step>
  );
}
