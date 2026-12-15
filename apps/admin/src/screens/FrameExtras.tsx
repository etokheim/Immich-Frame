import { useEffect, useRef, useState, type FormEvent } from "react";
import { formatTakenDate, relativeTime } from "@frame/shared/i18n";
import type { AdminFrame, Birthday, SyncCounts } from "@frame/shared";
import { api, codeOf } from "../api";
import { errorText, t } from "../i18n";
import { dateProblem, nameProblem, nextAge } from "../logic";
import { useRouter } from "../router";
import { Advanced, Button, Confirm, CopyButton, Notice, TextInput } from "../ui";
import { Step } from "./FrameDetail";

const today = () => new Date().toISOString().slice(0, 10);

export function BirthdaysSection({ frame }: { frame: AdminFrame }) {
  const [items, setItems] = useState<Birthday[] | null>(null);
  const [name, setName] = useState("");
  const [date, setDate] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const path = `/frames/${frame.id}/birthdays`;

  useEffect(() => {
    let live = true;
    api<Birthday[]>(path).then(x => live && setItems(x)).catch(e => live && setError(errorText(codeOf(e))));
    return () => { live = false; };
  }, [path]);

  const nErr = nameProblem(name), dErr = dateProblem(date);
  const add = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (nErr || dErr) return;
    setBusy(true); setError(null);
    try {
      await api<Birthday>(path, { method: "POST", body: { name: name.trim(), date } });
      setItems(await api<Birthday[]>(path));
      setName(""); setDate(""); setTouched(false);
    } catch (err) { setError(errorText(codeOf(err))); }
    finally { setBusy(false); }
  };
  const remove = async (b: Birthday) => {
    setError(null);
    try { await api(`${path}/${b.id}`, { method: "DELETE" }); setItems(list => list?.filter(x => x.id !== b.id) ?? null); }
    catch (err) { setError(errorText(codeOf(err))); }
  };

  return (
    <Step n={4} id="bursdagar" title={t("birthdays.title")} lead={t("birthdays.lead")}>
      {items && items.length === 0 && <p className="muted-box">{t("birthdays.empty")}</p>}
      {items && items.length > 0 && (
        <ul className="birthdays">
          {items.map(b => (
            <li key={b.id}>
              <span className="bd-name">{b.name}</span>
              <span className="bd-date">{formatTakenDate(b.date)}</span>
              <span className="bd-age">{t("birthdays.turns", { age: nextAge(b.date, today()) })}</span>
              <button type="button" className="icon-btn" aria-label={t("birthdays.remove", { name: b.name })} onClick={() => void remove(b)}>✕</button>
            </li>
          ))}
        </ul>
      )}
      <form className="inline-form" onSubmit={add} noValidate>
        <TextInput label={t("birthdays.name")} value={name} onChange={e => setName(e.target.value)} error={touched && nErr ? t(nErr) : null} autoComplete="off" />
        <TextInput label={t("birthdays.date")} type="date" value={date} max={today()} onChange={e => setDate(e.target.value)} error={touched && dErr ? t(dErr) : null} />
        <Button type="submit" busy={busy}>+ {t("birthdays.add")}</Button>
      </form>
      {error && <Notice tone="error">{error}</Notice>}
    </Step>
  );
}

/** The real kiosk in a scaled iframe; loaded on request so it does not run (and report status) unasked. */
function Preview({ path }: { path: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.5);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setScale(el.clientWidth / 1280));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="preview">
      <h3 className="preview-title">{t("display.preview")} <span className="live-badge"><span aria-hidden="true">●</span> {t("display.live")}</span></h3>
      <div className="preview-frame" ref={box} style={{ height: 800 * scale }}>
        {on ? (
          <iframe title={t("display.preview")} src={`${path}?preview=1`} width={1280} height={800} style={{ transform: `scale(${scale})` }} />
        ) : (
          <button type="button" className="preview-start" onClick={() => setOn(true)}>
            <span className="preview-play" aria-hidden="true">▶</span>
            <span>{t("display.preview")}</span>
          </button>
        )}
      </div>
      <p className="hint">{t("display.previewHint")}</p>
    </div>
  );
}

export function DisplaySection({ frame, onFrame }: { frame: AdminFrame; onFrame: (f: AdminFrame) => void }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rotated, setRotated] = useState(false);
  const rotate = async () => {
    setBusy(true); setError(null);
    try { onFrame(await api<AdminFrame>(`/frames/${frame.id}/rotate-display-token`, { method: "POST" })); setConfirm(false); setRotated(true); }
    catch (e) { setError(errorText(codeOf(e))); }
    finally { setBusy(false); }
  };
  const path = `/f/${encodeURIComponent(frame.displayToken)}`;
  return (
    <Step n={5} id="skjerm" title={t("display.title")} lead={t("display.lead")}>
      <div className="copy-group">
        <div className="copy-row">
          <span className="sr-only" id="display-url-label">{t("display.url")}</span>
          <code id="display-url" className="url-box" aria-labelledby="display-url-label">{frame.displayUrl}</code>
          <CopyButton text={frame.displayUrl} />
          <a className="btn btn-quiet" href={path} target="_blank" rel="noopener noreferrer">{t("display.open")} ↗</a>
        </div>
        <p className="copy-warn"><span className="copy-warn-mark" aria-hidden="true">!</span><span><strong>{t("display.secretTitle")}</strong> {t("display.secret")}</span></p>
      </div>
      {rotated && <Notice tone="success">{t("display.rotated")}</Notice>}
      {frame.syncedAt ? <Preview key={frame.displayToken} path={path} /> : <p className="muted-box">{t("display.previewNeedsImmich")}</p>}
      <div className="rotate-row">
        <Button variant="secondary" onClick={() => setConfirm(true)}>{t("display.rotate")}</Button>
        <p className="hint"><strong className="rotate-effect">{t("display.rotateEffect")}</strong> {t("display.rotateHint")}</p>
      </div>
      <Confirm open={confirm} title={t("display.rotateTitle")} body={t("display.rotateBody")} confirmLabel={t("display.rotateConfirm")}
        tone="danger" onConfirm={() => void rotate()} onClose={() => setConfirm(false)} busy={busy} error={error} />
    </Step>
  );
}

export function HaSection({ frame, onFrame }: { frame: AdminFrame; onFrame: (f: AdminFrame) => void }) {
  const [reveal, setReveal] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const masked = "•".repeat(24);
  const yaml = reveal ? frame.controlYaml : frame.controlYaml.split(frame.controlToken).join(masked);
  const rotate = async () => {
    setBusy(true); setError(null);
    try { onFrame(await api<AdminFrame>(`/frames/${frame.id}/rotate-control-token`, { method: "POST" })); setConfirm(false); }
    catch (e) { setError(errorText(codeOf(e))); }
    finally { setBusy(false); }
  };
  return (
    <Step n={6} id="home-assistant" title={t("ha.title")} lead={t("ha.lead")}>
      <Advanced summary={t("ha.show")}>
      <div className="copy-row">
        <label className="field-label" htmlFor="control-token">{t("ha.token")}</label>
        <input id="control-token" className="mono" readOnly value={reveal ? frame.controlToken : masked} />
        <Button variant="quiet" onClick={() => setReveal(r => !r)} aria-pressed={reveal}>{reveal ? t("common.hide") : t("common.show")}</Button>
        <CopyButton text={frame.controlToken} />
      </div>
      <div className="code-block">
        <div className="code-head">
          <span>{t("ha.yaml")}</span>
          <CopyButton text={frame.controlYaml} />
        </div>
        <pre><code>{yaml}</code></pre>
      </div>
      <p className="hint">{t("ha.commands")} {t("ha.secret")}</p>
      <div className="actions start">
        <Button onClick={() => setConfirm(true)}>{t("ha.rotate")}</Button>
      </div>
      </Advanced>
      <Confirm open={confirm} title={t("ha.rotateTitle")} body={t("ha.rotateBody")} confirmLabel={t("ha.rotateConfirm")}
        tone="danger" onConfirm={() => void rotate()} onClose={() => setConfirm(false)} busy={busy} error={error} />
    </Step>
  );
}

export function SyncSection({ frame, onFrame }: { frame: AdminFrame; onFrame: (f: AdminFrame) => void }) {
  const { navigate } = useRouter();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<SyncCounts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [typed, setTyped] = useState("");
  const [delBusy, setDelBusy] = useState(false);
  const [delError, setDelError] = useState<string | null>(null);
  const now = new Date();

  const sync = async () => {
    setBusy(true); setError(null); setDone(null);
    try { setDone(await api<SyncCounts>(`/frames/${frame.id}/sync`, { method: "POST" })); }
    catch (e) { setError(errorText(codeOf(e))); }
    finally {
      setBusy(false);
      api<AdminFrame>(`/frames/${frame.id}`).then(onFrame).catch(() => undefined);
    }
  };
  const remove = async () => {
    setDelBusy(true); setDelError(null);
    try { await api(`/frames/${frame.id}`, { method: "DELETE" }); navigate("/"); }
    catch (e) { setDelError(errorText(codeOf(e))); setDelBusy(false); }
  };
  const last = frame.lastSync;

  return (
    <Step n={7} id="synk" title={t("sync.title")} lead={t("sync.lead")}>
      <dl className="facts">
        <div>
          <dt>{t("sync.last")}</dt>
          <dd>{frame.syncedAt ? <time dateTime={frame.syncedAt} title={new Date(frame.syncedAt).toLocaleString("nn-NO")}>{relativeTime(frame.syncedAt, now)}</time> : t("sync.never")}
            {last?.result && <> · {t("sync.result", { assets: last.result.assets, added: last.result.added })}</>}
          </dd>
        </div>
        {last?.error && (
          <div className="is-error">
            <dt>{t("sync.error")}</dt>
            <dd><time dateTime={last.at}>{relativeTime(last.at, now)}</time> · <code>{last.error}</code></dd>
          </div>
        )}
      </dl>
      <div className="actions start">
        <Button variant="primary" busy={busy} disabled={!frame.configured} onClick={() => void sync()}>{busy ? t("sync.running") : t("sync.now")}</Button>
      </div>
      {done && <Notice tone="success">{t("sync.done", { assets: done.assets, added: done.added })}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}

      <div className="danger">
        <div>
          <h3>{t("danger.title")}</h3>
          <p>{t("danger.lead")}</p>
        </div>
        <Button variant="danger" onClick={() => { setTyped(""); setDeleting(true); }}>{t("danger.delete")}</Button>
      </div>
      <Confirm open={deleting} title={t("danger.confirmTitle", { name: frame.name })} body={t("danger.confirmBody")} confirmLabel={t("danger.confirm")}
        tone="danger" onConfirm={() => void remove()} onClose={() => setDeleting(false)} busy={delBusy} error={delError}
        confirmDisabled={typed.trim() !== frame.name}>
        <TextInput label={t("frame.nameLabel")} value={typed} onChange={e => setTyped(e.target.value)} autoComplete="off" placeholder={frame.name} />
      </Confirm>
    </Step>
  );
}
