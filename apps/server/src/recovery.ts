import type { PasswordLogin } from '@frame/shared';
import { passwordPolicy, storePolicy } from './auth-policy.js';
import type { Config } from './config.js';
import { Store } from './db.js';

const USAGE = `Usage: node apps/server/dist/server.mjs auth password-login <all|admins|off|default>
  Sets the password sign-in policy stored by the admin «Instansen» screen (default: what AUTH_MODE implies).
  Use it when nobody can sign in, e.g. SSO is down and password sign-in was turned off.
  The running server picks it up on the next request. AUTH_PASSWORD_LOGIN, when set, still wins.`;

/** `auth password-login …` from inside the container. Returns the exit code. */
export function recovery(args: string[], config: Config, log = console.log): number {
  const [area, command, value] = args;
  const values = ['all','admins','off','default'];
  if (area !== 'auth' || command !== 'password-login' || !value || !values.includes(value)) { log(USAGE); return 2; }
  const db = new Store(config.dataDir);
  try {
    storePolicy(db, value === 'default' ? null : value as PasswordLogin);
    const p = passwordPolicy(config, db);
    log(`Password sign-in is now «${p.value}» (${p.source === 'env' ? 'pinned by AUTH_PASSWORD_LOGIN or AUTH_MODE=local' : p.source}).`);
    if (value !== 'off' && value !== 'default') {
      log('Sign in with a password, then review «Instansen → Innlogging» in the admin.');
    }
    return 0;
  } finally { db.db.close(); }
}
