import { useState, type FormEvent } from "react";
import type { AdminUser, OnboardingStatus } from "@frame/shared";
import { api, codeOf } from "../api";
import { errorText, t } from "../i18n";
import { passwordProblem, usernameProblem } from "../logic";
import { useRouter } from "../router";
import { Button, Notice, TextInput } from "../ui";

function AuthFrame({ kicker, title, lead, children, aside }: { kicker: string; title: string; lead: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <div className="auth">
      <div className="auth-wall" aria-hidden="true">
        <div className="auth-print p1"><span /></div>
        <div className="auth-print p2"><span /></div>
        <div className="auth-print p3"><span /></div>
        <p className="auth-wall-caption">{t("app.tagline")}</p>
      </div>
      <main className="auth-panel" id="main">
        <p className="brand auth-brand"><span className="brand-mark" aria-hidden="true" /><span className="brand-name">{t("app.name")}</span></p>
        <p className="kicker">{kicker}</p>
        <h1>{title}</h1>
        <p className="lead">{lead}</p>
        {aside}
        {children}
      </main>
    </div>
  );
}

function OidcButton({ status }: { status: OnboardingStatus }) {
  if (!status.oidc) return null;
  return <a className="btn btn-secondary btn-wide" href={status.oidc.startUrl}>{status.oidc.buttonText}</a>;
}

export function Onboarding({ status, onDone, urlError }: { status: OnboardingStatus; onDone: () => Promise<void>; urlError: string | null }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const uErr = usernameProblem(username), pErr = passwordProblem(password), rErr = password === repeat ? null : "valid.passwordMismatch";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (uErr || pErr || rErr) return;
    setBusy(true); setError(null);
    try {
      await api<AdminUser>("/auth/onboarding", { method: "POST", body: { username: username.trim(), password } });
      await onDone();
    } catch (err) {
      setError(errorText(codeOf(err)));
      if (codeOf(err) === "onboarding_complete") await onDone();
    } finally { setBusy(false); }
  };

  return (
    <AuthFrame kicker={t("onboarding.kicker")} title={t("onboarding.title")} lead={t("onboarding.lead")}
      aside={<Notice tone="info">{t("onboarding.notImmich")}</Notice>}>
      {urlError && <Notice tone="error">{errorText(urlError)}</Notice>}
      {status.localOnboardingEnabled ? (
        <form className="stack" onSubmit={submit} noValidate>
          <TextInput label={t("field.username")} autoComplete="username" value={username} onChange={e => setUsername(e.target.value)}
            error={touched && uErr ? t(uErr) : null} autoFocus />
          <TextInput label={t("field.password")} type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)}
            hint={t("field.passwordHint")} error={touched && pErr ? t(pErr) : null} />
          <TextInput label={t("field.passwordRepeat")} type="password" autoComplete="new-password" value={repeat} onChange={e => setRepeat(e.target.value)}
            error={touched && !pErr && rErr ? t(rErr) : null} />
          {error && <Notice tone="error">{error}</Notice>}
          <Button type="submit" variant="primary" busy={busy} className="btn btn-primary btn-wide">{t("onboarding.submit")}</Button>
          <p className="hint center">{t("onboarding.steps")}</p>
        </form>
      ) : (
        <div className="stack">
          <p>{t("onboarding.oidcOnly")}</p>
          <OidcButton status={status} />
        </div>
      )}
    </AuthFrame>
  );
}

export function Login({ status, onDone }: { status: OnboardingStatus; onDone: () => Promise<void> }) {
  const { search } = useRouter();
  const urlError = search.get("error");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(urlError ? errorText(urlError) : null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) { setError(t("error.invalid_credentials")); return; }
    setBusy(true); setError(null);
    try {
      await api<AdminUser>("/auth/login", { method: "POST", body: { username: username.trim(), password } });
      await onDone();
    } catch (err) {
      setError(errorText(codeOf(err)));
    } finally { setBusy(false); }
  };

  return (
    <AuthFrame kicker={t("login.kicker")} title={t("login.title")} lead={t("login.lead")}>
      {error && <Notice tone="error">{error}</Notice>}
      {status.localLoginEnabled ? (
        <form className="stack" onSubmit={submit} noValidate>
          <TextInput label={t("field.username")} autoComplete="username" value={username} onChange={e => setUsername(e.target.value)} autoFocus />
          <TextInput label={t("field.password")} type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} />
          <Button type="submit" variant="primary" busy={busy} className="btn btn-primary btn-wide">{t("login.submit")}</Button>
        </form>
      ) : <p className="hint">{t("login.localDisabled")}</p>}
      {status.oidc && (
        <div className="stack">
          {status.localLoginEnabled && <p className="or"><span>{t("login.or")}</span></p>}
          <OidcButton status={status} />
        </div>
      )}
    </AuthFrame>
  );
}
