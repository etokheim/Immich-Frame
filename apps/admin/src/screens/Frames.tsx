import { useEffect, useState, type FormEvent } from "react";
import { relativeTime } from "@frame/shared/i18n";
import type { AdminFrame, AdminTheme, AdminUser } from "@frame/shared";
import { api, codeOf } from "../api";
import { useSession } from "../App";
import { errorText, t } from "../i18n";
import { isOnline, keyLabel, nameProblem } from "../logic";
import { Link, useRouter } from "../router";
import { Button, Confirm, Loading, Notice, PageHead, TextInput } from "../ui";
import { useImmichKeys } from "./FrameDetail";

function eveningMeta(f: AdminFrame): string {
  const ev = f.settings.evening;
  switch (ev.mode) {
    case "schedule": return t("frames.eveningOn", { start: ev.start, end: ev.end });
    case "never": return t("frames.eveningOff");
    default: return t(`frames.evening.${ev.mode}`);
  }
}

export function themeName(themes: AdminTheme[], id: string) {
  return themes.find(x => x.id === id)?.name ?? id.charAt(0).toUpperCase() + id.slice(1);
}

/** A first visible photo from the kiosk's last status report, served by the frame's own proxy. */
export function frameThumb(f: AdminFrame): string | null {
  const id = f.status?.visibleAssetIds[0];
  return id ? `/api/f/${encodeURIComponent(f.displayToken)}/photo/${encodeURIComponent(id)}` : null;
}

export function useNow(ms = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(id); }, [ms]);
  return now;
}

export function StatusLine({ frame, now }: { frame: AdminFrame; now: number }) {
  const online = isOnline(frame.status, now);
  return (
    <span className={`status ${online ? "is-online" : "is-offline"}`}>
      <span className="dot" aria-hidden="true" />
      {online ? t("frames.online")
        : frame.status ? t("frames.lastSeen", { when: relativeTime(frame.status.receivedAt, new Date(now)) })
        : t("frames.neverSeen")}
    </span>
  );
}

export function FramesList() {
  const { me } = useSession();
  const { navigate } = useRouter();
  const [frames, setFrames] = useState<AdminFrame[] | null>(null);
  const [themes, setThemes] = useState<AdminTheme[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const now = useNow();

  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const [f, th] = await Promise.all([api<AdminFrame[]>("/frames"), api<AdminTheme[]>("/themes")]);
        if (!live) return;
        setFrames(f); setThemes(th); setError(null);
      } catch (e) { if (live) setError(errorText(codeOf(e))); }
    };
    void load();
    if (me.role === "admin") api<AdminUser[]>("/users").then(u => live && setUsers(u)).catch(() => undefined);
    const id = setInterval(load, 30_000);
    return () => { live = false; clearInterval(id); };
  }, [me.role]);

  const owner = (id: string) => users.find(u => u.id === id)?.username;

  return (
    <>
      <PageHead kicker={t("frames.kicker")} title={t("frames.title")} lead={t("frames.lead")} />
      {error && <Notice tone="error">{error}</Notice>}
      {!frames && !error && <Loading />}
      {frames && frames.length === 0 && (
        <section className="empty-wall">
          <div className="empty-print" aria-hidden="true"><span /></div>
          <h2>{t("frames.empty")}</h2>
          <p className="lead">{t("frames.emptyLead")}</p>
          <Button variant="primary" onClick={() => setCreating(true)}>+ {t("frames.new")}</Button>
        </section>
      )}
      {frames && frames.length > 0 && (
        <ul className="frame-grid" aria-label={t("nav.frames")}>
          {frames.map(f => {
            const thumb = frameThumb(f);
            const ownerName = me.role === "admin" && f.ownerId !== me.id ? owner(f.ownerId) : undefined;
            return (
              <li key={f.id} className="frame-card">
                <Link to={`/frames/${f.id}`} className="frame-card-link" aria-label={t("frames.open", { name: f.name })}>
                  <div className={`print${thumb ? "" : " print-empty"}`}>
                    {thumb ? <img src={thumb} alt="" loading="lazy" /> : <span className="print-placeholder" aria-hidden="true" />}
                  </div>
                  <div className="frame-card-body">
                    <h2>{f.name}</h2>
                    <StatusLine frame={f} now={now} />
                    <ul className="meta">
                      {!f.configured && <li className="badge badge-warn">{t("frames.notConfigured")}</li>}
                      {f.frameUser && <li>{f.frameUser.name}</li>}
                      <li>{themeName(themes, f.settings.themeId)}</li>
                      <li>{eveningMeta(f)}</li>
                      {ownerName && <li>{t("frames.owner", { name: ownerName })}</li>}
                    </ul>
                  </div>
                </Link>
              </li>
            );
          })}
          <li className="frame-card frame-add">
            <button type="button" className="frame-add-btn" onClick={() => setCreating(true)}>
              <span className="frame-add-plus" aria-hidden="true">+</span>
              <span className="sr-only">+ </span>{t("frames.new")}
            </button>
          </li>
        </ul>
      )}
      <NewFrame open={creating} onClose={() => setCreating(false)} onCreated={f => navigate(`/frames/${f.id}`)} />
    </>
  );
}

function NewFrame({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (f: AdminFrame) => void }) {
  const [name, setName] = useState("");
  const [credentialId, setCredentialId] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { keys } = useImmichKeys(open);
  const problem = nameProblem(name);
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    setTouched(true);
    if (problem) return;
    setBusy(true); setError(null);
    try { onCreated(await api<AdminFrame>("/frames", { method: "POST", body: { name: name.trim(), ...(credentialId ? { credentialId } : {}) } })); }
    catch (err) { setError(codeOf(err) === "immich_missing_permissions" ? t("error.immich_missing_permissions") : errorText(codeOf(err))); }
    finally { setBusy(false); }
  };
  const close = () => { setName(""); setCredentialId(""); setTouched(false); setError(null); onClose(); };
  return (
    <Confirm open={open} title={t("frames.newTitle")} body={t("frames.newLead")} confirmLabel={t("frames.create")}
      onConfirm={() => void submit()} onClose={close} busy={busy} error={error}>
      <TextInput label={t("frames.newName")} value={name} onChange={e => setName(e.target.value)} autoFocus
        error={touched && problem ? t(problem) : null} placeholder="Stova hjå mormor og morfar" />
      {keys && keys.length > 0 && (
        <fieldset className="key-choice">
          <legend className="field-label">{t("frames.newKey")}</legend>
          <p className="hint">{t("frames.newKeyHint")}</p>
          <label className="radio-row">
            <input type="radio" name="credential" value="" checked={credentialId === ""} onChange={() => setCredentialId("")} />
            <span>{t("frames.newKeyLater")}</span>
          </label>
          {keys.map(k => (
            <label key={k.id} className="radio-row">
              <input type="radio" name="credential" value={k.id} checked={credentialId === k.id} onChange={() => setCredentialId(k.id)} />
              <span>{keyLabel(k)}</span>
            </label>
          ))}
        </fieldset>
      )}
    </Confirm>
  );
}
