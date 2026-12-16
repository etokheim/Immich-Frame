import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import type { ImmichKey } from '@frame/shared';
import { decrypt, encrypt, fingerprint } from './crypto.js';
import type { Credential, Frame, Store, User } from './db.js';
import type { AppEnv } from './http.js';
import { ApiError } from './service.js';

/**
 * Saved Immich API keys (decision 0015). Frames reference a key by id; identical keys (same Immich URL
 * and secret) are stored once. Secrets are AES-GCM encrypted with the credential id as associated data
 * and never leave the server.
 */
const context = (id: string) => `credential:${id}`;

export function credentialSecret(store: Store, secret: string, id: string) {
  const c = store.get<Credential>('SELECT * FROM immich_credentials WHERE id=?', id);
  if (!c) throw new ApiError(409, 'immich_not_configured');
  return {url: c.immich_url, key: decrypt(secret, c.key_enc, context(c.id)), credential: c};
}

/** Find-or-create the credential for this URL and key; refreshes the Immich identity. Run inside a transaction. */
export function saveCredential(store: Store, secret: string, input: {url: string; key: string; me: {id: string; name: string}; ownerId: string | null; now: number}) {
  const print = fingerprint(secret, `${input.url}\0${input.key}`);
  const existing = store.get<Credential>('SELECT * FROM immich_credentials WHERE immich_url=? AND fingerprint=?', input.url, print);
  if (existing) {
    store.run('UPDATE immich_credentials SET immich_user_id=?,immich_user_name=?,owner_id=COALESCE(owner_id,?) WHERE id=?', input.me.id, input.me.name, input.ownerId, existing.id);
    return existing.id;
  }
  const id = randomUUID();
  store.run('INSERT INTO immich_credentials(id,owner_id,immich_url,fingerprint,key_enc,immich_user_id,immich_user_name,created_at) VALUES(?,?,?,?,?,?,?,?)',
    id, input.ownerId, input.url, print, encrypt(secret, input.key, context(id)), input.me.id, input.me.name, input.now);
  return id;
}

/**
 * Move per-frame keys (`frames.api_key_enc`, encrypted with the frame id) into immich_credentials,
 * de-duplicating identical keys. Idempotent; frames whose key cannot be decrypted are left alone.
 */
export function migrateLegacyKeys(store: Store, secret: string, now: number) {
  const frames = store.all<Frame>('SELECT * FROM frames WHERE api_key_enc IS NOT NULL AND credential_id IS NULL AND immich_url IS NOT NULL ORDER BY rowid');
  let moved = 0;
  for (const f of frames) {
    let key: string;
    try { key = decrypt(secret, f.api_key_enc!, f.id); } catch { continue; }
    store.transaction(() => {
      const id = saveCredential(store, secret, {url: f.immich_url!, key, me: {id: f.immich_user_id ?? '', name: f.immich_user_name ?? ''}, ownerId: f.owner_id, now});
      store.run('UPDATE frames SET credential_id=?, api_key_enc=NULL WHERE id=?', id, f.id);
    });
    moved++;
  }
  return moved;
}

/** Credentials the user may see and reuse: admins see all; others their own and those on their frames. */
function visible(store: Store, user: User) {
  return user.role === 'admin'
    ? store.all<Credential>('SELECT * FROM immich_credentials ORDER BY immich_user_name,created_at,id')
    : store.all<Credential>(`SELECT * FROM immich_credentials c WHERE c.owner_id=? OR EXISTS (SELECT 1 FROM frames f WHERE f.credential_id=c.id AND f.owner_id=?)
        ORDER BY immich_user_name,created_at,id`, user.id, user.id);
}
export function canUseCredential(store: Store, user: User, id: string) {
  return visible(store, user).find(c => c.id === id);
}
export function credentialInfo(store: Store, user: User, c: Credential): ImmichKey {
  const frames = store.all<{id: string; name: string; owner_id: string}>('SELECT id,name,owner_id FROM frames WHERE credential_id=? ORDER BY name,id', c.id);
  return {id: c.id, immichUrl: c.immich_url, frameUser: {id: c.immich_user_id, name: c.immich_user_name}, createdAt: new Date(c.created_at).toISOString(),
    frameCount: frames.length, frames: frames.filter(f => user.role === 'admin' || f.owner_id === user.id).map(({id, name}) => ({id, name}))};
}
/** Delete a credential only when no frame uses it. Run inside a transaction. */
export function deleteCredential(store: Store, id: string) {
  if (store.get('SELECT 1 FROM frames WHERE credential_id=?', id)) throw new ApiError(409, 'key_in_use');
  store.run('DELETE FROM immich_credentials WHERE id=?', id);
}

/** GET/DELETE /api/immich-keys (session auth is applied by the caller). */
export function mountCredentialRoutes(app: Hono<AppEnv>, store: Store) {
  app.get('/api/immich-keys', c => {
    const user = c.get('user');
    return c.json(visible(store, user).map(x => credentialInfo(store, user, x)) satisfies ImmichKey[]);
  });
  app.delete('/api/immich-keys/:id', c => {
    const user = c.get('user'), id = c.req.param('id');
    store.transaction(() => {
      if (!canUseCredential(store, user, id)) throw new ApiError(404, 'unknown_key');
      deleteCredential(store, id);
    });
    return c.body(null, 204);
  });
}
