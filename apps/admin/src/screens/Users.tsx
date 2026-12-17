import { useEffect, useState, type FormEvent } from "react";
import type { AdminUser, InstanceInfo, UserRole } from "@frame/shared";
import { api, codeOf } from "../api";
import { useSession } from "../App";
import { errorText, t } from "../i18n";
import { generatePassword, passwordProblem, usernameProblem } from "../logic";
import { Button, Confirm, CopyButton, Loading, Notice, PageHead, Switch, TextInput } from "../ui";

export function Users() {
  const { me } = useSession();
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [instance, setInstance] = useState<InstanceInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<AdminUser | null>(null);
  const [delBusy, setDelBusy] = useState(false);
  const [delError, setDelError] = useState<string | null>(null);

  const load = async () => {
    try { setUsers(await api<AdminUser[]>("/users")); setError(null); }
    catch (e) { setError(errorText(codeOf(e))); }
  };
  useEffect(() => {
    void load();
    api<InstanceInfo>("/instance").then(setInstance).catch(() => undefined);
  }, []);

  const admins = users?.filter(u => u.role === "admin").length ?? 0;
  const updateUser = async (u: AdminUser, body: {role: UserRole} | {email: string | null}) => {
    setPending(u.id); setError(null);
    try { const saved = await api<AdminUser>(`/users/${u.id}`, { method: "PATCH", body }); setUsers(list => list?.map(x => (x.id === u.id ? saved : x)) ?? null); }
    catch (e) { setError(errorText(codeOf(e))); }
    finally { setPending(null); }
  };
  const remove = async () => {
    if (!deleting) return;
    setDelBusy(true); setDelError(null);
    try { await api(`/users/${deleting.id}`, { method: "DELETE" }); setDeleting(null); await load(); }
    catch (e) { setDelError(errorText(codeOf(e))); }
    finally { setDelBusy(false); }
  };

  return (
    <>
      <PageHead kicker={t("users.kicker")} title={t("users.title")} lead={t("users.lead")} />
      {error && <Notice tone="error">{error}</Notice>}
      {!users && !error && <Loading />}
      {users && (
        <ul className="user-list">
          {users.map(u => {
            const self = u.id === me.id, lastAdmin = u.role === "admin" && admins <= 1;
            const noDelete = self ? t("users.cannotDeleteSelf") : lastAdmin ? t("error.last_admin") : null;
            const reasonId = `user-${u.id}-nodelete`;
            return (
              <li key={u.id} className="user-row" data-user={u.username}>
                <span className="avatar" aria-hidden="true">{u.username.slice(0, 1).toUpperCase()}</span>
                <div className="user-main">
                  <p className="user-name">{u.username}{self && <span className="you"> ({t("users.you")})</span>}</p>
                  <p className="user-meta">
                    <span className={`badge ${u.role === "admin" ? "badge-accent" : ""}`}>{t(`users.role.${u.role}`)}</span>
                    {u.password && <span className="badge" data-login="password">{t("users.methodPassword")}</span>}
                    {u.sso && <span className="badge" data-login="sso">{t("users.oidc")}</span>}
                    {lastAdmin && <span className="hint">{t("users.lastAdmin")}</span>}
                  </p>
                  {u.displayName && <p className="hint">{u.displayName}</p>}
                  {u.sso ? (u.email && <p className="hint">{u.email}</p>) :
                    <LinkEmail key={u.email ?? ""} email={u.email} busy={pending === u.id}
                      onSave={email => void updateUser(u, {email})} />}
                </div>
                <div className="user-actions">
                  <Button variant="quiet" busy={pending === u.id} disabled={lastAdmin}
                    title={lastAdmin ? t("error.last_admin") : undefined}
                    onClick={() => void updateUser(u, {role: u.role === "admin" ? "user" : "admin"})}>
                    {u.role === "admin" ? t("users.makeUser") : t("users.makeAdmin")}
                  </Button>
                  <div className="user-danger" title={noDelete ?? undefined}>
                    <Button variant="quiet" className="btn btn-quiet danger-outline" disabled={!!noDelete}
                      aria-describedby={noDelete ? reasonId : undefined}
                      onClick={() => { setDelError(null); setDeleting(u); }} aria-label={`${t("users.delete")} ${u.username}`}>
                      {t("users.deleteAccount")}
                    </Button>
                    {noDelete && <span className="user-danger-why" id={reasonId}>{noDelete}</span>}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <Invite instance={instance} onCreated={load} />
      <Confirm open={!!deleting} title={t("users.deleteTitle", { name: deleting?.username ?? "" })} body={t("users.deleteBody")}
        confirmLabel={t("users.delete")} tone="danger" onConfirm={() => void remove()} onClose={() => setDeleting(null)} busy={delBusy} error={delError} />
    </>
  );
}

function LinkEmail({email, busy, onSave}: {email?: string; busy: boolean; onSave: (email: string | null) => void}) {
  const [value, setValue] = useState(email ?? "");
  const next = value.trim().toLowerCase() || null;
  return <form onSubmit={e => { e.preventDefault(); if (next !== (email ?? null)) onSave(next); }}>
    <TextInput type="email" label={t("users.linkEmail")} value={value} maxLength={254} onChange={e => setValue(e.target.value)} />
    <Button type="submit" variant="quiet" busy={busy} disabled={next === (email ?? null)}>{t("users.saveLinkEmail")}</Button>
  </form>;
}

function Invite({ instance, onCreated }: { instance: InstanceInfo | null; onCreated: () => Promise<void> }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState(() => generatePassword());
  const [admin, setAdmin] = useState(false);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ name: string; password: string } | null>(null);
  const oidcOnly = instance?.passwordLogin.value === "admins";
  const disabled = !!instance && !instance.localLoginEnabled;
  const uErr = usernameProblem(username), pErr = passwordProblem(password);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (uErr || pErr) return;
    setBusy(true); setError(null); setCreated(null);
    try {
      await api<AdminUser>("/users", { method: "POST", body: { username: username.trim(), password, role: oidcOnly ? "admin" : admin ? "admin" : "user" } });
      setCreated({ name: username.trim(), password });
      setUsername(""); setPassword(generatePassword()); setAdmin(false); setTouched(false);
      await onCreated();
    } catch (err) { setError(errorText(codeOf(err))); }
    finally { setBusy(false); }
  };

  return (
    <section className="panel invite">
      <h2>{t("users.invite")}</h2>
      <p className="lead">{t("users.inviteLead")}</p>
      {disabled ? <Notice tone="info">{t("users.localDisabled")}</Notice> : (
        <form className="invite-form" onSubmit={submit} noValidate>
          {oidcOnly && <Notice tone="info">{t("users.breakGlassOnly")}</Notice>}
          <TextInput label={t("field.username")} value={username} onChange={e => setUsername(e.target.value)} autoComplete="off" error={touched && uErr ? t(uErr) : null} />
          <div className="password-gen">
            <TextInput label={t("users.tempPassword")} value={password} onChange={e => setPassword(e.target.value)} className="mono" autoComplete="off"
              spellCheck={false} error={touched && pErr ? t(pErr) : null} />
            <Button variant="quiet" onClick={() => setPassword(generatePassword())}>{t("users.generate")}</Button>
            <p className="hint password-hint">{t("users.tempPasswordHint")}</p>
          </div>
          {!oidcOnly && <Switch label={t("users.isAdmin")} checked={admin} onChange={setAdmin} />}
          {error && <Notice tone="error">{error}</Notice>}
          <div className="actions start"><Button type="submit" variant="primary" busy={busy}>{t("users.create")}</Button></div>
        </form>
      )}
      {created && (
        <Notice tone="success" title={t("users.created", { name: created.name })}>
          <div className="handoff">
            <p className="handoff-once"><strong>{t("users.onceTitle")}</strong> {t("users.onceBody")}</p>
            <dl className="handoff-creds">
              <div><dt>{t("field.username")}</dt><dd><code>{created.name}</code></dd></div>
              <div><dt>{t("users.tempPassword")}</dt><dd><code>{created.password}</code></dd></div>
            </dl>
            <div className="actions start">
              <CopyButton text={`${created.name}\n${created.password}`} label={t("users.copyBoth")} />
              <Button variant="quiet" onClick={() => setCreated(null)}>{t("users.handedOver")}</Button>
            </div>
          </div>
        </Notice>
      )}
    </section>
  );
}
