import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Book } from '../../packages/shared/src';
import { APP_CSP, createApplication } from '../../apps/server/src/app';
import { readConfig, type Config } from '../../apps/server/src/config';
import { TTS_VOICES } from '../../apps/server/src/services/TtsService';
import { makeEpub } from '../helpers/epub';

const origin = 'https://reader.test';
const password = 'tts-api-test-only';
const apiKey = 'sk-test-private-key';
const network = vi.fn<typeof fetch>();
let directory: string;
let config: Config;
let cookie: string;
let book: Book;
let application: Awaited<ReturnType<typeof createApplication>>;

function wav(): Buffer<ArrayBuffer> {
  const bytes = Buffer.alloc(48);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(24_000, 24);
  bytes.writeUInt32LE(48_000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(4, 40);
  bytes.writeInt16LE(1_000, 44);
  bytes.writeInt16LE(-1_000, 46);
  return bytes;
}

function completion(audio = wav()): Response {
  return json({ choices: [{ message: { audio: { data: audio.toString('base64') } } }] });
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

async function openApplication(overrides: Partial<Config> = {}): Promise<void> {
  config = { ...config, ...overrides };
  application = await createApplication(config, { maintenanceTimer: false });
  const response = await application.app.request('/api/v1/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  expect(response.status).toBe(200);
  cookie = response.headers.get('set-cookie')!.split(';')[0]!;
}

beforeEach(async () => {
  network.mockReset().mockResolvedValue(completion());
  vi.stubGlobal('fetch', network);
  directory = await mkdtemp(path.join(tmpdir(), 'cubereader-mimo-api-'));
  config = readConfig({
    NODE_ENV: 'production',
    APP_ORIGIN: origin,
    DATA_DIR: directory,
    APP_PASSWORD: password,
    SESSION_SECRET: randomBytes(48).toString('base64url'),
    MIMO_API_KEY: apiKey,
    LOG_LEVEL: 'silent',
  });
  await openApplication();
  const form = new FormData();
  form.set('file', new File([Uint8Array.from(makeEpub()).buffer], 'tts-fixture.epub'));
  const imported = await application.app.request('/api/v1/books', {
    method: 'POST',
    headers: {
      Origin: origin,
      Cookie: cookie,
      'X-Sync-Epoch': application.repository.metadata().syncEpoch,
    },
    body: form,
  });
  expect(imported.status).toBe(201);
  book = (await imported.json()).data;
});

afterEach(async () => {
  try {
    await application?.close();
    await rm(directory, { recursive: true, force: true });
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

function payload(overrides: Record<string, unknown> = {}) {
  return {
    bookId: book.id,
    bookSha256: book.sha256,
    text: '这是用于边界验证的听书短句。',
    voice: '冰糖',
    ...overrides,
  };
}

function speechRequest(overrides: Record<string, unknown> = {}, signal?: AbortSignal): Request {
  return new Request(new URL('/api/v1/tts/speech', origin), {
    method: 'POST',
    headers: {
      Origin: origin,
      Cookie: cookie,
      'Content-Type': 'application/json',
      'X-Sync-Epoch': application.repository.metadata().syncEpoch,
    },
    body: JSON.stringify(payload(overrides)),
    ...(signal ? { signal } : {}),
  });
}

function statusRequest(cookieValue = cookie): Request {
  return new Request(new URL('/api/v1/tts/status', origin), {
    headers: { Cookie: cookieValue },
  });
}

function releaseRequest(epoch = application.repository.metadata().syncEpoch): Request {
  return new Request(new URL('/api/v1/tts/release', origin), {
    method: 'POST',
    headers: { Origin: origin, Cookie: cookie, 'X-Sync-Epoch': epoch },
  });
}

function expectPrivate(response: Response) {
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.headers.get('content-security-policy')).toBe(APP_CSP);
}

describe('MiMo TTS HTTP identity and configuration', () => {
  it('authenticates status and speech before reading private input or contacting MiMo', async () => {
    for (const request of [statusRequest(''), speechRequest()]) {
      request.headers.delete('cookie');
      const response = await application.app.request(request);
      expect(response.status).toBe(401);
      expect((await response.json()).error.code).toBe('AUTH_REQUIRED');
    }
    expect(network).not.toHaveBeenCalled();
  });

  it('retains the exact Origin check for synthesis', async () => {
    const request = speechRequest();
    request.headers.set('origin', 'https://evil.test');
    const response = await application.app.request(request);
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe('ORIGIN_NOT_ALLOWED');
    expect(network).not.toHaveBeenCalled();
  });

  it('reports all preset voices without sending book data upstream', async () => {
    const response = await application.app.request(statusRequest());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: { enabled: true, ready: true, voices: TTS_VOICES },
    });
    expectPrivate(response);
    expect(network).not.toHaveBeenCalled();
  });

  it('leaves an unconfigured installation functional without contacting MiMo', async () => {
    await application.close();
    await openApplication({ mimoApiKey: null });
    expect(await (await application.app.request(statusRequest())).json()).toEqual({
      data: { enabled: false, ready: false, voices: [] },
    });
    const speech = await application.app.request(speechRequest());
    expect(speech.status).toBe(503);
    expect((await speech.json()).error.code).toBe('TTS_DISABLED');
    expect((await application.app.request('/api/v1/health')).status).toBe(200);
    expect(network).not.toHaveBeenCalled();
  });

  it('requires current server and book identity before synthesis', async () => {
    for (const overrides of [
      { epoch: randomUUID() },
      { body: { bookId: randomUUID() } },
      { body: { bookSha256: 'b'.repeat(64) } },
    ]) {
      const request = speechRequest(overrides.body ?? {});
      if (overrides.epoch) request.headers.set('x-sync-epoch', overrides.epoch);
      const response = await application.app.request(request);
      expect(response.status).toBe(overrides.epoch ? 409 : overrides.body?.bookId ? 404 : 409);
    }
    expect(network).not.toHaveBeenCalled();
  });

  it('rejects unsupported voices, unsafe input, extra fields and oversized JSON', async () => {
    const invalid = [
      { voice: 'zf_036' },
      { text: '' },
      { text: 'a'.repeat(201) },
      { text: 'bad\u0000text' },
      { unexpected: true },
    ];
    for (const body of invalid) {
      const response = await application.app.request(speechRequest(body));
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe('VALIDATION_ERROR');
    }
    const request = speechRequest();
    request.headers.set('content-length', '4097');
    const oversized = await application.app.request(request);
    expect(oversized.status).toBe(413);
    expect(network).not.toHaveBeenCalled();
  });
});

describe('MiMo synthesis, cache and error boundaries', () => {
  it('sends only bounded text, style, voice and model to the fixed MiMo endpoint', async () => {
    const response = await application.app.request(speechRequest());
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('audio/wav');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(wav());
    expectPrivate(response);
    expect(network).toHaveBeenCalledTimes(1);
    const [url, init] = network.mock.calls[0]!;
    expect(String(url)).toBe('https://api.xiaomimimo.com/v1/chat/completions');
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${apiKey}`);
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({
      model: 'mimo-v2.5-tts',
      messages: [{ role: 'user' }, { role: 'assistant', content: payload().text }],
      audio: { format: 'wav', voice: '冰糖' },
      stream: false,
    });
    expect(JSON.stringify(body)).not.toContain(book.id);
    expect(JSON.stringify(body)).not.toContain(book.sha256);
  });

  it('accepts every documented preset voice', async () => {
    for (const voice of TTS_VOICES) {
      network.mockResolvedValueOnce(completion());
      const response = await application.app.request(
        speechRequest({ voice: voice.id, text: `voice-${voice.id}` }),
      );
      expect(response.status).toBe(200);
      const request = JSON.parse(String(network.mock.calls.at(-1)![1]?.body));
      expect(request.audio.voice).toBe(voice.id);
    }
  });

  it('reuses a hashed disk cache without storing plaintext or making another API call', async () => {
    expect((await application.app.request(speechRequest())).status).toBe(200);
    network.mockClear();
    expect((await application.app.request(speechRequest())).status).toBe(200);
    expect(network).not.toHaveBeenCalled();
    const names = await readdir(path.join(directory, 'tts-cache'));
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^[0-9a-f]{64}\.wav$/);
    expect(
      (await readFile(path.join(directory, 'tts-cache', names[0]!))).includes(payload().text),
    ).toBe(false);
  });

  it('keeps the release route as a local compatibility no-op', async () => {
    const response = await application.app.request(releaseRequest());
    expect(response.status).toBe(204);
    expect(network).not.toHaveBeenCalled();
    expect((await application.app.request(releaseRequest(randomUUID()))).status).toBe(409);
  });

  it.each([
    [400, 400, 'VALIDATION_ERROR'],
    [401, 503, 'TTS_UNAVAILABLE'],
    [402, 503, 'TTS_UNAVAILABLE'],
    [403, 503, 'TTS_UNAVAILABLE'],
    [421, 400, 'VALIDATION_ERROR'],
    [408, 504, 'TTS_TIMEOUT'],
    [504, 504, 'TTS_TIMEOUT'],
    [500, 503, 'TTS_UNAVAILABLE'],
  ] as const)(
    'maps MiMo HTTP %i to a private application error',
    async (upstream, status, code) => {
      network.mockResolvedValueOnce(
        json({ error: { message: `${payload().text} /private/provider/detail` } }, upstream),
      );
      const response = await application.app.request(speechRequest({ text: `error-${upstream}` }));
      expect(response.status).toBe(status);
      const value = await response.json();
      expect(value.error.code).toBe(code);
      expect(JSON.stringify(value)).not.toContain('private');
    },
  );

  it.each([429, 503])('retries one explicit transient HTTP %i response', async (status) => {
    network
      .mockResolvedValueOnce(
        json({ error: { code: String(status) } }, status, { 'Retry-After': '0' }),
      )
      .mockResolvedValueOnce(completion());
    const response = await application.app.request(speechRequest({ text: `retry-${status}` }));
    expect(response.status).toBe(200);
    expect(network).toHaveBeenCalledTimes(2);
  });

  it('rejects malformed JSON, invalid base64 and incompatible WAV data', async () => {
    const invalid = [
      new Response('{', { headers: { 'Content-Type': 'application/json' } }),
      json({ choices: [] }),
      json({ choices: [{ message: { audio: { data: '***=' } } }] }),
      json({
        choices: [{ message: { audio: { data: Buffer.from('not wav').toString('base64') } } }],
      }),
      new Response(JSON.stringify({ choices: [] }), { headers: { 'Content-Type': 'text/html' } }),
    ];
    for (const [index, upstream] of invalid.entries()) {
      network.mockResolvedValueOnce(upstream);
      const response = await application.app.request(speechRequest({ text: `invalid-${index}` }));
      expect(response.status).toBe(502);
      expect((await response.json()).error.code).toBe('TTS_UNAVAILABLE');
    }
  });

  it('cancels the MiMo request with the browser request', async () => {
    let upstreamSignal: AbortSignal | undefined;
    network.mockImplementationOnce(async (_url, init) => {
      upstreamSignal = init?.signal ?? undefined;
      return await new Promise<Response>((_resolve, reject) => {
        upstreamSignal?.addEventListener('abort', () => reject(upstreamSignal?.reason), {
          once: true,
        });
      });
    });
    const controller = new AbortController();
    const pending = application.app.request(
      speechRequest({ text: 'cancel-me' }, controller.signal),
    );
    await vi.waitFor(() => expect(network).toHaveBeenCalledTimes(1));
    controller.abort();
    const response = await pending;
    expect(response.status).toBe(499);
    expect(upstreamSignal?.aborted).toBe(true);
  });

  it('does not expose the API key, provider response or book text in application errors', async () => {
    await application.close();
    await openApplication({ logLevel: 'error' });
    network.mockRejectedValueOnce(new Error(`${apiKey} ${payload().text}`));
    const output = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    try {
      const response = await application.app.request(speechRequest({ text: 'private-book-text' }));
      expect(response.status).toBe(503);
      const lines = output.mock.calls.map(([line]) => String(line)).join('');
      expect(lines).toContain('request.failed');
      expect(lines).not.toContain(apiKey);
      expect(lines).not.toContain('private-book-text');
      expect(lines).not.toContain('xiaomimimo');
    } finally {
      output.mockRestore();
    }
  });
});
