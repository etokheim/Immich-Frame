import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { AdminAlbum, AdminFrame, AdminTheme, SetImmichResponse } from "@frame/shared";
import { api, ApiFailure, codeOf } from "../api";
import { useSession } from "../App";
import { errorText, t } from "../i18n";
import { apiKeysUrl, nameProblem, normalizeImmichUrl, permissionChecklist } from "../logic";
import { Link } from "../router";
import { Button, Confirm, Loading, Notice, Switch, TextInput, useFlash } from "../ui";
import { StatusLine, themeName, useNow } from "./Frames";
import { ThemeSection } from "./FrameSettings";
import { BirthdaysSection, DisplaySection, HaSection, SyncSection } from "./FrameExtras";

export const STEPS = [
  { id: "immich", label: "frame.step.immich" },
  { id: "album", label: "frame.step.albums" },
  { id: "tema", label: "frame.step.theme" },
  { id: "bursdagar", label: "frame.step.birthdays" },
  { id: "skjerm", label: "frame.step.display" },
  { id: "home-assistant", label: "frame.step.ha" },
  { id: "synk", label: "frame.step.sync" },
] as const;

export function Step({ n, id, title, lead, children, done }: { n: number; id: string; title: string; lead?: ReactNode; children: ReactNode; done?: boolean }) {
  return (
    <section className="step" id={id} aria-labelledby={`${id}-title`}>
      <header className="step-head">
        <span className={`step-n${done ? " done" : ""}`} aria-hidden="true">{done ? "✓" : n}</span>
        <div>
          <h2 id={`${id}-title`}>{title}</h2>
          {lead && <p className="lead">{lead}</p>}
        </div>
      </header>
      <div className="step-body">{children}</div>
    </section>
  );
}

export function FrameDetail({ id }: { id: string }) {
  const [frame, setFrame] = useState<AdminFrame | null>(null);
  const [themes, setThemes] = useState<AdminTheme[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const now = useNow();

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

  if (error && !frame) return <><BackLink /><Notice tone="error">{error}</Notice></>;
  if (!frame) return <Loading />;
  const s = frame.status;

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
          <ImmichSection frame={frame} onFrame={setFrame} />
          <AlbumsSection frame={frame} themes={themes} />
          <ThemeSection frame={frame} themes={themes} onFrame={setFrame} />
          <BirthdaysSection frame={frame} />
          <DisplaySection frame={frame} onFrame={setFrame} />
          <HaSection frame={frame} onFrame={setFrame} />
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

function ImmichSection({ frame, onFrame }: { frame: AdminFrame; onFrame: (f: AdminFrame) => void }) {
  const { me } = useSession();
  const isAdmin = me.role === "admin";
  const [url, setUrl] = useState(frame.immichUrl ?? "");
  const [key, setKey] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState<Check | null>(null);
  const normalized = normalizeImmichUrl(url);
  const urlError = touched && !normalized ? t("valid.urlInvalid") : null;
  const keyError = touched && !key.trim() ? t("valid.keyRequired") : null;
  const linkBase = normalized ?? frame.immichUrl;
  const checklist = permissionChecklist(check?.kind === "missing" ? check.missing : check?.kind === "ok" ? [] : undefined);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!normalized || !key.trim()) return;
    setBusy(true); setCheck(null);
    try {
      const body = normalized !== frame.immichUrl ? { url: normalized, apiKey: key.trim() } : { apiKey: key.trim() };
      const res = await api<SetImmichResponse>(`/frames/${frame.id}/immich`, { method: "PUT", body });
      const { validation: _validation, ...next } = res;
      onFrame(next);
      setCheck({ kind: "ok", name: res.frameUser?.name ?? "" });
      setKey(""); setTouched(false);
      // First sync right away, so albums, the preview and the kiosk have photos without waiting.
      api(`/frames/${frame.id}/sync`, { method: "POST" })
        .then(() => api<AdminFrame>(`/frames/${frame.id}`)).then(onFrame).catch(() => undefined);
    } catch (err) {
      if (err instanceof ApiFailure && err.code === "immich_missing_permissions") setCheck({ kind: "missing", missing: err.body.missingPermissions ?? [] });
      else setCheck({ kind: "error", message: errorText(codeOf(err)) });
    } finally { setBusy(false); }
  };

  return (
    <Step n={1} id="immich" title={t("immich.title")} lead={t("immich.lead")} done={frame.configured}>
      {frame.configured && frame.frameUser && check?.kind !== "missing" && (
        <Notice tone="success" title={t("immich.connected", { name: frame.frameUser.name })}>
          <p>{t("immich.connectedLead")}</p>
        </Notice>
      )}
      <details className={`guide-toggle${frame.configured ? "" : " is-plain"}`} open={!frame.configured || check?.kind === "missing" || check?.kind === "error" || undefined}>
      <summary>{t("immich.replace")}</summary>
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
                <ul className="missing-list">{check.missing.map(m => <li key={m}><strong>{t(`perm.${m}` as "perm.user.read")}</strong> <span className="perm-id">{m}</span></li>)}</ul>
                <p className="hint">{t("immich.missingLead")}</p>
              </Notice>
            )}
            <Button type="submit" variant="primary" busy={busy}>{busy ? t("immich.checking") : check?.kind === "missing" ? t("immich.recheck") : t("immich.submit")}</Button>
          </form>
        </li>
      </ol>
      </details>
      {check?.kind === "ok" && <Notice tone="success">{t("immich.ok", { name: check.name })}</Notice>}
      {check?.kind === "error" && <Notice tone="error">{check.message}</Notice>}
    </Step>
  );
}

function AlbumsSection({ frame, themes }: { frame: AdminFrame; themes: AdminTheme[] }) {
  const [albums, setAlbums] = useState<AdminAlbum[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [flash, doFlash] = useFlash();
  const identity = `${frame.immichUrl}|${frame.frameUser?.id ?? ""}`;

  useEffect(() => {
    if (!frame.configured) { setAlbums(null); return; }
    let live = true;
    setError(null);
    api<AdminAlbum[]>(`/frames/${frame.id}/albums`).then(a => live && setAlbums(a)).catch(e => live && setError(errorText(codeOf(e))));
    return () => { live = false; };
  }, [frame.id, frame.configured, identity]);

  const update = async (album: AdminAlbum, patch: { excluded?: boolean; themeId?: string | null }) => {
    setAlbums(list => list?.map(a => (a.id === album.id ? { ...a, ...patch } : a)) ?? null);
    try {
      const saved = await api<AdminAlbum>(`/frames/${frame.id}/albums/${album.id}`, { method: "PATCH", body: patch });
      setAlbums(list => list?.map(a => (a.id === album.id ? saved : a)) ?? null);
      setSavedId(album.id); doFlash(); setError(null);
    } catch (e) {
      setAlbums(list => list?.map(a => (a.id === album.id ? album : a)) ?? null);
      setError(errorText(codeOf(e)));
    }
  };

  const shown = albums?.filter(a => !a.excluded).length ?? 0;
  return (
    <Step n={2} id="album" title={t("albums.title")} lead={t("albums.lead")} done={!!albums && shown > 0}>
      {!frame.configured && <p className="muted-box">{t("albums.needImmich")}</p>}
      {frame.configured && !albums && !error && <Loading />}
      {error && <Notice tone="error">{error}</Notice>}
      {albums && albums.length === 0 && <p className="muted-box">{t("albums.empty")}</p>}
      {albums && albums.length > 0 && (
        <>
          <p className="summary">{t("albums.summary", { shown, total: albums.length })}</p>
          <ul className="albums">
            {albums.map(a => (
              <li key={a.id} className={`album${a.excluded ? " is-excluded" : ""}`} data-album={a.id}>
                <div className="album-main">
                  <h3>{a.name}</h3>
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
                    <select value={a.themeId ?? ""} disabled={a.excluded} onChange={e => void update(a, { themeId: e.target.value || null })}>
                      <option value="">{t("albums.themeDefault")}</option>
                      {themes.map(th => <option key={th.id} value={th.id}>{th.name}</option>)}
                      {a.themeId && !themes.some(th => th.id === a.themeId) && <option value={a.themeId}>{t("theme.unavailable", { id: a.themeId })}</option>}
                    </select>
                  </label>
                  <Switch checked={!a.excluded} onChange={v => void update(a, { excluded: !v })}
                    label={<span className="sr-only">{t("albums.include", { name: a.name })}</span>} />
                  <span className="album-state" aria-hidden="true">{a.excluded ? t("albums.hidden") : t("albums.shown")}</span>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </Step>
  );
}
