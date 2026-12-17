import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { formatTakenDate, relativeTime } from "@frame/shared/i18n";
import type { AdminFrame, Birthday, FrameSettings, HiddenPhoto, SyncCounts } from "@frame/shared";
import { api, codeOf } from "../api";
import { errorText, t } from "../i18n";
import { dateProblem, isOnline, nameProblem, nextAge, PREVIEW_SIZES, previewScale, type PreviewSize } from "../logic";
import { useRouter } from "../router";
import { Advanced, Button, Confirm, CopyButton, Notice, PHONE_QUERY, Segmented, TextInput, useMedia } from "../ui";
import { Step, useImmichKeys, type Collapse } from "./FrameDetail";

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
    <Step id="bursdagar" title={t("birthdays.title")} lead={t("birthdays.lead")}>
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

type PreviewTime = "auto" | "day" | "evening";
/**
 * The real kiosk (`?preview=1`: no status or shown reports, no wake lock) in a scaled iframe, loaded on
 * request. It receives unsaved settings and a forced day/evening by same-origin postMessage.
 */
function Preview({ path, settings, draft }: { path: string; settings: FrameSettings; draft: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const phone = useMedia(PHONE_QUERY);
  const [width, setWidth] = useState(0);
  const [on, setOn] = useState(false);
  const [size, setSize] = useState<PreviewSize>(PREVIEW_SIZES[0]!);
  const [time, setTime] = useState<PreviewTime>("auto");
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const send = useCallback(() => {
    // «Kveld» previews both the dark appearance and evening dimming (decision 0019)
    frame.current?.contentWindow?.postMessage({ type: "immich-family-frame:preview", settings, evening: time === "auto" ? null : time === "evening",
      scheme: time === "auto" ? null : time === "evening" ? "dark" : "light" }, location.origin);
  }, [settings, time]);
  useEffect(() => {
    const ready = (e: MessageEvent) => {
      if (e.origin === location.origin && e.source === frame.current?.contentWindow && (e.data as { type?: string } | null)?.type === "immich-family-frame:preview-ready") send();
    };
    addEventListener("message", ready);
    return () => removeEventListener("message", ready);
  }, [send]);
  useEffect(() => { if (on) send(); }, [on, send]);
  const scale = previewScale(size, width, phone ? 460 : 560);
  const h = Math.round(size.height * scale), w = Math.round(size.width * scale);
  return (
    <div className="preview">
      <h3 className="preview-title">{t("display.preview")} <span className="live-badge"><span aria-hidden="true">●</span> {t("display.live")}</span></h3>
      <div className="preview-tools">
        <Segmented<PreviewSize["id"]> label={t("display.previewSize")} value={size.id} onChange={v => setSize(PREVIEW_SIZES.find(x => x.id === v)!)}
          options={PREVIEW_SIZES.map(x => ({ value: x.id, label: t(`display.size.${x.id}`) }))} />
        <Segmented<PreviewTime> label={t("display.previewTime")} value={time} onChange={setTime}
          options={(["auto", "day", "evening"] as const).map(v => ({ value: v, label: t(`display.time.${v}`) }))} />
      </div>
      <div className="preview-stage" ref={box} style={{ height: h ? h + 16 : undefined }}>
        <div className="preview-frame" style={{ width: w + 16, height: h + 16 }} data-size={size.id}>
          {on ? (
            <iframe ref={frame} title={t("display.preview")} src={`${path}?preview=1`} width={size.width} height={size.height}
              style={{ transform: `scale(${scale})` }} onLoad={send} />
          ) : (
            <button type="button" className="preview-start" onClick={() => setOn(true)}>
              <span className="preview-play" aria-hidden="true">▶</span>
              <span>{t("display.preview")}</span>
            </button>
          )}
        </div>
      </div>
      {draft && on && <p className="preview-draft" role="status">{t("display.previewDraft")}</p>}
      <p className="hint">{t("display.previewHint")}</p>
    </div>
  );
}

export function DisplaySection({ frame, onFrame, draft }: { frame: AdminFrame; onFrame: (f: AdminFrame) => void; draft?: FrameSettings | null }) {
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
    <Step id="skjerm" title={t("display.title")} lead={t("display.lead")}>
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
      {frame.syncedAt ? <Preview key={frame.displayToken} path={path} settings={draft ?? frame.settings} draft={!!draft} /> : <p className="muted-box">{t("display.previewNeedsImmich")}</p>}
      <div className="rotate-row">
        <Button variant="secondary" onClick={() => setConfirm(true)}>{t("display.rotate")}</Button>
        <p className="hint"><strong className="rotate-effect">{t("display.rotateEffect")}</strong> {t("display.rotateHint")}</p>
      </div>
      <Confirm open={confirm} title={t("display.rotateTitle")} body={t("display.rotateBody")} confirmLabel={t("display.rotateConfirm")}
        tone="danger" onConfirm={() => void rotate()} onClose={() => setConfirm(false)} busy={busy} error={error} />
    </Step>
  );
}

export function HaSection({ frame, onFrame, collapse }: { frame: AdminFrame; onFrame: (f: AdminFrame) => void; collapse?: Collapse }) {
  const [reveal, setReveal] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const masked = "•".repeat(24);
  const rotate = async () => {
    setBusy(true); setError(null);
    try { onFrame(await api<AdminFrame>(`/frames/${frame.id}/rotate-control-token`, { method: "POST" })); setConfirm(false); }
    catch (e) { setError(errorText(codeOf(e))); }
    finally { setBusy(false); }
  };
  return (
    <Step id="home-assistant" title={t("ha.title")} lead={t("ha.lead")} collapse={collapse}>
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
        <pre tabIndex={0} aria-label={t("ha.yaml")}><code>{frame.controlYaml}</code></pre>
      </div>
      <p className="hint">{t("ha.secret")}</p>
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
  const [removeKey, setRemoveKey] = useState(false);
  const { keys } = useImmichKeys(deleting && !!frame.credentialId);
  // Offer removing the saved key only when this frame is its last user.
  const lastUser = !!frame.credentialId && keys?.find(k => k.id === frame.credentialId)?.frameCount === 1;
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
    try { await api(`/frames/${frame.id}${lastUser && removeKey ? "?removeKey=1" : ""}`, { method: "DELETE" }); navigate("/"); }
    catch (e) { setDelError(errorText(codeOf(e))); setDelBusy(false); }
  };
  const last = frame.lastSync;

  return (
    <Step id="synk" title={t("sync.title")} lead={t("sync.lead")}>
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
        <Button variant="danger" onClick={() => { setTyped(""); setRemoveKey(false); setDeleting(true); }}>{t("danger.delete")}</Button>
      </div>
      <Confirm open={deleting} title={t("danger.confirmTitle", { name: frame.name })} body={t("danger.confirmBody")} confirmLabel={t("danger.confirm")}
        tone="danger" onConfirm={() => void remove()} onClose={() => setDeleting(false)} busy={delBusy} error={delError}
        confirmDisabled={typed.trim() !== frame.name}>
        <TextInput label={t("frame.nameLabel")} value={typed} onChange={e => setTyped(e.target.value)} autoComplete="off" placeholder={frame.name} />
        {lastUser && (
          <label className="check-row">
            <input type="checkbox" checked={removeKey} onChange={e => setRemoveKey(e.target.checked)} />
            <span>{t("danger.removeKey")}</span>
          </label>
        )}
      </Confirm>
    </Step>
  );
}

/**
 * Photos hidden from this frame (stored here, not in Immich). Optional and folded at the very end of the
 * frame page: hiding happens on the frame itself (tap a photo, «Skjul frå ramma»), and the frame's
 * overview has a «Skjulte» tab for showing photos again (decision 0020). There is no «on screen now»
 * block here: with several displays per frame it could only show one of them.
 */
export function HiddenSection({ frame, onChanged }: { frame: AdminFrame; onChanged: () => void }) {
  const [items, setItems] = useState<HiddenPhoto[] | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const path = `/frames/${frame.id}/hidden`;
  const load = useCallback(() => api<HiddenPhoto[]>(path).then(setItems).catch(e => setError(errorText(codeOf(e)))), [path]);
  useEffect(() => { if (frame.configured && open) void load(); }, [frame.configured, frame.hiddenCount, open, load]);
  const show = async (id: string) => {
    setBusy(id); setError(null);
    try {
      await api(`${path}/${encodeURIComponent(id)}`, { method: "DELETE" });
      await load(); onChanged();
    } catch (e) { setError(errorText(codeOf(e))); }
    finally { setBusy(null); }
  };
  const when = (h: HiddenPhoto) => (h.takenAt ? formatTakenDate(h.takenAt.slice(0, 10)) : t("hidden.undated"));
  const title = t("hidden.title");
  const summary = frame.hiddenCount === 0 ? t("hidden.empty") : frame.hiddenCount === 1 ? t("summary.hiddenOne") : t("summary.hiddenCount", { count: frame.hiddenCount });
  return (
    <section className={`step is-collapsible${open ? "" : " is-collapsed"}`} id="skjulte" aria-labelledby="skjulte-title">
      <header className="step-head">
        <div className="step-title">
          <h2 id="skjulte-title">{title}</h2>
          {open ? <p className="lead">{t("hidden.lead")}</p> : <p className="step-summary">{summary}</p>}
        </div>
        <button type="button" className="btn btn-quiet btn-small step-toggle" aria-expanded={open} aria-controls="skjulte-body"
          aria-label={t(open ? "section.closeLabel" : "section.editLabel", { title })} onClick={() => setOpen(!open)}>
          {open ? t("section.close") : t("hidden.open")}
          <span className="step-chevron" aria-hidden="true" />
        </button>
      </header>
      <div className="step-body" id="skjulte-body" hidden={!open}>
        {items && items.length === 0 && <p className="muted-box">{t("hidden.empty")}</p>}
        {items && items.length > 0 && (
          <ul className="thumbs hidden-list">
            {items.map(h => (
              <li key={h.assetId} className="thumb" data-asset={h.assetId}>
                <img src={h.thumbUrl} alt="" loading="lazy" />
                <div className="thumb-meta">
                  <span className="thumb-date">{when(h)}</span>
                  <span className="hint">{[h.albumName, h.source === "display" ? t("hidden.byDisplay") : t("hidden.byAdmin")].filter(Boolean).join(" · ")}</span>
                </div>
                <Button className="btn btn-secondary btn-small" busy={busy === h.assetId} aria-label={t("hidden.showLabel", { when: when(h) })}
                  onClick={() => void show(h.assetId)}>{t("hidden.show")}</Button>
              </li>
            ))}
          </ul>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </section>
  );
}
