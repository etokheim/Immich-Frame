import { useState, type FormEvent } from "react";
import { api, codeOf } from "../api";
import { useSession } from "../App";
import { errorText, t } from "../i18n";
import { passwordProblem } from "../logic";
import { Button, Notice, PageHead, TextInput } from "../ui";

export function Account() {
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
    <>
      <PageHead kicker={t("account.kicker")} title={me.username} />
      <section className="panel">
        <dl className="facts">
          <div><dt>{t("account.signedInAs")}</dt><dd>{me.username}</dd></div>
          <div><dt>{t("account.role")}</dt><dd>{t(`users.role.${me.role}`)}</dd></div>
          <div><dt>{t("account.provider")}</dt><dd>{me.authProvider === "oidc" ? t("users.oidc") : t("users.local")}</dd></div>
        </dl>
      </section>
      <section className="panel">
        <h2>{t("account.password")}</h2>
        {me.authProvider === "oidc" ? <p className="lead">{t("account.oidc")}</p> : (
          <>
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
              <div className="actions start"><Button type="submit" variant="primary" busy={busy}>{t("account.password")}</Button></div>
            </form>
          </>
        )}
      </section>
    </>
  );
}
