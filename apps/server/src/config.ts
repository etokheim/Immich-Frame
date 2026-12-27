import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { DEFAULT_VINTAGE_YEAR } from './collections.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const origin = z.url({protocol: /^https?$/});
const immichUrl = origin.refine(raw => {
  const u = new URL(raw); return !u.username && !u.password && !u.search && !u.hash;
});
const flag = z.enum(['true','false','1','0']).default('false').transform(x => x === 'true' || x === '1');
const csv = z.string().default('').transform(x => x.split(',').map(s => s.trim()).filter(Boolean));
const envSchema = z.object({
  APP_URL: origin.default('http://localhost:3000'), APP_SECRET: z.string().min(32).optional(),
  DATA_DIR: z.string().default(resolve(root, 'data')), IMMICH_URL: immichUrl.optional(),
  IMMICH_ALBUM_IDS: z.string().transform(value => value.split(',')).pipe(z.array(z.uuid()).min(1)).optional(),
  AUTH_MODE: z.enum(['local','oidc','both']).default('local'), AUTH_ALLOW_LOCAL_BREAK_GLASS: flag, TRUST_PROXY: flag,
  // Recovery/lock: when set, wins over the admin setting for password login (all | admins | off).
  AUTH_PASSWORD_LOGIN: z.enum(['all','admins','off']).optional(),
  OIDC_ISSUER: immichUrl.optional(), OIDC_CLIENT_ID: z.string().min(1).optional(), OIDC_CLIENT_SECRET: z.string().min(1).optional(),
  OIDC_SCOPES: z.string().trim().default('openid profile email groups'),
  OIDC_BUTTON_TEXT: z.string().trim().min(1).max(120).default('Logg inn med SSO'),
  OIDC_LINK_EXISTING: z.enum(['off','email']).default('off'),
  OIDC_ALLOWED_EMAILS: csv, OIDC_ALLOWED_GROUPS: csv, OIDC_ADMIN_GROUPS: csv,
  FRAME_ANCESTORS: z.string().optional(), HA_ORIGIN: origin.optional(),
  IMAGE_CACHE_MB: z.coerce.number().finite().min(0).default(512), SYNC_MINUTES: z.coerce.number().min(0.1).max(1440).default(5),
  // Live photo clips (decision 0022): converted clips on disk, and the ffmpeg that makes them.
  CLIP_CACHE_MB: z.coerce.number().finite().min(0).default(512), FFMPEG_PATH: z.string().min(1).default('ffmpeg'),
  VINTAGE_BEFORE_YEAR: z.coerce.number().int().min(1).max(9999).default(DEFAULT_VINTAGE_YEAR),
  ACTIVITY_POLL_MS: z.coerce.number().int().min(100).max(2_147_483_647).default(60_000),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000), HOST: z.string().default('127.0.0.1'),
  BUILD_ID: z.string().optional(), NODE_ENV: z.string().optional(), KIOSK_DIST: z.string().default(resolve(root, 'apps/kiosk/dist')),
  ADMIN_DIST: z.string().default(resolve(root, 'apps/admin/dist')),
});
export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const e = envSchema.safeParse(env);
  if (!e.success) throw new Error(`Invalid configuration: ${e.error.issues.map(i => i.path.join('.')).join(', ')}`);
  const x = e.data, dev = x.NODE_ENV === 'development';
  if (!x.APP_SECRET && !dev) throw new Error('APP_SECRET must be set (at least 32 characters)');
  const ancestors = (x.FRAME_ANCESTORS ?? ["'self'", x.HA_ORIGIN && new URL(x.HA_ORIGIN).origin].filter(Boolean).join(' ')).trim().split(/\s+/);
  if (ancestors.some(a => !/^'(self|none)'$/.test(a) && (!/^https?:\/\/[a-z0-9.:[\]-]+$/i.test(a) || !origin.safeParse(a).success)) || (ancestors.includes("'none'") && ancestors.length !== 1)) throw new Error('Invalid FRAME_ANCESTORS');
  const oidc = x.AUTH_MODE === 'local' ? undefined : (() => {
    if (!x.OIDC_ISSUER || !x.OIDC_CLIENT_ID) throw new Error('OIDC_ISSUER and OIDC_CLIENT_ID are required');
    const issuer = new URL(x.OIDC_ISSUER);
    const allowInsecure = (dev || x.NODE_ENV === 'test') && issuer.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(issuer.hostname);
    if (issuer.protocol !== 'https:' && !allowInsecure) throw new Error('OIDC_ISSUER must use HTTPS');
    if (!x.OIDC_SCOPES.split(/\s+/).includes('openid')) throw new Error('OIDC_SCOPES must include openid');
    return {issuer, allowInsecure, clientId:x.OIDC_CLIENT_ID, clientSecret:x.OIDC_CLIENT_SECRET, scopes:x.OIDC_SCOPES,
      buttonText:x.OIDC_BUTTON_TEXT, linkExisting:x.OIDC_LINK_EXISTING, allowedEmails:x.OIDC_ALLOWED_EMAILS.map(s => s.toLowerCase()), allowedGroups:x.OIDC_ALLOWED_GROUPS, adminGroups:x.OIDC_ADMIN_GROUPS};
  })();
  return { appUrl: new URL(x.APP_URL).origin, secret: x.APP_SECRET ?? 'local-development-only-immich-frame-key', dataDir: resolve(x.DATA_DIR), immichUrl: x.IMMICH_URL,
    authMode:x.AUTH_MODE, breakGlass:x.AUTH_ALLOW_LOCAL_BREAK_GLASS, passwordLoginEnv:x.AUTH_PASSWORD_LOGIN, trustProxy:x.TRUST_PROXY, oidc, adminDist:resolve(x.ADMIN_DIST),
    ...(x.IMMICH_ALBUM_IDS ? {allowedAlbums: x.IMMICH_ALBUM_IDS} : {}),
    ancestors: ancestors.join(' '), cacheBytes: Math.floor(x.IMAGE_CACHE_MB * 1024 ** 2),
    clipCacheBytes: Math.floor(x.CLIP_CACHE_MB * 1024 ** 2), ffmpegPath: x.FFMPEG_PATH, syncMs: x.SYNC_MINUTES * 60_000,
    pollMs: x.ACTIVITY_POLL_MS, vintageBeforeYear: x.VINTAGE_BEFORE_YEAR, heartbeatMs: 25_000, port: x.PORT, host: x.HOST, buildId: x.BUILD_ID, kioskDist: resolve(x.KIOSK_DIST) };
}
export type Config = ReturnType<typeof readConfig>;
