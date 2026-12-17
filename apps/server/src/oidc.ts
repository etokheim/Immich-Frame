import { randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import * as oidc from 'openid-client';
import type { Config } from './config.js';
import { digest, token } from './crypto.js';
import type { Store, User } from './db.js';
import { type AppEnv, secureCookie } from './http.js';
import { ApiError } from './service.js';
import { profileEmail } from './schema.js';

export const OIDC_START = '/api/auth/oidc/start';
const CALLBACK = '/api/auth/oidc/callback', PENDING = 'frame_oidc', TTL = 600;
type Pending = { verifier: string; state: string; nonce: string };
const failures = {invalid_oidc_flow:400, oidc_access_denied:403, oidc_unavailable:503, rate_limited:429} as const;
function fail(c: Context, code: keyof typeof failures) {
  const accept = c.req.header('Accept') ?? '';
  if (c.req.header('Sec-Fetch-Mode') === 'navigate' || /(?:^|,)\s*text\/html\s*(?:[;,]|$)/i.test(accept)) {
    return c.redirect(`/login?error=${code}`);
  }
  throw new ApiError(failures[code],code);
}

export function mountOidc(app: Hono<AppEnv>, config: Config, db: Store, now: () => number,
  openSession: (c: Context, user: User) => void, limit: (c: Context, username: string) => void) {
  const settings = config.oidc;
  if (!settings) return;
  let cached: Promise<oidc.Configuration> | undefined;
  const discover = () => cached ??= oidc.discovery(settings.issuer, settings.clientId, settings.clientSecret,
    settings.clientSecret ? oidc.ClientSecretBasic(settings.clientSecret) : oidc.None(), {
      timeout: 8, execute:[...(settings.allowInsecure ? [oidc.allowInsecureRequests] : []),oidc.enableNonRepudiationChecks],
    }).catch(e => { cached = undefined; throw e; });
  const callback = () => new URL(CALLBACK, config.appUrl);
  const cookie = (c: Context) => ({path:CALLBACK, sameSite:'Lax' as const, httpOnly:true, secure:secureCookie(c,config)});
  app.get(OIDC_START, async c => {
    try { limit(c, '\0oidc'); }
    catch (e) {
      if (e instanceof ApiError && e.code === 'rate_limited') return fail(c,'rate_limited');
      throw e;
    }
    try {
      const issuer = await discover();
      const verifier = oidc.randomPKCECodeVerifier(), state = oidc.randomState(), nonce = oidc.randomNonce();
      const url = oidc.buildAuthorizationUrl(issuer, {redirect_uri:callback().href, scope:settings.scopes, response_type:'code',
        code_challenge_method:'S256', code_challenge:await oidc.calculatePKCECodeChallenge(verifier), state, nonce});
      const key = token();
      db.run('DELETE FROM oidc_pending WHERE expires_at <= ?', now());
      db.run('INSERT INTO oidc_pending VALUES(?,?,?)', digest(key), JSON.stringify({verifier,state,nonce}), now() + TTL * 1000);
      setCookie(c, PENDING, key, {...cookie(c), maxAge:TTL});
      return c.redirect(url.href);
    } catch { return fail(c,'oidc_unavailable'); }
  });
  app.get(CALLBACK, async c => {
    const key = getCookie(c, PENDING);
    if (!key) return fail(c,'invalid_oidc_flow');
    deleteCookie(c,PENDING,cookie(c));
    const entry = db.get<{data:string; expires_at:number}>('DELETE FROM oidc_pending WHERE id=? RETURNING data,expires_at',digest(key));
    if (!entry || entry.expires_at <= now() || c.req.query('error') !== undefined) return fail(c,'invalid_oidc_flow');
    const {verifier,state,nonce} = JSON.parse(entry.data) as Pending;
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
    const {user, linked} = db.transaction(() => {
      const existing = db.get<User>('SELECT * FROM users WHERE oidc_issuer=? AND oidc_subject=?',identityIssuer,subject);
      const matches = !existing && email && settings.linkExisting === 'email'
        ? db.all<User>("SELECT * FROM users WHERE email=? AND oidc_issuer IS NULL AND oidc_subject IS NULL AND password<>'' LIMIT 2",email) : [];
      const local = matches.length === 1 ? matches[0] : undefined;
      const current = existing ?? local;
      const id = current?.id ?? randomUUID();
      const label = preferred ?? current?.username ?? email?.slice(0,64) ?? 'oidc';
      const username = db.get('SELECT 1 FROM users WHERE username=? AND id<>?',label,id)
        ? current?.username ?? `${label.slice(0,27)}-${id}` : label;
      const role = settings.adminGroups.length ? (inAdminGroup ? 'admin' : 'user')
        : current?.role ?? (db.get('SELECT 1 FROM users LIMIT 1') ? 'user' : 'admin');
      // The stable user id keeps ownership intact. A linked local account now uses SSO only.
      if (current) {
        db.run("UPDATE users SET username=?,email=?,display_name=?,role=?,password='',oidc_issuer=?,oidc_subject=? WHERE id=?",
          username,profileAddress,displayName,role,identityIssuer,subject,id);
        if (local || role !== current.role) db.run('DELETE FROM sessions WHERE user_id=?',id);
      } else {
        db.run('INSERT INTO users(id,username,password,role,oidc_issuer,oidc_subject,email,display_name) VALUES(?,?,?,?,?,?,?,?)',
          id,username,'',role,identityIssuer,subject,profileAddress,displayName);
      }
      return {user:{id,username,password:'',role,oidc_issuer:identityIssuer,oidc_subject:subject,email:profileAddress,display_name:displayName} satisfies User,
        linked:!!local};
    });
    if (linked) console.info('Frame server: OIDC account linked', {userId:user.id, method:'email'});
    openSession(c,user);
    return c.redirect('/');
  });
}
