import { useEffect, useState } from "react";
import type { InstanceInfo, PasswordLogin } from "@frame/shared";
import { api, codeOf } from "../api";
import { useSession } from "../App";
import { errorText, t } from "../i18n";
import { Link } from "../router";
import { Button, Confirm, Loading, Notice, PageHead, Segmented } from "../ui";

const ORDER: Record<PasswordLogin, number> = { all: 0, admins: 1, off: 2 };

/** Password sign-in policy (decision 0021): set here, pinned by AUTH_PASSWORD_LOGIN, recoverable from the container. */
function SignInPanel({ info, onChange }: { info: InstanceInfo; onChange: (info: InstanceInfo) => void }) {
  const { me } = useSession();
  const p = info.passwordLogin;
  const [value, setValue] = useState<PasswordLogin>(p.value);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const stricter = ORDER[value] > ORDER[p.value];
  const losing = value === "off" ? info.passwordOnly.admins + info.passwordOnly.users : value === "admins" ? info.passwordOnly.users : 0;
  const blocked = value !== "all" && !me.sso;
  const save = async (next: PasswordLogin | null) => {
    setBusy(true); setError(null); setSaved(false);
    try {
      const updated = await api<InstanceInfo>("/instance/auth", { method: "PUT", body: { passwordLogin: next } });
      onChange(updated); setValue(updated.passwordLogin.value); setConfirming(false); setSaved(true);
    } catch (e) { setError(errorText(codeOf(e))); setConfirming(false); }
    finally { setBusy(false); }
  };
  const options = (["all", "admins", "off"] as const).map(v => ({ value: v, label: t(`instance.password.${v}`) }));
  return (
    <section className="panel" data-section="sign-in">
      <h2>{t("instance.signIn")}</h2>
      <p className="lead">{t("instance.signInLead")}</p>
      <Segmented label={t("instance.passwordLogin")} value={value} options={options} disabled={p.locked || busy}
        onChange={v => { setValue(v); setSaved(false); setError(null); }} hint={t(`instance.password.${value}Hint`)} />
      {p.locked && <Notice tone="info">{t("instance.passwordLocked", { value: t(`instance.password.${p.value}`) })}</Notice>}
      {!p.locked && blocked && (
        <Notice tone="warn">{t("instance.linkFirst")} <Link to="/account">{t("instance.linkFirstLink")}</Link></Notice>
      )}
      {!p.locked && !blocked && value !== p.value && losing > 0 && (
        <Notice tone="warn">{t("instance.passwordLosing", { count: losing })}</Notice>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {saved && <Notice tone="success">{t("instance.passwordSaved")}</Notice>}
      {!p.locked && (
        <div className="actions start">
          <Button variant="primary" busy={busy} disabled={value === p.value || blocked}
            onClick={() => (stricter ? setConfirming(true) : void save(value))}>{t("common.save")}</Button>
          {p.source === "setting" && <Button variant="quiet" disabled={busy} onClick={() => void save(null)}>{t("instance.passwordDefault")}</Button>}
        </div>
      )}
      <div className="recovery">
        <p className="hint">{t("instance.passwordRecovery")}</p>
        <code className="recovery-cmd">node apps/server/dist/server.mjs auth password-login all</code>
      </div>
      <Confirm open={confirming} title={t("instance.passwordConfirmTitle")} tone="danger" busy={busy}
        body={t(`instance.password.${value}Confirm`, { count: losing })} confirmLabel={t(`instance.password.${value}`)}
        onConfirm={() => void save(value)} onClose={() => setConfirming(false)} />
    </section>
  );
}

export function Instance() {
  const [info, setInfo] = useState<InstanceInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api<InstanceInfo>("/instance").then(setInfo).catch(e => setError(errorText(codeOf(e)))); }, []);

  return (
    <>
      <PageHead kicker={t("instance.kicker")} title={t("instance.title")} lead={t("instance.lead")} />
      {error && <Notice tone="error">{error}</Notice>}
      {!info && !error && <Loading />}
      {info?.oidc && <SignInPanel info={info} onChange={setInfo} />}
      {info && (
        <section className="panel">
          <dl className="facts wide">
            <div><dt>{t("instance.appUrl")}</dt><dd><code>{info.appUrl}</code></dd></div>
            <div><dt>{t("instance.authMode")}</dt><dd>{t(`instance.auth.${info.authMode}`)} <code className="dim">{info.authMode}</code></dd></div>
            <div>
              <dt>{t("instance.oidc")}</dt>
              <dd>{info.oidc ? (
                <dl className="sub">
                  <div><dt>{t("instance.oidcIssuer")}</dt><dd><code>{info.oidc.issuer}</code></dd></div>
                  <div><dt>{t("instance.oidcButton")}</dt><dd>{info.oidc.buttonText}</dd></div>
                  <div><dt>{t("instance.oidcAdminGroups")}</dt><dd>{info.oidc.adminGroups ? t("common.on") : t("common.off")}</dd></div>
                </dl>
              ) : t("instance.oidcNone")}</dd>
            </div>
            <div><dt>{t("instance.ancestors")}</dt><dd><code>{info.frameAncestors}</code></dd></div>
            <div><dt>{t("instance.immich")}</dt><dd>{info.immichUrl ? <code>{info.immichUrl}</code> : t("common.none")}</dd></div>
            {info.albumFilter && <div><dt>{t("instance.albumFilter")}</dt><dd>{t("instance.albumFilterOn")}</dd></div>}
            <div><dt>{t("instance.build")}</dt><dd><code>{info.buildId}</code></dd></div>
          </dl>
          <p className="hint">{t("instance.docs")}</p>
        </section>
      )}
    </>
  );
}
