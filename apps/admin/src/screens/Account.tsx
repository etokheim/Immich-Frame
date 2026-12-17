import { useEffect, useRef, useState, type FormEvent } from "react";
import type { LinkTakeover, OnboardingStatus } from "@frame/shared";
import { api, codeOf } from "../api";
import { useSession } from "../App";
import { errorText, t } from "../i18n";
import { passwordProblem } from "../logic";
import { useRouter } from "../router";
import { Button, Confirm, Notice, PageHead, TextInput } from "../ui";

const LINK_RESULTS = ["done", "takeover", "identity_in_use", "already_linked", "session"] as const;
type LinkResult = (typeof LINK_RESULTS)[number];

export function Account() {
  const { me, refresh } = useSession();
  const { search, navigate, path } = useRouter();
  const [sso, setSso] = useState<OnboardingStatus["oidc"]>(null);
  const [passwordLogin, setPasswordLogin] = useState<OnboardingStatus["passwordLogin"]>("all");
  const raw = search.get("link");
  const [result, setResult] = useState<LinkResult | null>(LINK_RESULTS.includes(raw as LinkResult) ? (raw as LinkResult) : null);
  const [takeover, setTakeover] = useState<LinkTakeover | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    api<OnboardingStatus>("/auth/onboarding").then(s => { setSso(s.oidc); setPasswordLogin(s.passwordLogin); }).catch(() => {});
  }, []);
  // The SSO round trip comes back here with ?link=…: read it once, then keep the address clean.
  useEffect(() => {
    if (!raw) return;
    navigate(path, { replace: true });
    if (raw === "done") void refresh();
    if (raw === "takeover") {
      answered.current = false;
      api<LinkTakeover>("/auth/oidc/link/takeover").then(setTakeover).catch(e => { setResult(null); setError(errorText(codeOf(e))); });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connect = async () => {
    setBusy("connect"); setError(null); setResult(null);
    try {
      const { url } = await api<{ url: string }>("/auth/oidc/link", { method: "POST", body: {} });
      window.location.assign(url);
    } catch (e) { setError(errorText(codeOf(e))); setBusy(null); }
  };
  const disconnect = async () => {
    setBusy("disconnect"); setError(null); setResult(null);
    try { await api("/auth/oidc/link", { method: "DELETE" }); await refresh(); }
    catch (e) { setError(errorText(codeOf(e))); }
    finally { setBusy(null); }
  };
  // The dialog also reports «close» after a confirmed take-over; only the first answer counts.
  const answered = useRef(false);
  const finishTakeover = async (accept: boolean) => {
    if (answered.current) return;
    answered.current = true;
    setBusy(accept ? "takeover" : "cancel"); setError(null);
    try {
      await api("/auth/oidc/link/takeover", { method: accept ? "POST" : "DELETE" });
      setTakeover(null); setResult(accept ? "done" : null);
      if (accept) await refresh();
    } catch (e) { setError(errorText(codeOf(e))); setTakeover(null); setResult(null); }
    finally { setBusy(null); }
  };

  const passwordUsable = me.password && (passwordLogin === "all" || (passwordLogin === "admins" && me.role === "admin"));
  const ssoName = sso?.buttonText.replace(/^Logg inn med\s+/i, "") || t("users.oidc");

  return (
    <>
      <PageHead kicker={t("account.kicker")} title={me.username} />
      <section className="panel">
        <dl className="facts">
          <div><dt>{t("account.signedInAs")}</dt><dd>{me.username}</dd></div>
          {me.displayName && <div><dt>{t("account.name")}</dt><dd>{me.displayName}</dd></div>}
          <div><dt>{t("account.role")}</dt><dd>{t(`users.role.${me.role}`)}</dd></div>
        </dl>
      </section>

      <section className="panel" data-section="sign-in">
        <h2>{t("account.methods")}</h2>
        <p className="lead">{t("account.methodsLead")}</p>
        {result === "done" && <Notice tone="success">{t("account.link.done", { sso: ssoName })}</Notice>}
        {result && result !== "done" && result !== "takeover" && <Notice tone="error">{t(`account.link.${result}`, { sso: ssoName })}</Notice>}
        {error && <Notice tone="error">{error}</Notice>}
        <ul className="method-list">
          <li className="method-row" data-method="password">
            <div className="method-main">
              <p className="method-name">{t("account.methodPassword")}{me.password && <span className="badge badge-accent">{t("account.inUse")}</span>}</p>
              <p className="hint">{me.password ? (passwordUsable ? t("account.passwordOn") : t("account.passwordPaused")) : t("account.passwordNone")}</p>
            </div>
          </li>
          {sso && (
            <li className="method-row" data-method="sso">
              <div className="method-main">
                <p className="method-name">{ssoName}{me.sso && <span className="badge badge-accent">{t("account.linked")}</span>}</p>
                <p className="hint">{me.sso ? t("account.ssoOn", { sso: ssoName }) : t("account.ssoOff", { sso: ssoName })}</p>
              </div>
              {me.sso ? (
                <Button variant="quiet" busy={busy === "disconnect"} disabled={!passwordUsable}
                  title={!passwordUsable ? t("error.last_login_method") : undefined} onClick={() => void disconnect()}>
                  {t("account.disconnect")}
                </Button>
              ) : (
                <Button variant="primary" busy={busy === "connect"} onClick={() => void connect()}>{t("account.connect", { sso: ssoName })}</Button>
              )}
            </li>
          )}
        </ul>
      </section>

      {me.password ? <PasswordPanel canRemove={me.sso && !!sso} onRemove={() => setRemoving(true)} /> : (
        <section className="panel">
          <h2>{t("account.password")}</h2>
          <p className="lead">{t("account.oidc")}</p>
        </section>
      )}

      <Confirm open={!!takeover} title={t("account.takeover.title")} confirmLabel={t("account.takeover.confirm", { other: takeover?.username ?? "" })} tone="danger"
        busy={busy === "takeover"} onConfirm={() => void finishTakeover(true)} onClose={() => void finishTakeover(false)}
        body={takeover ? t("account.takeover.body", { other: takeover.displayName ? `${takeover.username} (${takeover.displayName})` : takeover.username, sso: ssoName }) : undefined}>
        {takeover && <p className="takeover-result">{t("account.takeover.result", { other: takeover.username, me: me.username, sso: ssoName })}</p>}
      </Confirm>
      <RemovePassword open={removing} onClose={() => setRemoving(false)} onDone={async () => { setRemoving(false); await refresh(); }} />
    </>
  );
}

function PasswordPanel({ canRemove, onRemove }: { canRemove: boolean; onRemove: () => void }) {
  const { me } = useSession();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const nErr = passwordProblem(next) ?? (next === current && next ? "valid.passwordSame" : null);
  const rErr = next === repeat ? null : "valid.passwordMismatch";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true); setOk(false);
    if (!current || nErr || rErr) return;
    setBusy(true); setError(null);
    try {
      await api("/auth/password", { method: "PUT", body: { currentPassword: current, newPassword: next } });
      setOk(true); setCurrent(""); setNext(""); setRepeat(""); setTouched(false);
    } catch (err) {
      const code = codeOf(err);
      setError(code === "invalid_credentials" ? t("error.invalid_credentials") : errorText(code));
    } finally { setBusy(false); }
  };

  return (
    <section className="panel">
      <h2>{t("account.password")}</h2>
      <p className="lead">{t("account.passwordLead")}</p>
      <form className="stack narrow" onSubmit={submit} noValidate>
        <input type="text" autoComplete="username" value={me.username} readOnly hidden />
        <TextInput label={t("field.currentPassword")} type="password" autoComplete="current-password" value={current} onChange={e => setCurrent(e.target.value)}
          error={touched && !current ? t("valid.currentRequired") : null} />
        <TextInput label={t("field.newPassword")} type="password" autoComplete="new-password" value={next} onChange={e => setNext(e.target.value)}
          hint={t("field.passwordHint")} error={touched && nErr ? t(nErr) : null} />
        <TextInput label={t("field.passwordRepeat")} type="password" autoComplete="new-password" value={repeat} onChange={e => setRepeat(e.target.value)}
          error={touched && !nErr && rErr ? t(rErr) : null} />
        {error && <Notice tone="error">{error}</Notice>}
        {ok && <Notice tone="success">{t("account.passwordChanged")}</Notice>}
        <div className="actions start">
          <Button type="submit" variant="primary" busy={busy}>{t("account.password")}</Button>
          {canRemove && <Button variant="quiet" onClick={onRemove}>{t("account.removePassword")}</Button>}
        </div>
      </form>
    </section>
  );
}

function RemovePassword({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => Promise<void> }) {
  const [current, setCurrent] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => { setCurrent(""); setError(null); onClose(); };
  const confirm = async () => {
    if (!current) { setError(t("valid.currentRequired")); return; }
    setBusy(true); setError(null);
    try { await api("/auth/password", { method: "DELETE", body: { currentPassword: current } }); setCurrent(""); await onDone(); }
    catch (e) { const code = codeOf(e); setError(code === "invalid_credentials" ? t("error.invalid_credentials") : errorText(code)); }
    finally { setBusy(false); }
  };
  return (
    <Confirm open={open} title={t("account.removePassword")} body={t("account.removePasswordBody")} confirmLabel={t("account.removePassword")}
      tone="danger" busy={busy} error={error} onConfirm={() => void confirm()} onClose={close}>
      <TextInput label={t("field.currentPassword")} type="password" autoComplete="current-password" value={current} onChange={e => setCurrent(e.target.value)} />
    </Confirm>
  );
}
