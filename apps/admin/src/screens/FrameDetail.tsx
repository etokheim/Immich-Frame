import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { AdminAlbum, AdminFrame, AdminTheme, AlbumMode, FrameSettings, ImmichKey, SetImmichResponse } from "@frame/shared";
import { api, ApiFailure, codeOf } from "../api";
import { useSession } from "../App";
import { errorText, t, type AdminKey } from "../i18n";
import { albumSummary, apiKeysUrl, hostOf, initiallyCollapsed, keyLabel, nameProblem, normalizeImmichUrl, permissionChecklist, type CollapsibleSection } from "../logic";
import { Link } from "../router";
import { Button, Confirm, Loading, Notice, Segmented, Switch, TextInput, useFlash } from "../ui";
import { StatusLine, themeName, useNow } from "./Frames";
import { DevicesSection } from "./FrameDevices";
import { ThemeSection } from "./FrameSettings";
import { BirthdaysSection, DisplaySection, HaSection, HiddenSection, SyncSection } from "./FrameExtras";

export const STEPS = [
  { id: "immich", label: "frame.step.immich" },
  { id: "album", label: "frame.step.albums" },
  { id: "skjulte", label: "frame.step.hidden" },
  { id: "tema", label: "frame.step.theme" },
  { id: "bursdagar", label: "frame.step.birthdays" },
  { id: "skjerm", label: "frame.step.display" },
  { id: "einingar", label: "frame.step.devices" },
  { id: "home-assistant", label: "frame.step.ha" },
  { id: "synk", label: "frame.step.sync" },
] as const;

/** A collapsed section shows a one-line summary instead of its body; the body stays mounted. */
export interface Collapse { open: boolean; summary: ReactNode; onToggle: (open: boolean) => void }

export function Step({ id, title, lead, children, done, collapse }: { id: string; title: string; lead?: ReactNode; children: ReactNode; done?: boolean; collapse?: Collapse }) {
  const n = STEPS.findIndex(s => s.id === id) + 1;
  const closed = !!collapse && !collapse.open;
  return (
    <section className={`step${collapse ? " is-collapsible" : ""}${closed ? " is-collapsed" : ""}`} id={id} aria-labelledby={`${id}-title`}>
      <header className="step-head">
        <span className={`step-n${done ? " done" : ""}`} aria-hidden="true">{done ? "✓" : n}</span>
        <div className="step-title">
          <h2 id={`${id}-title`}>{title}</h2>
          {closed ? <p className="step-summary">{collapse.summary}</p> : lead && <p className="lead">{lead}</p>}
        </div>
        {collapse && (
          <button type="button" className="btn btn-quiet btn-small step-toggle" aria-expanded={collapse.open} aria-controls={`${id}-body`}
            aria-label={t(collapse.open ? "section.closeLabel" : "section.editLabel", { title })} onClick={() => collapse.onToggle(!collapse.open)}>
            {collapse.open ? t("section.close") : t("section.edit")}
            <span className="step-chevron" aria-hidden="true" />
          </button>
        )}
      </header>
      <div className="step-body" id={`${id}-body`} hidden={closed}>{children}</div>
    </section>
  );
}

const SECTIONS: readonly CollapsibleSection[] = ["immich", "album", "home-assistant"];
const sectionKey = (frameId: string, id: string) => `bileteramma.section.${frameId}.${id}`;

/**
 * Which sections are open. Starts from `initiallyCollapsed` for the frame as first loaded on this visit
 * (so finishing setup does not fold anything away mid-flow); manual choices last for the browser session.
 */
function useSections(frame: AdminFrame | null) {
  const [initial, setInitial] = useState<Record<CollapsibleSection, boolean> | null>(null);
  const [manual, setManual] = useState<Partial<Record<CollapsibleSection, boolean>>>({});
  const frameId = frame?.id;
  useEffect(() => {
    if (!frame || initial) return;
    setInitial(initiallyCollapsed(frame));
    const saved: Partial<Record<CollapsibleSection, boolean>> = {};
    for (const id of SECTIONS) {
      try { const v = sessionStorage.getItem(sectionKey(frame.id, id)); if (v === "open" || v === "closed") saved[id] = v === "open"; } catch { /* storage off */ }
    }
    setManual(saved);
  }, [frame, initial]);
  const set = useCallback((id: CollapsibleSection, open: boolean, remember = true) => {
    setManual(m => (m[id] === open ? m : { ...m, [id]: open }));
    if (remember && frameId) try { sessionStorage.setItem(sectionKey(frameId, id), open ? "open" : "closed"); } catch { /* storage off */ }
  }, [frameId]);
  // Jumping to a section (step nav, next-step button) opens it.
  useEffect(() => {
    const open = () => {
      const id = location.hash.slice(1) as CollapsibleSection;
      if (SECTIONS.includes(id)) set(id, true, false);
    };
    open();
    addEventListener("hashchange", open);
    return () => removeEventListener("hashchange", open);
  }, [set]);
  const isOpen = (id: CollapsibleSection) => manual[id] ?? !(initial?.[id] ?? false);
  return { isOpen, set };
}

export function FrameDetail({ id }: { id: string }) {
  const [frame, setFrame] = useState<AdminFrame | null>(null);
  const [themes, setThemes] = useState<AdminTheme[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState<FrameSettings | null>(null);
  const sections = useSections(frame);
  const now = useNow();

  const reload = useCallback(async () => {
    try { setFrame(await api<AdminFrame>(`/frames/${encodeURIComponent(id)}`)); setError(null); }
    catch (e) { setError(errorText(codeOf(e))); }
  }, [id]);
  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const f = await api<AdminFrame>(`/frames/${encodeURIComponent(id)}`);
        if (live) { setFrame(f); setError(null); }
      } catch (e) { if (live) setError(errorText(codeOf(e))); }
    };
    void load();
    api<AdminTheme[]>("/themes").then(x => live && setThemes(x)).catch(() => undefined);
    const timer = setInterval(load, 30_000);
    return () => { live = false; clearInterval(timer); };
  }, [id]);
  const openImmich = useCallback(() => sections.set("immich", true, false), [sections.set]);
  const openAlbums = useCallback(() => sections.set("album", true, false), [sections.set]);

  if (error && !frame) return <><BackLink /><Notice tone="error">{error}</Notice></>;
  if (!frame) return <Loading />;
  const s = frame.status;
  const collapse = (sid: CollapsibleSection, summary: ReactNode): Collapse => ({ open: sections.isOpen(sid), summary, onToggle: open => sections.set(sid, open) });

  return (
    <div className="detail">
      <BackLink />
      <header className="detail-head">
        <div>
          <p className="kicker">{t("nav.frames")}</p>
          <h1>{frame.name} <button type="button" className="link-btn rename" onClick={() => setRenaming(true)}>{t("frame.rename")}</button></h1>
          <div className="detail-status">
            <StatusLine frame={frame} now={now} />
            {s && <span>{t("status.viewport", { w: Math.round(s.viewport.width), h: Math.round(s.viewport.height) })}</span>}
            {s && <span>{t("status.theme", { name: themeName(themes, s.themeId) })}</span>}
            {s?.evening && <span>{t("status.evening")}</span>}
          </div>
          <NextStep frame={frame} />
        </div>
      </header>
      <div className="detail-layout">
        <nav className="steps-nav" aria-label={t("frame.steps")}>
          <ol>
            {STEPS.map((x, i) => (
              <li key={x.id}><a href={`#${x.id}`}><span className="steps-n">{i + 1}</span>{t(x.label)}</a></li>
            ))}
          </ol>
        </nav>
        <div className="steps">
          <ImmichSection frame={frame} onFrame={setFrame} onProblem={openImmich} collapse={collapse("immich", frame.frameUser && frame.immichUrl
            ? t("summary.immich", { name: frame.frameUser.name, host: hostOf(frame.immichUrl) }) : "")} />
          <AlbumsSection frame={frame} themes={themes} onFrame={setFrame} reload={reload} onProblem={openAlbums}
            collapse={collapse("album", albumSummary(frame))} />
          <HiddenSection frame={frame} onChanged={reload} />
          <ThemeSection frame={frame} themes={themes} onFrame={setFrame} onDraft={setDraft} />
          <BirthdaysSection frame={frame} />
          <DisplaySection frame={frame} onFrame={setFrame} draft={draft} />
          <DevicesSection frame={frame} themes={themes} now={now} onFrame={setFrame} />
          <HaSection frame={frame} onFrame={setFrame} collapse={collapse("home-assistant", t("summary.ha"))} />
          <SyncSection frame={frame} onFrame={setFrame} />
        </div>
      </div>
      <Rename frame={frame} open={renaming} onClose={() => setRenaming(false)} onFrame={setFrame} />
    </div>
  );
}

function BackLink() {
  return <Link to="/" className="back">← {t("nav.back")}</Link>;
}

/** Setup progress (Immich → albums → screen) with one clear next action; hidden once the screen has reported in. */
function NextStep({ frame }: { frame: AdminFrame }) {
  const photos = frame.lastSync?.result?.assets ?? 0;
  const items = [
    { id: "immich", label: t("next.immich"), body: t("next.immichBody"), done: frame.configured },
    { id: "album", label: t("next.albums"), body: frame.syncedAt && photos === 0 ? t("next.albumsEmpty") : t("next.albumsBody"), done: frame.configured && photos > 0 },
    { id: "skjerm", label: t("next.screen"), body: t("next.screenBody"), done: !!frame.status },
  ];
  const next = items.find(x => !x.done);
  if (!next) return null;
  return (
    <section className="next-step" aria-labelledby="next-step-title">
      <ol className="next-progress" aria-label={t("next.progress", { done: items.filter(x => x.done).length, total: items.length })}>
        {items.map((x, i) => (
          <li key={x.id} className={x.done ? "is-done" : x === next ? "is-next" : ""}>
            <span aria-hidden="true">{x.done ? "✓" : i + 1}</span> {x.label}
          </li>
        ))}
      </ol>
      <div className="next-body">
        <p className="kicker" id="next-step-title">{t("next.title")}</p>
        <p className="next-label">{next.label}</p>
        <p className="next-text">{next.body}</p>
      </div>
      <a className="btn btn-primary" href={`#${next.id}`}>{t("next.go")} →</a>
    </section>
  );
}

function Rename({ frame, open, onClose, onFrame }: { frame: AdminFrame; open: boolean; onClose: () => void; onFrame: (f: AdminFrame) => void }) {
  const [name, setName] = useState(frame.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (open) { setName(frame.name); setError(null); } }, [open, frame.name]);
  const problem = nameProblem(name);
  const save = async () => {
    if (problem) { setError(t(problem)); return; }
    setBusy(true);
    try { onFrame(await api<AdminFrame>(`/frames/${frame.id}`, { method: "PATCH", body: { name: name.trim() } })); onClose(); }
    catch (e) { setError(errorText(codeOf(e))); }
    finally { setBusy(false); }
  };
  return (
    <Confirm open={open} title={t("frame.rename")} confirmLabel={t("common.save")} onConfirm={() => void save()} onClose={onClose} busy={busy} error={error}>
      <TextInput label={t("frame.nameLabel")} value={name} onChange={e => setName(e.target.value)} autoFocus />
    </Confirm>
  );
}

type Check = { kind: "ok"; name: string } | { kind: "missing"; missing: string[] } | { kind: "error"; message: string };

/** Saved Immich keys the user may reuse. The list never contains secrets. */
export function useImmichKeys(enabled = true) {
  const [keys, setKeys] = useState<ImmichKey[] | null>(null);
  const load = useCallback(() => api<ImmichKey[]>("/immich-keys").then(setKeys).catch(() => setKeys([])), []);
  useEffect(() => { if (enabled) void load(); }, [enabled, load]);
  return { keys, reload: load };
}

function ImmichSection({ frame, onFrame, collapse, onProblem }: { frame: AdminFrame; onFrame: (f: AdminFrame) => void; collapse: Collapse; onProblem: () => void }) {
  const { me } = useSession();
  const isAdmin = me.role === "admin";
  const [url, setUrl] = useState(frame.immichUrl ?? "");
  const [key, setKey] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [removing, setRemoving] = useState<ImmichKey | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const { keys, reload: reloadKeys } = useImmichKeys();
  const normalized = normalizeImmichUrl(url);
  const urlError = touched && !normalized ? t("valid.urlInvalid") : null;
  const keyError = touched && !key.trim() ? t("valid.keyRequired") : null;
  const linkBase = normalized ?? frame.immichUrl;
  const checklist = permissionChecklist(check?.kind === "missing" ? check.missing : check?.kind === "ok" ? [] : undefined);
  const problem = check?.kind === "missing" || check?.kind === "error";
  useEffect(() => { if (problem) onProblem(); }, [problem, onProblem]);

  const connected = (res: SetImmichResponse) => {
    const { validation: _validation, ...next } = res;
    onFrame(next);
    setCheck({ kind: "ok", name: res.frameUser?.name ?? "" });
    void reloadKeys();
    // First sync right away, so albums, the preview and the kiosk have photos without waiting.
    api(`/frames/${frame.id}/sync`, { method: "POST" })
      .then(() => api<AdminFrame>(`/frames/${frame.id}`)).then(onFrame).catch(() => undefined);
  };
  const fail = (err: unknown) => {
    if (err instanceof ApiFailure && err.code === "immich_missing_permissions") setCheck({ kind: "missing", missing: err.body.missingPermissions ?? [] });
    else setCheck({ kind: "error", message: errorText(codeOf(err)) });
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    const secret = key.trim();
    if (!normalized || !secret) return;
    setBusy("new"); setCheck(null);
    try {
      const body = normalized !== frame.immichUrl ? { url: normalized, apiKey: secret } : { apiKey: secret };
      connected(await api<SetImmichResponse>(`/frames/${frame.id}/immich`, { method: "PUT", body }));
      setKey(""); setTouched(false);
    } catch (err) { fail(err); }
    finally { setBusy(null); }
  };
  const useSaved = async (k: ImmichKey) => {
    setBusy(k.id); setCheck(null);
    try { connected(await api<SetImmichResponse>(`/frames/${frame.id}/immich`, { method: "PUT", body: { credentialId: k.id } })); }
    catch (err) { fail(err); }
    finally { setBusy(null); }
  };
  const remove = async () => {
    if (!removing) return;
    setRemoveError(null);
    try { await api(`/immich-keys/${removing.id}`, { method: "DELETE" }); setRemoving(null); void reloadKeys(); }
    catch (err) { setRemoveError(errorText(codeOf(err))); }
  };
  // Saved keys other than the one this frame uses (that one is shown as connected).
  const others = (keys ?? []).filter(k => k.id !== frame.credentialId);

  return (
    <Step id="immich" title={t("immich.title")} lead={t("immich.lead")} done={frame.configured} collapse={frame.configured ? collapse : undefined}>
      {frame.configured && frame.frameUser && check?.kind !== "missing" && (
        <Notice tone="success" title={t("immich.connected", { name: frame.frameUser.name })}>
          <p>{t("immich.connectedLead")}</p>
        </Notice>
      )}
      <details className={`guide-toggle${frame.configured ? "" : " is-plain"}`} open={!frame.configured || problem || undefined}>
      <summary>{t("immich.replace")}</summary>
      {others.length > 0 && (
        <div className="saved-keys">
          <h3>{t("immich.saved")}</h3>
          <p className="hint">{t("immich.savedLead")}</p>
          <ul>
            {others.map(k => (
              <li key={k.id} data-key={k.id}>
                <span className="key-mark" aria-hidden="true" />
                <span className="key-label">{keyLabel(k)}</span>
                <span className="key-actions">
                  <Button className="btn btn-secondary btn-small" busy={busy === k.id} disabled={!!busy} onClick={() => void useSaved(k)}>{t("immich.useSaved")}</Button>
                  {k.frameCount === 0 && <Button variant="quiet" className="btn btn-quiet btn-small" aria-label={t("immich.removeKeyLabel", { name: keyLabel(k) })}
                    onClick={() => { setRemoveError(null); setRemoving(k); }}>{t("immich.removeKey")}</Button>}
                </span>
              </li>
            ))}
          </ul>
          <p className="or">{t("immich.orNew")}</p>
        </div>
      )}
      <ol className="guide">
        <li>
          <strong>{t("immich.guide.1")}</strong>
          <span>{t("immich.guide.1b")}</span>
        </li>
        <li>
          <strong>{t("immich.guide.2")}</strong>
          <span>{t("immich.guide.2b")}</span>
          {linkBase && <a className="btn btn-secondary btn-small" href={apiKeysUrl(linkBase)} target="_blank" rel="noopener noreferrer">{t("immich.openKeys")} ↗</a>}
        </li>
        <li>
          <strong>{t("immich.guide.3")}</strong>
          <span>{t("immich.guide.3b")}</span>
          <ul className={`perms${check?.kind === "missing" ? " has-missing" : ""}`} aria-label={t("immich.guide.3")}>
            {checklist.map(p => (
              <li key={p.id} className={`perm perm-${p.state}`} data-permission={p.id}>
                <span className="perm-box" aria-hidden="true">{p.state === "missing" ? "✕" : p.state === "ok" ? "✓" : ""}</span>
                <span className="perm-label">{t(p.label)}</span>
                <code>{p.id}</code>
                {p.state !== "unknown" && <span className="sr-only">{p.state === "ok" ? t("immich.perm.ok") : t("immich.perm.missing")}</span>}
                {p.state === "missing" && <span className="perm-flag" aria-hidden="true">{t("immich.perm.missing")}</span>}
              </li>
            ))}
          </ul>
        </li>
        <li>
          <strong>{t("immich.guide.4")}</strong>
          <span>{t("immich.guide.4b")}</span>
          <form className="immich-form" onSubmit={submit} noValidate>
            <TextInput label={t("immich.url")} type="url" inputMode="url" value={url} onChange={e => setUrl(e.target.value)}
              disabled={!isAdmin} hint={isAdmin ? t("immich.urlHint") : t("immich.urlAdminOnly")} error={urlError} placeholder="https://immich.example.no" />
            <TextInput label={t("immich.key")} type="password" autoComplete="off" spellCheck={false} value={key} onChange={e => setKey(e.target.value)}
              placeholder={t("immich.keyPlaceholder")} error={keyError} name="immich-api-key" />
            {check?.kind === "missing" && (
              <Notice tone="error" title={t("immich.missingTitle", { count: check.missing.length })}>
                <p className="retry-hint">{check.missing.length === 1 ? t("immich.retryOne") : t("immich.retry", { count: check.missing.length })}</p>
                <ul className="missing-list">{check.missing.map(m => <li key={m}><strong>{t(`perm.${m}` as AdminKey)}</strong> <span className="perm-id">{m}</span></li>)}</ul>
                <p className="hint">{t("immich.missingLead")}</p>
              </Notice>
            )}
            <Button type="submit" variant="primary" busy={busy === "new"} disabled={!!busy && busy !== "new"}>{busy === "new" ? t("immich.checking") : check?.kind === "missing" ? t("immich.recheck") : t("immich.submit")}</Button>
          </form>
        </li>
      </ol>
      </details>
      {check?.kind === "ok" && <Notice tone="success">{t("immich.ok", { name: check.name })}</Notice>}
      {check?.kind === "error" && <Notice tone="error">{check.message}</Notice>}
      <Confirm open={!!removing} title={t("immich.removeKeyTitle")} body={t("immich.removeKeyBody")} confirmLabel={t("immich.removeKey")} tone="danger"
        onConfirm={() => void remove()} onClose={() => setRemoving(null)} error={removeError}>
        {removing && <p className="key-label">{keyLabel(removing)}</p>}
      </Confirm>
    </Step>
  );
}

function AlbumsSection({ frame, themes, onFrame, reload, collapse, onProblem }: {
  frame: AdminFrame; themes: AdminTheme[]; onFrame: (f: AdminFrame) => void; reload: () => Promise<void>; collapse: Collapse; onProblem: () => void;
}) {
  const [albums, setAlbums] = useState<AdminAlbum[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [modeBusy, setModeBusy] = useState(false);
  const [flash, doFlash] = useFlash();
  const identity = `${frame.immichUrl}|${frame.frameUser?.id ?? ""}|${frame.albumMode}`;

  useEffect(() => {
    if (!frame.configured) { setAlbums(null); return; }
    let live = true;
    setError(null);
    api<AdminAlbum[]>(`/frames/${frame.id}/albums`).then(a => live && setAlbums(a)).catch(e => live && setError(errorText(codeOf(e))));
    return () => { live = false; };
  }, [frame.id, frame.configured, identity]);
  const shown = albums?.filter(a => a.included).length ?? 0;
  const problem = !!error || (!!albums && albums.length > 0 && shown === 0);
  useEffect(() => { if (problem) onProblem(); }, [problem, onProblem]);

  const update = async (album: AdminAlbum, patch: { excluded?: boolean; selected?: boolean; themeId?: string | null }) => {
    const optimistic = { ...album, ...patch };
    optimistic.included = frame.albumMode === "selected" ? optimistic.selected : !optimistic.excluded;
    setAlbums(list => list?.map(a => (a.id === album.id ? optimistic : a)) ?? null);
    try {
      const saved = await api<AdminAlbum>(`/frames/${frame.id}/albums/${album.id}`, { method: "PATCH", body: patch });
      setAlbums(list => list?.map(a => (a.id === album.id ? saved : a)) ?? null);
      setSavedId(album.id); doFlash(); setError(null);
      if (patch.themeId === undefined) void reload();
    } catch (e) {
      setAlbums(list => list?.map(a => (a.id === album.id ? album : a)) ?? null);
      setError(errorText(codeOf(e)));
    }
  };
  const setMode = async (mode: AlbumMode) => {
    if (mode === frame.albumMode) return;
    setModeBusy(true); setError(null);
    try { onFrame(await api<AdminFrame>(`/frames/${frame.id}`, { method: "PATCH", body: { albumMode: mode } })); }
    catch (e) { setError(errorText(codeOf(e))); }
    finally { setModeBusy(false); }
  };

  return (
    <Step id="album" title={t("albums.title")} lead={t("albums.lead")} done={!!albums && shown > 0} collapse={frame.configured && frame.albums.total > 0 ? collapse : undefined}>
      {!frame.configured && <p className="muted-box">{t("albums.needImmich")}</p>}
      {frame.configured && (
        <div className="album-mode" aria-busy={modeBusy || undefined}>
          <Segmented<AlbumMode> label={t("albums.mode")} value={frame.albumMode} onChange={v => void setMode(v)}
            options={[{ value: "all", label: t("albums.mode.all") }, { value: "selected", label: t("albums.mode.selected") }]}
            hint={frame.albumMode === "all" ? t("albums.modeAllHint") : t("albums.modeSelectedHint")} />
        </div>
      )}
      {frame.configured && !albums && !error && <Loading />}
      {error && <Notice tone="error">{error}</Notice>}
      {albums && albums.length === 0 && <p className="muted-box">{t("albums.empty")}</p>}
      {albums && albums.length > 0 && (
        <>
          <p className="summary">{t("albums.summary", { shown, total: albums.length })}</p>
          <ul className="albums">
            {albums.map(a => (
              <li key={a.id} className={`album${a.included ? "" : " is-excluded"}`} data-album={a.id}>
                <div className="album-main">
                  <h3>{a.name}{a.isNew && <span className="badge badge-accent album-new" title={t("albums.newHint")}>{t("albums.new")}</span>}</h3>
                  <p className="album-meta">
                    <span>{a.assetCount === 1 ? t("albums.photosOne") : t("albums.photos", { count: a.assetCount })}</span>
                    <span>{a.sharedBy ? t("albums.sharedBy", { name: a.sharedBy.name }) : t("albums.own")}</span>
                    {savedId === a.id && flash && <span className="saved" role="status">✓ {t("common.saved")}</span>}
                  </p>
                  {!a.activityEnabled && (
                    <p className="album-warn" title={t("albums.activityOffHint")}>
                      <span aria-hidden="true">◌</span> {t("albums.activityOff")}
                      <span className="hint"> · {t("albums.activityOffHint")}</span>
                    </p>
                  )}
                </div>
                <div className="album-controls">
                  <label className="select-field">
                    <span>{t("albums.theme")}</span>
                    <select value={a.themeId ?? ""} disabled={!a.included} onChange={e => void update(a, { themeId: e.target.value || null })}>
                      <option value="">{t("albums.themeDefault")}</option>
                      {themes.map(th => <option key={th.id} value={th.id}>{th.name}</option>)}
                      {a.themeId && !themes.some(th => th.id === a.themeId) && <option value={a.themeId}>{t("theme.unavailable", { id: a.themeId })}</option>}
                    </select>
                  </label>
                  <Switch checked={a.included} onChange={v => void update(a, frame.albumMode === "selected" ? { selected: v } : { excluded: !v })}
                    label={<span className="sr-only">{t("albums.include", { name: a.name })}</span>} />
                  <span className="album-state" aria-hidden="true">{a.included ? t("albums.shown") : t("albums.hidden")}</span>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </Step>
  );
}
