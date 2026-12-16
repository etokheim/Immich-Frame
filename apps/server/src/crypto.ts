import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const key = (secret: string) => createHash('sha256').update('immich-family-frame/api-keys/v1\0').update(secret).digest();
/** Keyed fingerprint for de-duplicating secrets without storing an unsalted hash of them. */
export const fingerprint = (secret: string, value: string) =>
  createHmac('sha256', createHash('sha256').update('immich-family-frame/key-fingerprint/v1\0').update(secret).digest()).update(value).digest('hex');
export const token = () => randomBytes(32).toString('base64url');
export const digest = (text: string) => createHash('sha256').update(text).digest('hex');
export const equal = (a: string, b: string) => timingSafeEqual(Buffer.from(digest(a), 'hex'), Buffer.from(digest(b), 'hex'));
export function encrypt(secret: string, value: string, context: string) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key(secret), iv);
  cipher.setAAD(Buffer.from(context));
  const bytes = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64url');
}
export function decrypt(secret: string, encoded: string, context: string) {
  const raw = Buffer.from(encoded, 'base64url');
  if (raw.length < 29) throw new Error('Invalid encrypted credentials');
  const cipher = createDecipheriv('aes-256-gcm', key(secret), raw.subarray(0, 12));
  cipher.setAAD(Buffer.from(context)); cipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([cipher.update(raw.subarray(28)), cipher.final()]).toString('utf8');
}
export async function passwordHash(password: string) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${((await scrypt(password, salt, 64)) as Buffer).toString('hex')}`;
}
export async function verifyPassword(password: string, saved?: string) {
  const [salt = '0'.repeat(32), hash = '0'.repeat(128)] = saved?.split(':') ?? [];
  return timingSafeEqual(await scrypt(password, Buffer.from(salt, 'hex'), 64) as Buffer, Buffer.from(hash, 'hex')) && !!saved;
}
