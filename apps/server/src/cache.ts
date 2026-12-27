import { mkdir, open, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { join } from 'node:path';
import { digest, token } from './crypto.js';

/** Delete the least recently used entries (mtime is touched on every read) until the directory fits in `maxBytes`. */
export async function evict(dir: string, maxBytes: number) {
  const entries = (await Promise.all((await readdir(dir)).filter(name => /^[a-f0-9]{64}$/.test(name)).map(async name => {
    const path = join(dir, name);
    const s = await stat(path).catch(() => null);
    return s?.isFile() ? {path, size: s.size, at: s.mtimeMs} : null;
  }))).filter(e => e !== null).sort((a,b) => a.at-b.at);
  let total = entries.reduce((n,x) => n + x.size, 0);
  for (const e of entries) { if (total <= maxBytes) break; await rm(e.path, {force: true}); total -= e.size; }
}
export type Preview = {bytes: Buffer; mime: string};
export class PreviewCache {
  private readonly active = new Map<string, Promise<Preview>>();
  private tail = Promise.resolve();
  constructor(private readonly dir: string, private readonly maxBytes: number) {}
  async open(cacheKey: string, load: () => Promise<Preview>) {
    const file = join(this.dir, digest(cacheKey));
    const cached = this.maxBytes ? await open(file, 'r').catch(() => null) : null;
    if (cached) {
      const kind = Buffer.alloc(1);
      try {
        const {bytesRead} = await cached.read(kind, 0, 1, 0);
        if (bytesRead === 1) {
          const now = new Date(); await cached.utimes(now, now).catch(() => undefined);
          const body = Readable.toWeb(cached.createReadStream({start:1})) as unknown as ReadableStream<Uint8Array>;
          return {body, mime:kind[0] === 0 ? 'image/jpeg' : 'image/webp'};
        }
      } catch { /* Unreadable cache entries should not block the upstream request. */ }
      await cached.close();
    }
    const {bytes,mime} = await this.get(cacheKey, load);
    return {body:new Uint8Array(bytes),mime};
  }
  get(cacheKey: string, load: () => Promise<Preview>) {
    const key = digest(cacheKey);
    let op = this.active.get(key);
    if (!op) {
      op = this.fetch(key, load).finally(() => this.active.delete(key));
      this.active.set(key, op);
    }
    return op;
  }
  private async fetch(key: string, load: () => Promise<Preview>) {
    if (!this.maxBytes) return load();
    const file = join(this.dir, key);
    const saved = await readFile(file).catch(() => null);
    if (saved?.length) {
      const now = new Date(); await utimes(file, now, now).catch(() => undefined);
      return {bytes: saved.subarray(1), mime: saved[0] === 0 ? 'image/jpeg' : 'image/webp'};
    }
    const response = await load();
    if (response.bytes.length + 1 > this.maxBytes) return response;
    // Serialize writes/eviction but not upstream image downloads.
    const store = this.tail.then(async () => {
      await mkdir(this.dir, {recursive: true, mode: 0o700});
      const temp = join(this.dir, `.${token()}`);
      try {
        await writeFile(temp, Buffer.concat([Buffer.from([response.mime === 'image/jpeg' ? 0 : 1]), response.bytes]), {mode: 0o600});
        await rename(temp, file);
      } finally { await rm(temp, {force: true}); }
      await evict(this.dir, this.maxBytes);
    });
    this.tail = store.catch(() => undefined);
    await this.tail;
    return response;
  }
}
