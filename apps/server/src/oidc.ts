import { randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import * as oidc from 'openid-client';
import type { PasswordLogin } from '@frame/shared';
import { passwordAllowed } from './auth-policy.js';
import type { Config } from './config.js';
import { digest, token } from './crypto.js';
import type { Store, User } from './db.js';
import { type AppEnv, secureCookie } from './http.js';
import { ApiError } from './service.js';
import { profileEmail } from './schema.js';

export const OIDC_START = '/api/auth/oidc/start';
const CALLBACK = '/api/auth/oidc/callback', PENDING = 'frame_oidc', TTL = 600;
const LINK = '/api/auth/oidc/link', TAKEOVER = '/api/auth/oidc/link/takeover', TAKEOVER_COOKIE = 'frame_takeover';
/** `link`: the signed-in account that asked to connect this SSO identity (from «Konto»). */
type Pending = { verifier: string; state: string; nonce: string; link?: string };
interface Takeover { userId: string; otherId: string; issuer: string; subject: string; email: string | null; displayName: string | null; role: 'admin' | 'user' | null }
const failures = {invalid_oidc_flow:400, oidc_access_denied:403, oidc_unavailable:503, rate_limited:429} as const;
function fail(c: Context, code: keyof typeof failures) {
  const accept = c.req.header('Accept') ?? '';
  if (c.req.header('Sec-Fetch-Mode') === 'navigate' || /(?:^|,)\s*text\/html\s*(?:[;,]|$)/i.test(accept)) {
    return c.redirect(`/login?error=${code}`);
  }
  throw new ApiError(failures[code],code);
}

/**
 * An SSO-created account is «unused» when nothing hangs off it: no frames, no saved Immich keys, not an admin.
 * Linking the same identity to an existing account may then take it over (the unused account is deleted).
 */
export function unusedAccount(db: Store, u: User) {
  return u.role === 'user' && !db.get('SELECT 1 FROM frames WHERE owner_id=?',u.id) && !db.get('SELECT 1 FROM immich_credentials WHERE owner_id=?',u.id);
}

export function mountOidc(app: Hono<AppEnv>, config: Config, db: Store, now: () => number,
  openSession: (c: Context, user: User) => void, limit: (c: Context, username: string) => void,
  sessionUser: (c: Context) => User | undefined, policy: () => PasswordLogin): (() => Promise<boolean>) | undefined {
  const settings = config.oidc;
  if (!settings) return undefined;
  let cached: Promise<oidc.Configuration> | undefined;
  const fresh = () => oidc.discovery(settings.issuer, settings.clientId, settings.clientSecret,
    settings.clientSecret ? oidc.ClientSecretBasic(settings.clientSecret) : oidc.None(), {
      timeout: 8, execute:[...(settings.allowInsecure ? [oidc.allowInsecureRequests] : []),oidc.enableNonRepudiationChecks],
    });
  const discover = () => cached ??= fresh().catch(e => { cached = undefined; throw e; });
  const callback = () => new URL(CALLBACK, config.appUrl);
  const cookie = (c: Context) => ({path:CALLBACK, sameSite:'Lax' as const, httpOnly:true, secure:secureCookie(c,config)});
  const authorize = async (c: Context, link?: string) => {
    const issuer = await discover();
    const verifier = oidc.randomPKCECodeVerifier(), state = oidc.randomState(), nonce = oidc.randomNonce();
    const url = oidc.buildAuthorizationUrl(issuer, {redirect_uri:callback().href, scope:settings.scopes, response_type:'code',
      code_challenge_method:'S256', code_challenge:await oidc.calculatePKCECodeChallenge(verifier), state, nonce});
    const key = token();
    db.run('DELETE FROM oidc_pending WHERE expires_at <= ?', now());
    db.run('INSERT INTO oidc_pending VALUES(?,?,?)', digest(key), JSON.stringify({verifier,state,nonce,...(link ? {link} : {})} satisfies Pending), now() + TTL * 1000);
    setCookie(c, PENDING, key, {...cookie(c), maxAge:TTL});
    return url;
  };
  app.get(OIDC_START, async c => {
    try { limit(c, '\0oidc'); }
    catch (e) {
      if (e instanceof ApiError && e.code === 'rate_limited') return fail(c,'rate_limited');
      throw e;
    }
    try { return c.redirect((await authorize(c)).href); }
    catch { return fail(c,'oidc_unavailable'); }
  });
  // «Kopla til»: the signed-in account starts an SSO round trip that ends by attaching the identity to it.
  app.post(LINK, async c => {
    const me = sessionUser(c);
    if (!me) throw new ApiError(401,'login_required');
    if (me.oidc_subject !== null) throw new ApiError(409,'already_linked');
    limit(c, '\0oidc');
    const url = await authorize(c, me.id).catch(() => { throw new ApiError(503,'oidc_unavailable'); });
    return c.json({url:url.href});
  });
  // «Kopla frå»: only while a password the policy allows remains.
  app.delete(LINK, c => {
    const me = sessionUser(c);
    if (!me) throw new ApiError(401,'login_required');
    if (me.oidc_subject === null) throw new ApiError(409,'not_linked');
    if (!passwordAllowed(me, policy())) throw new ApiError(409,'last_login_method');
    db.run('UPDATE users SET oidc_issuer=NULL,oidc_subject=NULL WHERE id=?',me.id);
    return c.body(null,204);
  });
  const takeoverCookie = (c: Context) => ({path:TAKEOVER, sameSite:'Lax' as const, httpOnly:true, secure:secureCookie(c,config)});
  const pendingTakeover = (c: Context, consume: boolean) => {
    const me = sessionUser(c), key = getCookie(c, TAKEOVER_COOKIE);
    if (!me) throw new ApiError(401,'login_required');
    if (!key) throw new ApiError(404,'no_pending_link');
    const q = consume ? 'DELETE FROM oidc_pending WHERE id=? RETURNING data,expires_at' : 'SELECT data,expires_at FROM oidc_pending WHERE id=?';
    const row = db.get<{data:string; expires_at:number}>(q, digest(`takeover\0${key}`));
    if (consume) deleteCookie(c, TAKEOVER_COOKIE, takeoverCookie(c));
    const t = row && row.expires_at > now() ? JSON.parse(row.data) as Takeover : undefined;
    if (!t || t.userId !== me.id) throw new ApiError(404,'no_pending_link');
    return {me, t};
  };
  app.get(TAKEOVER, c => {
    const {t} = pendingTakeover(c,false);
    const other = db.get<User>('SELECT * FROM users WHERE id=?',t.otherId);
    if (!other) throw new ApiError(404,'no_pending_link');
    return c.json({username:other.username, ...(other.display_name ? {displayName:other.display_name} : {})});
  });
  app.delete(TAKEOVER, c => { try { pendingTakeover(c,true); } catch { /* nothing pending */ } return c.body(null,204); });
  app.post(TAKEOVER, c => {
    const {me, t} = pendingTakeover(c,true);
    db.transaction(() => {
      const other = db.get<User>('SELECT * FROM users WHERE id=? AND oidc_issuer=? AND oidc_subject=?',t.otherId,t.issuer,t.subject);
      const current = db.get<User>('SELECT * FROM users WHERE id=?',me.id);
      if (!other || !current || current.oidc_subject !== null || !unusedAccount(db,other)) throw new ApiError(409,'identity_in_use');
      db.run('DELETE FROM users WHERE id=?',other.id);
      attach(current, t);
    });
    console.info('Frame server: SSO identity linked', {userId:me.id, method:'takeover'});
    return c.body(null,204);
  });
  /** Attach an SSO identity to an existing account; its username and password stay as they are. */
  const attach = (u: User, t: Omit<Takeover,'userId'|'otherId'>) => {
    db.run('UPDATE users SET oidc_issuer=?,oidc_subject=?,email=coalesce(?,email),display_name=coalesce(?,display_name),role=coalesce(?,role) WHERE id=?',
      t.issuer,t.subject,t.email,t.displayName,t.role,u.id);
    if (t.role && t.role !== u.role) db.run('DELETE FROM sessions WHERE user_id=?',u.id);
  };
  app.get(CALLBACK, async c => {
    const key = getCookie(c, PENDING);
    if (!key) return fail(c,'invalid_oidc_flow');
    deleteCookie(c,PENDING,cookie(c));
    const entry = db.get<{data:string; expires_at:number}>('DELETE FROM oidc_pending WHERE id=? RETURNING data,expires_at',digest(key));
    if (!entry || entry.expires_at <= now() || c.req.query('error') !== undefined) return fail(c,'invalid_oidc_flow');
    const {verifier,state,nonce,link} = JSON.parse(entry.data) as Pending;
    const issuer = await discover().catch(() => null);
    if (!issuer) return fail(c,'oidc_unavailable');
    let claims: Record<string, unknown>, subject: string, identityIssuer: string;
    try {
      const url = callback();
      url.search = new URL(c.req.url).search;
      const tokens = await oidc.authorizationCodeGrant(issuer,url,{pkceCodeVerifier:verifier,expectedState:state,expectedNonce:nonce});
      const idToken = tokens.claims()!;
      subject = idToken.sub; identityIssuer = idToken.iss;
      claims = idToken;
      const wantsProfile = settings.scopes.split(/\s+/).includes('profile');
      if (issuer.serverMetadata().userinfo_endpoint && (typeof claims.email !== 'string' ||
          ((settings.allowedEmails.length || settings.linkExisting === 'email') && claims.email_verified === undefined) ||
          (wantsProfile && (typeof claims.name !== 'string' || typeof claims.preferred_username !== 'string')) ||
          ((settings.allowedGroups.length || settings.adminGroups.length) && !Array.isArray(claims.groups)))) {
        const profile = await oidc.fetchUserInfo(issuer,tokens.access_token,subject);
        // Do not merge verification for one email with the address of another claim set.
        claims = {...profile, ...idToken, email_verified:idToken.email === undefined ? profile.email_verified :
          idToken.email_verified ?? (idToken.email === profile.email ? profile.email_verified : undefined)};
      }
    } catch { return fail(c,'invalid_oidc_flow'); }
    const groups = Array.isArray(claims.groups) ? claims.groups : [];
    const claimText = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0,max) || null : null;
    const rawEmail = profileEmail.safeParse(typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : null);
    const profileAddress = rawEmail.success ? rawEmail.data : null;
    const email = claims.email_verified === true ? profileAddress : null;
    if ((settings.allowedEmails.length && (!email || !settings.allowedEmails.includes(email))) ||
        (settings.allowedGroups.length && !settings.allowedGroups.some(group => groups.includes(group)))) {
      // Only revoke with a validated issuer/subject. Provider errors without identity expire naturally.
      db.run('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE oidc_issuer=? AND oidc_subject=?)',identityIssuer,subject);
      return fail(c,'oidc_access_denied');
    }
    const inAdminGroup = settings.adminGroups.some(group => groups.includes(group));
    const preferred = claimText(claims.preferred_username,64);
    const displayName = claimText(claims.name,120);
    if (link) {
      const done = (result: string) => c.redirect(`/account?link=${result}`);
      const me = sessionUser(c);
      if (!me || me.id !== link) return done('session');
      const groupRole = settings.adminGroups.length ? (inAdminGroup ? 'admin' as const : 'user' as const) : null;
      const identity = {issuer:identityIssuer, subject, email:profileAddress, displayName, role:groupRole};
      const result = db.transaction(() => {
        const existing = db.get<User>('SELECT * FROM users WHERE oidc_issuer=? AND oidc_subject=?',identityIssuer,subject);
        const current = db.get<User>('SELECT * FROM users WHERE id=?',me.id)!;
        if (existing?.id === me.id) return 'done';
        if (current.oidc_subject !== null) return 'already_linked';
        if (existing) {
          if (!unusedAccount(db,existing)) return 'identity_in_use';
          const key = token();
          db.run('INSERT INTO oidc_pending VALUES(?,?,?)', digest(`takeover\0${key}`),
            JSON.stringify({userId:me.id, otherId:existing.id, ...identity} satisfies Takeover), now() + TTL * 1000);
          setCookie(c, TAKEOVER_COOKIE, key, {...takeoverCookie(c), maxAge:TTL});
          return 'takeover';
        }
        attach(current, identity);
        return 'done';
      });
      if (result === 'done') console.info('Frame server: SSO identity linked', {userId:me.id, method:'session'});
      return done(result);
    }
    const {user, linked} = db.transaction(() => {
      const existing = db.get<User>('SELECT * FROM users WHERE oidc_issuer=? AND oidc_subject=?',identityIssuer,subject);
      const matches = !existing && email && settings.linkExisting === 'email'
        ? db.all<User>("SELECT * FROM users WHERE email=? AND oidc_issuer IS NULL AND oidc_subject IS NULL AND password<>'' LIMIT 2",email) : [];
      const local = matches.length === 1 ? matches[0] : undefined;
      const current = existing ?? local;
      const id = current?.id ?? randomUUID();
      const label = preferred ?? current?.username ?? email?.slice(0,64) ?? 'oidc';
      // Accounts that keep a password keep their username too (it is their password login name).
      const keepName = !!existing && existing.password !== '';
      const username = keepName ? existing.username : db.get('SELECT 1 FROM users WHERE username=? AND id<>?',label,id)
        ? current?.username ?? `${label.slice(0,27)}-${id}` : label;
      const role = settings.adminGroups.length ? (inAdminGroup ? 'admin' : 'user')
        : current?.role ?? (db.get('SELECT 1 FROM users LIMIT 1') ? 'user' : 'admin');
      // The stable user id keeps ownership intact. An email-linked local account (deprecated
      // OIDC_LINK_EXISTING) becomes SSO only; an account linked from «Konto» keeps its password.
      if (current) {
        db.run("UPDATE users SET username=?,email=?,display_name=?,role=?,password=CASE WHEN ? THEN '' ELSE password END,oidc_issuer=?,oidc_subject=? WHERE id=?",
          username,profileAddress,displayName,role,local ? 1 : 0,identityIssuer,subject,id);
        if (local || role !== current.role) db.run('DELETE FROM sessions WHERE user_id=?',id);
      } else {
        db.run('INSERT INTO users(id,username,password,role,oidc_issuer,oidc_subject,email,display_name) VALUES(?,?,?,?,?,?,?,?)',
          id,username,'',role,identityIssuer,subject,profileAddress,displayName);
      }
      const password = local ? '' : current?.password ?? '';
      return {user:{id,username,password,role,oidc_issuer:identityIssuer,oidc_subject:subject,email:profileAddress,display_name:displayName} satisfies User,
        linked:!!local};
    });
    if (linked) console.info('Frame server: OIDC account linked', {userId:user.id, method:'email'});
    openSession(c,user);
    return c.redirect('/');
  });
  // Live check (not the cached configuration): is the provider reachable right now?
  return () => fresh().then(() => true, () => false);
}
