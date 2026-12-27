import { useEffect, useId, useMemo, useState } from "react";
import { APPEARANCE_MODES, EVENING_MODES, upgradeSettings, type AdminFrame, type AdminTheme, type AppearanceMode, type EveningMode, type FrameSettings, type MotionLevel, type Tempo } from "@frame/shared";
import { api, codeOf } from "../api";
import { errorText, t } from "../i18n";
import { settingsEqual, timeProblem, timeZones } from "../logic";
import { Advanced, Button, Notice, Segmented, Switch, useFlash } from "../ui";
import { Step } from "./FrameDetail";

/** A small "wall" swatch for a theme card, drawn in CSS from the theme's tone. */
function ThemeSwatch({ theme }: { theme: AdminTheme }) {
  return (
    <span className={`swatch swatch-${theme.tone} swatch-${theme.id}`} aria-hidden="true">
      <span className="sw-print a" /><span className="sw-print b" /><span className="sw-print c" />
      <span className="sw-label">{theme.name}</span>
    </span>
  );
}

export function ThemeSection({ frame, themes, onFrame, onDraft }: { frame: AdminFrame; themes: AdminTheme[]; onFrame: (f: AdminFrame) => void; onDraft?: (draft: FrameSettings | null) => void }) {
  const [draft, setDraft] = useState<FrameSettings>(() => upgradeSettings(frame.settings));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, flashSaved] = useFlash(2400);
  const ids = useId();
  // Adopt server changes unless the user is mid-edit.
  const [base, setBase] = useState(frame.settings);
  useEffect(() => {
    if (!settingsEqual(frame.settings, base)) {
      if (settingsEqual(draft, base)) setDraft(frame.settings);
      setBase(frame.settings);
    }
  }, [frame.settings, base, draft]);

  const dirty = !settingsEqual(draft, frame.settings);
  // The live preview shows unsaved changes.
  useEffect(() => { onDraft?.(dirty ? draft : null); }, [dirty, draft, onDraft]);
  const mode = draft.evening.mode;
  const look: AppearanceMode = draft.appearance?.mode ?? "schedule";
  const windowed = (m: string) => m === "schedule" || m === "system" || m === "home_assistant";
  const usesWindow = windowed(mode) || windowed(look);
  const zones = useMemo(() => timeZones(draft.timeZone), [draft.timeZone]);
  const mains = themes.filter(x => x.role === "main");
  const set = <K extends keyof FrameSettings>(k: K, v: FrameSettings[K]) => setDraft(d => ({ ...d, [k]: v }));
  const setEvening = <K extends keyof FrameSettings["evening"]>(k: K, v: FrameSettings["evening"][K]) => setDraft(d => ({ ...d, evening: { ...d.evening, [k]: v } }));
  const timeError = timeProblem(draft.evening.start) ?? timeProblem(draft.evening.end);

  const save = async () => {
    if (timeError) { setError(t(timeError)); return; }
    setBusy(true); setError(null);
    try {
      const f = await api<AdminFrame>(`/frames/${frame.id}`, { method: "PATCH", body: { settings: draft } });
      onFrame(f); setBase(f.settings); setDraft(f.settings); flashSaved();
    } catch (e) { setError(errorText(codeOf(e))); }
    finally { setBusy(false); }
  };

  const themeOptions = (current: string) => [
    ...themes.map(th => ({ id: th.id, name: th.name })),
    ...(themes.some(th => th.id === current) ? [] : [{ id: current, name: t("theme.unavailable", { id: current.charAt(0).toUpperCase() + current.slice(1) }) }]),
  ];

  return (
    <Step id="tema" title={t("theme.title")} lead={t("theme.lead")}>
      <fieldset className="theme-cards">
        <legend className="field-label">{t("theme.main")}</legend>
        <div className="theme-grid" role="radiogroup" aria-label={t("theme.main")}>
          {mains.map(th => (
            <button key={th.id} type="button" role="radio" aria-checked={draft.themeId === th.id}
              className={`theme-card${draft.themeId === th.id ? " on" : ""}`} onClick={() => set("themeId", th.id)}>
              <ThemeSwatch theme={th} />
              <span className="theme-card-foot">
                <span className="theme-name">{th.name}</span>
                <span className="theme-tone">{th.tone === "dark" ? t("theme.dark") : t("theme.light")}</span>
                {draft.themeId === th.id && <span className="theme-selected">✓ {t("theme.selected")}</span>}
              </span>
            </button>
          ))}
        </div>
      </fieldset>

      <div className="settings-grid">
        <Segmented<Tempo> label={t("theme.tempo")} hint={t("theme.tempoHint")} value={draft.tempo} onChange={v => set("tempo", v)}
          options={(["roleg", "normal", "livleg"] as const).map(v => ({ value: v, label: t(`theme.tempo.${v}`) }))} />
        <Segmented<MotionLevel> label={t("theme.motion")} hint={t("theme.motionHint")} value={draft.motion} onChange={v => set("motion", v)}
          options={(["full", "redusert", "ingen"] as const).map(v => ({ value: v, label: t(`theme.motion.${v}`) }))} />
      </div>

      <div className="switches">
        <Switch label={t("theme.captions")} hint={t("theme.captionsHint")} checked={draft.captions} onChange={v => set("captions", v)} />
        <Switch label={t("theme.match")} hint={t("theme.matchHint")} checked={draft.matchContent} onChange={v => set("matchContent", v)} />
        <Switch label={t("theme.livePhotos")} checked={draft.livePhotos ?? false} onChange={v => set("livePhotos", v)}
          hint={<>{t("theme.livePhotosHint")}{draft.livePhotos && draft.motion === "ingen" && <> {t("theme.livePhotosStill")}</>}</>} />
      </div>

      {/* Appearance (light/dark variant) and evening (dimming) are separate (decision 0019). */}
      <div className="evening-mode appearance-mode">
        <Segmented<AppearanceMode> label={t("theme.appearance")} value={look} onChange={v => set("appearance", { mode: v })}
          options={APPEARANCE_MODES.map(v => ({ value: v, label: t(`theme.appearanceMode.${v}`) }))} hint={t(`theme.appearanceHint.${look}`)} />
        <p className="hint">{t("theme.appearanceThemes")}</p>
      </div>
      <div className="evening-mode">
        <Segmented<EveningMode> label={t("theme.evening")} value={mode} onChange={v => setEvening("mode", v)}
          options={EVENING_MODES.map(v => ({ value: v, label: t(`theme.eveningMode.${v}`) }))} hint={t(`theme.eveningHint.${mode}`)} />
        {mode !== "never" && <p className="hint">{t("theme.eveningOverride")}</p>}
      </div>
      <p className="hint devices-note">{t("theme.devicesNote")}</p>

      <Advanced summary={t("theme.advanced")}>
      {(mode !== "never" || usesWindow) && (
        <div className={`evening${usesWindow ? "" : " no-window"}`}>
          {usesWindow && <label className="select-field">
            <span>{t("theme.eveningFrom")}</span>
            <input type="time" value={draft.evening.start} onChange={e => setEvening("start", e.target.value)} required />
          </label>}
          {usesWindow && <label className="select-field">
            <span>{t("theme.eveningTo")}</span>
            <input type="time" value={draft.evening.end} onChange={e => setEvening("end", e.target.value)} required />
          </label>}
          {mode !== "never" && <label className="select-field">
            <span>{t("theme.eveningTheme")}</span>
            <select value={draft.evening.themeId ?? ""} onChange={e => setEvening("themeId", e.target.value || null)}>
              <option value="">{t("theme.eveningThemeNone")}</option>
              {draft.evening.themeId && themeOptions(draft.evening.themeId).map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
              {!draft.evening.themeId && themes.map(th => <option key={th.id} value={th.id}>{th.name}</option>)}
            </select>
            <span className="hint">{t("theme.eveningThemeHint")}</span>
          </label>}
          {mode !== "never" && <label className="select-field dim">
            <span>{t("theme.dim")} <output htmlFor={`${ids}-dim`}>{Math.round(draft.evening.dim * 100)} %</output></span>
            <input id={`${ids}-dim`} type="range" min={20} max={100} step={5} value={Math.round(draft.evening.dim * 100)}
              onChange={e => setEvening("dim", Number(e.target.value) / 100)} />
          </label>}
          {usesWindow && <p className="hint evening-window-hint">{t("theme.eveningWindowHint")}</p>}
        </div>
      )}

      <label className="select-field tz">
        <span>{t("theme.timeZone")}</span>
        <select value={draft.timeZone} onChange={e => set("timeZone", e.target.value)}>
          {zones.map(z => <option key={z} value={z}>{z.replaceAll("_", " ")}</option>)}
        </select>
        <span className="hint">{t("theme.timeZoneHint")}</span>
      </label>
      <label className="select-field">
        <span>{t("theme.pause")}</span>
        <select value={String(draft.pauseMinutes ?? 10)} onChange={e => set("pauseMinutes", Number(e.target.value))}>
          {[5, 10, 30, 60, 0].map(m => <option key={m} value={m}>{m ? t("theme.pauseMinutes", { n: m }) : t("theme.pauseNever")}</option>)}
        </select>
        <span className="hint">{t("theme.pauseHint")}</span>
      </label>
      </Advanced>

      {error && <Notice tone="error">{error}</Notice>}
      <div className={`savebar${dirty ? " is-dirty" : ""}`} aria-live="polite">
        <span>{dirty ? t("common.unsaved") : saved ? `✓ ${t("common.saved")}` : ""}</span>
        <div className="actions">
          {dirty && <Button variant="quiet" onClick={() => { setDraft(frame.settings); setError(null); }}>{t("common.undo")}</Button>}
          <Button variant="primary" busy={busy} disabled={!dirty} onClick={() => void save()}>{busy ? t("common.saving") : t("common.save")}</Button>
        </div>
      </div>
    </Step>
  );
}
