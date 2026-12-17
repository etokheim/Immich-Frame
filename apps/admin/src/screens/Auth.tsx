import { useState, type FormEvent } from "react";
import type { AdminUser, OnboardingStatus } from "@frame/shared";
import { api, codeOf } from "../api";
import { errorText, t } from "../i18n";
import { passwordProblem, usernameProblem } from "../logic";
import { useRouter } from "../router";
import { Button, Notice, TextInput } from "../ui";

/**
 * A small gallery wall drawn in SVG: three matted prints in a fixed grid (no overlap at any panel size)
 * with abstract illustrations instead of photos. Decorative only.
 */
function GalleryWall() {
  return (
    <div className="gallery-wall" aria-hidden="true">
      <figure className="g-print g-tall">
        <svg viewBox="0 0 80 104" preserveAspectRatio="xMidYMid slice">
          <rect width="80" height="104" fill="#e9d9bf" />
          <circle cx="56" cy="30" r="11" fill="#e7a86b" />
          <path d="M0 70 Q20 54 40 64 T80 58 V104 H0Z" fill="#a9b48f" />
          <path d="M0 82 Q24 70 46 80 T80 76 V104 H0Z" fill="#7d8b66" />
          <path d="M18 104 V74 M18 78 q-6 -6 -9 -2 M18 82 q6 -7 10 -3" stroke="#4f5a3f" strokeWidth="2" fill="none" strokeLinecap="round" />
          <circle cx="18" cy="70" r="8" fill="#5f6d4a" />
        </svg>
      </figure>
      <figure className="g-print g-square">
        <svg viewBox="0 0 60 60" preserveAspectRatio="xMidYMid slice">
          <rect width="60" height="60" fill="#cfdde0" />
          <path d="M0 38 H60 V60 H0Z" fill="#7fa0ad" />
          <path d="M0 44 Q15 41 30 44 T60 44 V60 H0Z" fill="#5f8391" />
          <path d="M20 38 L30 18 L40 38Z" fill="#f3ece0" />
          <path d="M30 18 V38" stroke="#8a6f52" strokeWidth="1.2" />
          <path d="M22 39 H40 L37 42 H25Z" fill="#8a6f52" />
        </svg>
      </figure>
      <figure className="g-print g-wide">
        <svg viewBox="0 0 80 60" preserveAspectRatio="xMidYMid slice">
          <rect width="80" height="60" fill="#f0e2cf" />
          <circle cx="28" cy="27" r="9" fill="#c98f6b" />
          <path d="M16 60 Q18 40 28 38 Q38 40 40 60Z" fill="#a4502b" />
          <circle cx="52" cy="31" r="7" fill="#b98563" />
          <path d="M43 60 Q44 44 52 43 Q60 44 61 60Z" fill="#6b7f8e" />
          <path d="M8 12 h10 M62 10 h12" stroke="#d9c4a6" strokeWidth="2" strokeLinecap="round" />
        </svg>
      </figure>
    </div>
  );
}

function AuthFrame({ kicker, title, lead, children, aside }: { kicker: string; title: string; lead: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <div className="auth">
      <div className="auth-wall">
        <GalleryWall />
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

function OidcButton({ status, primary = false }: { status: OnboardingStatus; primary?: boolean }) {
  if (!status.oidc) return null;
  return <a className={`btn ${primary ? "btn-primary" : "btn-secondary"} btn-wide`} href={status.oidc.startUrl}>{status.oidc.buttonText}</a>;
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
      {(() => {
        const form = (
          <form className="stack" onSubmit={submit} noValidate>
            <TextInput label={t("field.username")} autoComplete="username" value={username} onChange={e => setUsername(e.target.value)}
              autoFocus={status.passwordLogin === "all"} />
            <TextInput label={t("field.password")} type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} />
            <Button type="submit" variant={status.passwordLogin === "all" ? "primary" : "secondary"} busy={busy}
              className={`btn ${status.passwordLogin === "all" ? "btn-primary" : "btn-secondary"} btn-wide`}>{t("login.submit")}</Button>
          </form>
        );
        // SSO first; with password sign-in for administrators only, the form folds away as a recovery path
        if (status.oidc && status.passwordLogin === "admins") return (
          <div className="stack">
            <OidcButton status={status} primary />
            <details className="admin-login" open={urlError === "oidc_unavailable" || undefined}>
              <summary>{t("login.adminPassword")}</summary>
              <p className="hint">{t("login.adminPasswordHint")}</p>
              {form}
            </details>
          </div>
        );
        return (
          <>
            {status.localLoginEnabled ? form : <p className="hint">{t("login.localDisabled")}</p>}
            {status.oidc && (
              <div className="stack">
                {status.localLoginEnabled && <p className="or"><span>{t("login.or")}</span></p>}
                <OidcButton status={status} primary={!status.localLoginEnabled} />
              </div>
            )}
          </>
        );
      })()}
    </AuthFrame>
  );
}
