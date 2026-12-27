import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { setPriority } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { evict } from './cache.js';
import { digest } from './crypto.js';
import { ImmichError } from './immich.js';

/** Part of every cache key: raise it when the ffmpeg arguments change, so old clips are made again. */
export const CLIP_VERSION = 1;
const CONVERT_MS = 60_000, MAX_WAITING = 8, HELD = 4, HELD_MS = 120_000;
/** A broken clip stays broken; an unreachable Immich may be back at the next scene. */
const BROKEN_MS = 10 * 60_000, UPSTREAM_MS = 60_000;

/** The clip cannot be served now (no ffmpeg, broken clip, busy, Immich down). The still remains a complete picture. */
export class ClipUnavailable extends Error {}
class ConversionError extends Error {}
/** An opened clip. Take one `stream` (which closes the file when it ends or is cancelled), or call `close`. */
export type Clip = {size: number; stream: (start: number, end: number) => ReadableStream<Uint8Array>; close: () => Promise<void>};

/** `mapColours`: ffmpeg 8+ can bring HDR (HLG) and Display P3 clips to ordinary BT.709; without it HDR clips look dull. */
export function clipArgs(input: string, output: string, mapColours: boolean) {
  // Short side ≤ 720 and long side ≤ 1920, never enlarged, both even. The 0.01 absorbs rounding such as 959.9999.
  const side = (s: string) => `2*trunc(${s}*min(1,min(720/min(iw,ih),1920/max(iw,ih)))/2+0.01)`;
  const colours = mapColours ? ':out_color_matrix=bt709:out_primaries=bt709:out_transfer=bt709' : '';
  return ['-nostdin', '-hide_banner', '-loglevel', 'quiet', '-y',
    // Read this one file as QuickTime/MP4 and nothing else: a playlist posing as a clip must not open other files or URLs.
    '-protocol_whitelist', 'file', '-f', 'mov',
    // Memory: one decoder thread (each one more holds several frames), and refuse frames much larger than a live photo's.
    '-threads', '1', '-max_pixels', '3000000', '-t', '5', '-i', input,
    // The picture only: no audio, data or subtitle tracks, no metadata (place, time, camera). Rotation is applied by default.
    '-map', '0:V:0', '-an', '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1', '-filter_threads', '1',
    '-vf', `scale=w='${side('iw')}':h='${side('ih')}':out_range=tv${colours},fps='min(source_fps,30)',format=yuv420p,setsar=1`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'high', '-level', '4.0', '-crf', '23', '-maxrate', '4M', '-bufsize', '8M', '-threads', '2',
    '-abort_on', 'empty_output_stream', '-fflags', '+bitexact', '-movflags', '+faststart', '-f', 'mp4', output];
}

/**
 * Live photo clips (decision 0022): fetch the original from Immich, convert it to a small silent MP4, and keep it in a
 * disk cache of its own (LRU, `maxBytes`). One conversion runs at a time and few wait: the container is small and a
 * skipped clip costs nothing. Like the preview cache, entries of hidden photos and deleted frames are not removed at
 * once: they can no longer be requested, and age out.
 */
export class ClipService {
  private readonly active = new Map<string, Promise<void>>();
  private readonly failed = new Map<string, number>();
  /** Clips the disk cache does not take (disabled or too small), kept briefly: one playback makes several range requests. */
  private readonly held = new Map<string, {bytes: Buffer; until: number}>();
  private readonly waiting: (() => void)[] = [];
  private busy = false;
  private readonly stop = new AbortController();
  private tool: Promise<{mapColours: boolean} | null> | undefined;
  private readonly temp: string;
  constructor(private readonly o: {dir: string; maxBytes: number; ffmpeg: string; now: () => number; convertMs?: number}) {
    this.temp = join(o.dir, 'tmp');
    // Left behind by a crash or kill. With the cache disabled, clips from before that go as well.
    rmSync(o.maxBytes ? this.temp : o.dir, {recursive: true, force: true});
  }
  /** Is there an ffmpeg? Asked once; a missing one is remembered until restart. */
  async available() {
    const found = await (this.tool ??= this.detect());
    return found !== null;
  }
  private async detect() {
    try {
      const {code, out} = await this.run(['-hide_banner', '-h', 'filter=scale'], 20_000);
      if (code === 0) return {mapColours: out.includes('out_transfer')};
    } catch (e) {
      const reason = (e as NodeJS.ErrnoException).code;
      if (reason === 'ENOENT' || reason === 'EACCES') {
        console.warn('Frame server: ffmpeg was not found (FFMPEG_PATH); live photos are shown as stills');
        return null;
      }
    }
    // Something passing, such as no memory for a new process: ask again next time.
    this.tool = undefined;
    return null;
  }
  /** The converted clip for `cacheKey`, made with the file that `load` writes. Throws ClipUnavailable. */
  async open(cacheKey: string, load: (file: string, signal: AbortSignal) => Promise<void>): Promise<Clip> {
    const key = digest(`${cacheKey}:${CLIP_VERSION}`);
    let clip = await this.ready(key);
    if (!clip) {
      await this.make(key, load);
      clip = await this.ready(key);
    }
    if (!clip) throw new ClipUnavailable();
    return clip;
  }
  async close() {
    this.stop.abort();
    await Promise.allSettled(this.active.values());
  }
  private async ready(key: string): Promise<Clip | null> {
    const held = this.held.get(key);
    if (held && held.until > this.o.now()) {
      return {size: held.bytes.length, close: async () => undefined, stream: (start, end) => new Response(new Uint8Array(held.bytes.subarray(start, end + 1))).body!};
    }
    this.held.delete(key);
    const file = this.o.maxBytes ? await open(join(this.o.dir, key), 'r').catch(() => null) : null;
    if (!file) return null;
    try {
      const {size} = await file.stat(), now = new Date();
      await file.utimes(now, now).catch(() => undefined);
      return {size, close: () => file.close(), stream: (start, end) => Readable.toWeb(file.createReadStream({start, end})) as unknown as ReadableStream<Uint8Array>};
    } catch { await file.close().catch(() => undefined); return null; }
  }
  private make(key: string, load: (file: string, signal: AbortSignal) => Promise<void>) {
    let job = this.active.get(key);
    if (!job) {
      if ((this.failed.get(key) ?? 0) > this.o.now()) throw new ClipUnavailable();
      this.failed.delete(key);
      job = this.inTurn(() => this.convert(key, load)).finally(() => this.active.delete(key));
      this.active.set(key, job);
    }
    return job;
  }
  private async inTurn(work: () => Promise<void>) {
    if (this.busy) {
      if (this.waiting.length >= MAX_WAITING) throw new ClipUnavailable();
      await new Promise<void>(resolve => this.waiting.push(resolve));
    } else this.busy = true;
    try { await work(); }
    finally { const next = this.waiting.shift(); if (next) next(); else this.busy = false; }
  }
  private async convert(key: string, load: (file: string, signal: AbortSignal) => Promise<void>) {
    if (this.stop.signal.aborted || !await this.available()) throw new ClipUnavailable();
    const {mapColours} = (await this.tool)!;
    let dir: string | undefined;
    // An earlier job may have finished between the caller's look in the cache and this one's start.
    const made = await this.ready(key);
    if (made) return made.close();
    try {
      await mkdir(this.temp, {recursive: true, mode: 0o700});
      dir = await mkdtemp(join(this.temp, 'clip-'));
      const input = join(dir, 'in'), output = join(dir, 'out');
      await load(input, this.stop.signal);
      const {code} = await this.run(clipArgs(input, output, mapColours), this.o.convertMs ?? CONVERT_MS);
      if (code !== 0) throw new ConversionError();
      await chmod(output, 0o600);
      const {size} = await stat(output);
      if (size <= this.o.maxBytes) {
        await rename(output, join(this.o.dir, key));
        await evict(this.o.dir, this.o.maxBytes);
      } else {
        this.held.set(key, {bytes: await readFile(output), until: this.o.now() + HELD_MS});
        for (const old of this.held.keys()) if (this.held.size > HELD) this.held.delete(old);
      }
    } catch (e) {
      if (!this.stop.signal.aborted) {
        const broken = e instanceof ConversionError || (e instanceof ImmichError && (e.status === 404 || e.status === 413));
        this.failed.set(key, this.o.now() + (broken ? BROKEN_MS : UPSTREAM_MS));
        for (const old of this.failed.keys()) if (this.failed.size > 1000) this.failed.delete(old);
        // Says that it happened, never which photo or file.
        console.warn(`Frame server: a live photo clip could not be ${e instanceof ConversionError ? 'converted' : 'fetched'}`);
      }
      throw new ClipUnavailable();
    } finally { if (dir) await rm(dir, {recursive: true, force: true}).catch(() => undefined); }
  }
  /** Run ffmpeg to its end: no shell, none of the server's environment (it holds secrets), and its messages are dropped. */
  private run(args: string[], timeout: number) {
    return new Promise<{code: number | null; out: string}>((resolve, reject) => {
      const child = spawn(this.o.ffmpeg, args, {stdio: ['ignore', 'pipe', 'ignore'], env: {PATH: process.env.PATH}, timeout, killSignal: 'SIGKILL', signal: this.stop.signal});
      let out = '';
      child.stdout.setEncoding('utf8').on('data', (text: string) => { if (out.length < 65_536) out += text; });
      // Without a pid it never started. Otherwise wait for 'close', so that nothing writes to the temp directory any more.
      child.on('error', e => { if (child.pid === undefined) reject(e); });
      child.on('close', code => resolve({code, out}));
      if (child.pid === undefined) return;
      // Best effort: the slideshow goes first, and if memory runs out the kernel should pick ffmpeg, not the server.
      try { setPriority(child.pid, 10); } catch { /* not allowed here */ }
      void writeFile(`/proc/${child.pid}/oom_score_adj`, '1000').catch(() => undefined);
    });
  }
}
