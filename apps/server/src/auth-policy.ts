import type { PasswordLogin, PasswordLoginPolicy } from '@frame/shared';
import type { Config } from './config.js';
import type { Store, User } from './db.js';

const KEY = 'password_login';
const valid = (v: unknown): v is PasswordLogin => v === 'all' || v === 'admins' || v === 'off';

/**
 * Password sign-in policy. Without SSO it is always `all`. With SSO the environment pins it when
 * AUTH_PASSWORD_LOGIN is set (recovery: set it to `all` and restart); otherwise the admin setting
 * applies, defaulting to what AUTH_MODE implies (`both` → all, `oidc` → admins with break-glass, else off).
 */
export function passwordPolicy(config: Config, db: Store): PasswordLoginPolicy {
  if (!config.oidc) return {value:'all', source:'env', locked:true};
  if (config.passwordLoginEnv) return {value:config.passwordLoginEnv, source:'env', locked:true};
  const stored = db.get<{value:string}>('SELECT value FROM instance_settings WHERE key=?', KEY)?.value;
  if (valid(stored)) return {value:stored, source:'setting', locked:false};
  return {value:defaultPolicy(config), source:'default', locked:false};
}
export function defaultPolicy(config: Config): PasswordLogin {
  return config.authMode === 'oidc' ? (config.breakGlass ? 'admins' : 'off') : 'all';
}
export function storePolicy(db: Store, value: PasswordLogin | null) {
  if (value === null) db.run('DELETE FROM instance_settings WHERE key=?', KEY);
  else db.run('INSERT INTO instance_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', KEY, value);
}
export const passwordAllowed = (u: Pick<User,'password'|'role'>, p: PasswordLogin) =>
  u.password !== '' && (p === 'all' || (p === 'admins' && u.role === 'admin'));
/** Whether the account still has a usable sign-in method (an SSO identity, or a password the policy allows). */
export const canSignIn = (u: User, p: PasswordLogin, sso: boolean) => (sso && u.oidc_subject !== null) || passwordAllowed(u, p);
