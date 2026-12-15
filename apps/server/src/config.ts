import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const origin = z.url({protocol: /^https?$/});
const immichUrl = origin.refine(raw => {
  const u = new URL(raw); return !u.username && !u.password && !u.search && !u.hash;
});
const envSchema = z.object({
  APP_URL: origin.default('http://localhost:3000'), APP_SECRET: z.string().min(32).optional(),
  DATA_DIR: z.string().default(resolve(root, 'data')), IMMICH_URL: immichUrl.optional(),
  IMMICH_ALBUM_IDS: z.string().transform(value => value.split(',')).pipe(z.array(z.uuid()).min(1)).optional(),
  AUTH_MODE: z.literal('local').default('local'), FRAME_ANCESTORS: z.string().optional(), HA_ORIGIN: origin.optional(),
  IMAGE_CACHE_MB: z.coerce.number().finite().min(0).default(512), SYNC_MINUTES: z.coerce.number().min(0.1).max(1440).default(5),
  ACTIVITY_POLL_MS: z.coerce.number().int().min(100).max(2_147_483_647).default(60_000),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000), HOST: z.string().default('127.0.0.1'),
  BUILD_ID: z.string().optional(), NODE_ENV: z.string().optional(), KIOSK_DIST: z.string().default(resolve(root, 'apps/kiosk/dist')),
});
export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const e = envSchema.safeParse(env);
  if (!e.success) throw new Error(`Invalid configuration: ${e.error.issues.map(i => i.path.join('.')).join(', ')}`);
  const x = e.data, dev = x.NODE_ENV === 'development';
  if (!x.APP_SECRET && !dev) throw new Error('APP_SECRET must be set (at least 32 characters)');
  const ancestors = (x.FRAME_ANCESTORS ?? ["'self'", x.HA_ORIGIN && new URL(x.HA_ORIGIN).origin].filter(Boolean).join(' ')).trim().split(/\s+/);
  if (ancestors.some(a => !/^'(self|none)'$/.test(a) && (!/^https?:\/\/[a-z0-9.:[\]-]+$/i.test(a) || !origin.safeParse(a).success)) || (ancestors.includes("'none'") && ancestors.length !== 1)) throw new Error('Invalid FRAME_ANCESTORS');
  return { appUrl: new URL(x.APP_URL).origin, secret: x.APP_SECRET ?? 'local-development-only-immich-frame-key', dataDir: resolve(x.DATA_DIR), immichUrl: x.IMMICH_URL,
    ...(x.IMMICH_ALBUM_IDS ? {allowedAlbums: x.IMMICH_ALBUM_IDS} : {}),
    ancestors: ancestors.join(' '), cacheBytes: Math.floor(x.IMAGE_CACHE_MB * 1024 ** 2), syncMs: x.SYNC_MINUTES * 60_000,
    pollMs: x.ACTIVITY_POLL_MS, heartbeatMs: 25_000, port: x.PORT, host: x.HOST, buildId: x.BUILD_ID, kioskDist: resolve(x.KIOSK_DIST) };
}
export type Config = ReturnType<typeof readConfig>;
