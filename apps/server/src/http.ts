import { isIP } from 'node:net';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context } from 'hono';
import type { ZodType } from 'zod';
import type { Config } from './config.js';
import type { User, Frame } from './db.js';
import { ApiError } from './service.js';

export type AppEnv = { Variables: { user: User; frame: Frame } };
export async function body<T>(c: Context, s: ZodType<T>): Promise<T> {
  if (c.req.header('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') throw new ApiError(400, 'invalid_request');
  const result = s.safeParse(await c.req.json().catch(() => undefined));
  if (!result.success) throw new ApiError(400, 'invalid_request');
  return result.data;
}
export function secureCookie(c: Context, config: Config) {
  return config.appUrl.startsWith('https:') || c.req.url.startsWith('https:') ||
    (config.trustProxy && c.req.header('X-Forwarded-Proto')?.trim().toLowerCase() === 'https');
}
export function clientIp(c: Context, config: Config) {
  // The trusted edge must overwrite these headers (single canonical value, never an appended chain).
  const forwarded = config.trustProxy ? c.req.header('X-Forwarded-For')?.trim() : undefined;
  if (forwarded && isIP(forwarded)) return forwarded;
  try { return getConnInfo(c).remote.address ?? 'unknown'; } catch { return 'unknown'; }
}
