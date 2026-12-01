import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm, utimes } from 'node:fs/promises';
import path from 'node:path';
import {
  TTS_VOICES as SHARED_TTS_VOICES,
  TtsSpeechRequestSchema,
  type TtsSpeechRequest,
  type TtsStatus,
} from '@cubereader/shared';
import { z } from 'zod';
import type { Config } from '../config';
import { AppError } from '../utils/errors';

export { TtsSpeechRequestSchema, type TtsStatus };
export const TTS_VOICES = SHARED_TTS_VOICES.map(({ id, name, language }) => ({
  id,
  name,
  language,
}));

const MIMO_URL = 'https://api.xiaomimimo.com/v1/chat/completions';
const MIMO_MODEL = 'mimo-v2.5-tts';
const PROMPT_VERSION = 1;
const NARRATION_PROMPT =
  '请用自然、清晰、克制的有声书旁白朗读，保持原文内容，不增删，不加入音效，语速平稳。';
const SPEECH_TIMEOUT_MS = 60_000;
const MAX_IN_FLIGHT = 13;
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
const MAX_RESPONSE_BYTES = Math.ceil((MAX_AUDIO_BYTES * 4) / 3) + 64 * 1024;
const MAX_ERROR_BYTES = 16 * 1024;
const CACHE_MAX_BYTES = 1024 * 1024 * 1024;
const CACHE_NAME = /^[0-9a-f]{64}\.wav$/;
const CACHE_TMP_NAME = /^\.[0-9a-f]{64}\.[0-9a-f-]{36}\.tmp$/;
const CACHE_TMP_MAX_AGE_MS = 5 * 60 * 1_000;

const CompletionSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          audio: z.object({ data: z.string().min(1).max(MAX_RESPONSE_BYTES) }),
        }),
      }),
    )
    .min(1),
});

function unavailable(status = 503): AppError {
  return new AppError('TTS_UNAVAILABLE', status, '听书服务暂不可用，请稍后重试');
}

function timedOut(): AppError {
  return new AppError('TTS_TIMEOUT', 504, '语音准备超时，请稍后重试');
}

function cancelled(): AppError {
  return new AppError('TTS_CANCELLED', 499, '已取消语音准备');
}

function queueFull(): AppError {
  return new AppError('TTS_QUEUE_FULL', 429, '听书服务繁忙，请稍后重试', null, 2);
}

function blocked(): AppError {
  return new AppError('VALIDATION_ERROR', 400, '这段文字无法通过在线语音服务合成，请换一段后重试');
}

async function readBounded(
  response: Response,
  limit: number,
  signal: AbortSignal,
): Promise<Buffer<ArrayBuffer>> {
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > limit))
    throw unavailable(502);
  const reader = response.body?.getReader();
  if (!reader) throw unavailable(502);
  const abort = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', abort, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const result = await reader.read();
      signal.throwIfAborted();
      if (result.done) break;
      size += result.value.byteLength;
      if (size > limit) throw unavailable(502);
      chunks.push(result.value);
    }
    if (declared !== null && Number(declared) !== size) throw unavailable(502);
    return Buffer.concat(chunks, size);
  } finally {
    signal.removeEventListener('abort', abort);
    if (!signal.aborted) abort();
    reader.releaseLock();
  }
}

export function validateWav(audio: Buffer): void {
  if (
    audio.length < 44 ||
    audio.length > MAX_AUDIO_BYTES ||
    audio.toString('ascii', 0, 4) !== 'RIFF' ||
    audio.readUInt32LE(4) !== audio.length - 8 ||
    audio.toString('ascii', 8, 12) !== 'WAVE'
  )
    throw unavailable(502);
  let offset = 12;
  let format = false;
  let samples = false;
  while (offset + 8 <= audio.length) {
    const kind = audio.toString('ascii', offset, offset + 4);
    const size = audio.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > audio.length) throw unavailable(502);
    if (kind === 'fmt ') {
      if (
        format ||
        size < 16 ||
        audio.readUInt16LE(start) !== 1 ||
        audio.readUInt16LE(start + 2) !== 1 ||
        audio.readUInt32LE(start + 4) !== 24_000 ||
        audio.readUInt32LE(start + 8) !== 48_000 ||
        audio.readUInt16LE(start + 12) !== 2 ||
        audio.readUInt16LE(start + 14) !== 16
      )
        throw unavailable(502);
      format = true;
    } else if (kind === 'data') {
      if (!format || samples || size === 0 || size % 2 !== 0) throw unavailable(502);
      samples = true;
    }
    offset = start + size + (size % 2);
  }
  if (!format || !samples || offset !== audio.length) throw unavailable(502);
}

function decodeAudio(value: string): Buffer<ArrayBuffer> {
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) throw unavailable(502);
  const audio = Buffer.from(value, 'base64');
  if (audio.toString('base64') !== value || audio.byteLength > MAX_AUDIO_BYTES)
    throw unavailable(502);
  validateWav(audio);
  return audio;
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const finish = () => {
      signal.removeEventListener('abort', abort);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    timer.unref();
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}

interface PendingSpeech {
  promise: Promise<Buffer<ArrayBuffer>>;
  controller: AbortController;
  subscribers: number;
  settled: boolean;
}

export class TtsService {
  private readonly active = new Set<AbortController>();
  private readonly pending = new Map<string, PendingSpeech>();
  private readonly cacheDir: string;
  private pruning: Promise<void> | null = null;
  private speechRequests = 0;
  private stopped = false;

  constructor(
    private readonly apiKey: Config['mimoApiKey'],
    dataDir: Config['dataDir'],
  ) {
    this.cacheDir = path.join(dataDir, 'tts-cache');
  }

  stop(): void {
    this.stopped = true;
    for (const controller of this.active)
      controller.abort(new AppError('SERVER_SHUTTING_DOWN', 503, '服务正在重启，请稍后重试'));
  }

  async status(signal?: AbortSignal): Promise<TtsStatus> {
    if (signal?.aborted) throw cancelled();
    const enabled = this.apiKey !== null;
    return { enabled, ready: enabled, voices: enabled ? [...TTS_VOICES] : [] };
  }

  private cacheKey(request: Pick<TtsSpeechRequest, 'text' | 'voice'>) {
    return createHash('sha256')
      .update(
        JSON.stringify({
          model: MIMO_MODEL,
          promptVersion: PROMPT_VERSION,
          prompt: NARRATION_PROMPT,
          voice: request.voice,
          text: request.text,
        }),
      )
      .digest('hex');
  }

  private async cached(key: string): Promise<Buffer<ArrayBuffer> | null> {
    const file = path.join(this.cacheDir, `${key}.wav`);
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_AUDIO_BYTES)
        throw new Error('invalid cache entry');
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const value of createReadStream(file)) {
        const chunk = value as Buffer;
        size += chunk.byteLength;
        if (size > MAX_AUDIO_BYTES) throw new Error('oversized cache entry');
        chunks.push(chunk);
      }
      const audio = Buffer.concat(chunks, size);
      validateWav(audio);
      const now = new Date();
      void utimes(file, now, now).catch(() => {});
      return audio;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        await rm(file, { force: true }).catch(() => {});
      return null;
    }
  }

  private async store(key: string, audio: Buffer<ArrayBuffer>): Promise<void> {
    await mkdir(this.cacheDir, { recursive: true, mode: 0o750 });
    const target = path.join(this.cacheDir, `${key}.wav`);
    const temporary = path.join(this.cacheDir, `.${key}.${randomUUID()}.tmp`);
    try {
      const handle = await open(temporary, 'wx', 0o600);
      try {
        await handle.writeFile(audio);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, target);
      this.schedulePrune();
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  private schedulePrune(): void {
    this.pruning ??= this.pruneCache()
      .catch(() => {})
      .finally(() => {
        this.pruning = null;
      });
  }

  private async pruneCache(): Promise<void> {
    const entries: { file: string; size: number; used: number }[] = [];
    let total = 0;
    const now = Date.now();
    for (const name of await readdir(this.cacheDir)) {
      const file = path.join(this.cacheDir, name);
      if (CACHE_TMP_NAME.test(name)) {
        try {
          const info = await lstat(file);
          if (now - info.mtimeMs > CACHE_TMP_MAX_AGE_MS)
            await rm(file, { force: true }).catch(() => {});
        } catch {
          // Concurrent write finished or cleaned up its temp file.
        }
        continue;
      }
      if (!CACHE_NAME.test(name)) continue;
      try {
        const info = await lstat(file);
        if (!info.isFile() || info.isSymbolicLink()) continue;
        total += info.size;
        entries.push({ file, size: info.size, used: info.mtimeMs });
      } catch {
        // A concurrent cache hit or write may replace an entry while maintenance scans it.
      }
    }
    entries.sort((a, b) => a.used - b.used);
    for (const entry of entries) {
      if (total <= CACHE_MAX_BYTES) break;
      await rm(entry.file, { force: true }).catch(() => {});
      total -= entry.size;
    }
  }

  private async fetchAudio(
    request: Pick<TtsSpeechRequest, 'text' | 'voice'>,
    signal: AbortSignal,
  ): Promise<Buffer<ArrayBuffer>> {
    const body = JSON.stringify({
      model: MIMO_MODEL,
      messages: [
        { role: 'user', content: NARRATION_PROMPT },
        { role: 'assistant', content: request.text },
      ],
      audio: { format: 'wav', voice: request.voice },
      stream: false,
    });
    let response: Response | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      response = await fetch(MIMO_URL, {
        method: 'POST',
        signal,
        redirect: 'error',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body,
      });
      if (![429, 503].includes(response.status) || attempt === 1) break;
      await readBounded(response, MAX_ERROR_BYTES, signal).catch(() => Buffer.alloc(0));
      const header = response.headers.get('retry-after');
      const retryAfter = header !== null && header.trim() !== '' ? Number(header) : Number.NaN;
      await wait(
        Number.isFinite(retryAfter) ? Math.min(2_000, Math.max(250, retryAfter * 1_000)) : 500,
        signal,
      );
    }
    if (!response) throw unavailable();
    if (!response.ok) {
      await readBounded(response, MAX_ERROR_BYTES, signal).catch(() => Buffer.alloc(0));
      if (response.status === 429) throw queueFull();
      if ([408, 504].includes(response.status)) throw timedOut();
      if ([400, 421].includes(response.status)) throw blocked();
      throw unavailable();
    }
    if (!/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? ''))
      throw unavailable(502);
    let value: unknown;
    try {
      value = JSON.parse(
        (await readBounded(response, MAX_RESPONSE_BYTES, signal)).toString('utf8'),
      );
    } catch {
      throw unavailable(502);
    }
    const parsed = CompletionSchema.safeParse(value);
    if (!parsed.success) throw unavailable(502);
    return decodeAudio(parsed.data.choices[0]!.message.audio.data);
  }

  private async subscribe(entry: PendingSpeech, signal?: AbortSignal) {
    if (signal?.aborted) throw cancelled();
    entry.subscribers++;
    let abort: (() => void) | undefined;
    try {
      if (!signal) return await entry.promise;
      return await Promise.race([
        entry.promise,
        new Promise<never>((_resolve, reject) => {
          abort = () => reject(cancelled());
          signal.addEventListener('abort', abort, { once: true });
        }),
      ]);
    } finally {
      if (signal && abort) signal.removeEventListener('abort', abort);
      entry.subscribers--;
      if (!entry.settled && entry.subscribers === 0) entry.controller.abort(cancelled());
    }
  }

  async speech(
    request: Pick<TtsSpeechRequest, 'text' | 'voice'>,
    signal?: AbortSignal,
  ): Promise<Buffer<ArrayBuffer>> {
    if (!this.apiKey) throw new AppError('TTS_DISABLED', 503, '听书服务尚未启用');
    if (signal?.aborted) throw cancelled();
    if (this.stopped) throw new AppError('SERVER_SHUTTING_DOWN', 503, '服务正在重启，请稍后重试');
    const key = this.cacheKey(request);
    const hit = await this.cached(key);
    if (signal?.aborted) throw cancelled();
    if (hit) return hit;
    const existing = this.pending.get(key);
    if (existing) return this.subscribe(existing, signal);
    if (this.speechRequests >= MAX_IN_FLIGHT) throw queueFull();
    this.speechRequests++;
    const controller = new AbortController();
    this.active.add(controller);
    const timeout = setTimeout(() => controller.abort(timedOut()), SPEECH_TIMEOUT_MS);
    timeout.unref();
    const entry: PendingSpeech = {
      controller,
      subscribers: 0,
      settled: false,
      promise: Promise.resolve(Buffer.alloc(0)),
    };
    entry.promise = (async () => {
      try {
        const audio = await this.fetchAudio(request, controller.signal);
        controller.signal.throwIfAborted();
        await this.store(key, audio).catch(() => {});
        return audio;
      } catch (error) {
        if (controller.signal.aborted) throw controller.signal.reason;
        throw error instanceof AppError ? error : unavailable();
      } finally {
        entry.settled = true;
        if (this.pending.get(key) === entry) this.pending.delete(key);
        clearTimeout(timeout);
        this.active.delete(controller);
        this.speechRequests--;
        controller.abort();
      }
    })();
    this.pending.set(key, entry);
    return await this.subscribe(entry, signal);
  }

  async release(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw cancelled();
    // Kept as a one-release compatibility endpoint for older installed PWA clients.
  }
}
