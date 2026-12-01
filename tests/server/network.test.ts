import { expect, it, vi } from 'vitest';
import { request } from 'node:https';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { startPreview } from '../helpers/preview';
import { makeEpub } from '../helpers/epub';

function jsonRequest(
  url: string,
  method = 'GET',
  headers: Record<string, string> = {},
  body?: Buffer,
) {
  return new Promise<{
    status: number;
    cookie: string;
    json: { data: { syncEpoch: string; books: unknown[]; serverHeadSeq: number; id: string } };
  }>((resolve, reject) => {
    const req = request(
      url,
      { rejectUnauthorized: false, method, headers, timeout: 5000 },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        response.on('error', reject);
        response.on('end', () => {
          try {
            resolve({
              status: response.statusCode ?? 0,
              cookie: response.headers['set-cookie']?.[0]?.split(';')[0] ?? '',
              json: JSON.parse(Buffer.concat(chunks).toString('utf8')),
            });
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Test request timed out')));
    req.end(body);
  });
}

it('cleans a real interrupted HTTPS multipart stream and accepts the next upload', async () => {
  const target = await startPreview();
  try {
    const loggedIn = await jsonRequest(
      target.origin + '/api/v1/auth/login',
      'POST',
      {
        Origin: target.origin,
        'Content-Type': 'application/json',
      },
      Buffer.from(JSON.stringify({ password: 'cubereader-e2e-only' })),
    );
    expect(loggedIn.status).toBe(200);
    const bootstrap = await jsonRequest(target.origin + '/api/v1/bootstrap', 'GET', {
      Cookie: loggedIn.cookie,
    });
    const boundary = 'cubereader-network-test';
    const headers = {
      Origin: target.origin,
      Cookie: loggedIn.cookie,
      'X-Sync-Epoch': bootstrap.json.data.syncEpoch,
      'Content-Type': 'multipart/form-data; boundary=' + boundary,
    };
    const prefix = Buffer.from(
      '--' +
        boundary +
        '\r\nContent-Disposition: form-data; name="file"; filename="interrupted.epub"\r\nContent-Type: application/epub+zip\r\n\r\n',
    );
    const interrupted = request(target.origin + '/api/v1/books', {
      method: 'POST',
      headers,
      rejectUnauthorized: false,
    });
    interrupted.on('error', () => {
      /* Expected socket reset. */
    });
    try {
      interrupted.write(prefix);
      interrupted.write(Buffer.alloc(128 * 1024, 65));
      await vi.waitFor(async () =>
        expect((await readdir(path.join(target.dataDir, 'tmp'))).length).toBe(1),
      );
    } finally {
      interrupted.destroy();
    }
    await vi.waitFor(async () =>
      expect(await readdir(path.join(target.dataDir, 'tmp'))).toEqual([]),
    );
    const after = await jsonRequest(target.origin + '/api/v1/bootstrap', 'GET', {
      Cookie: loggedIn.cookie,
    });
    expect(after.json.data.books).toEqual([]);
    expect(after.json.data.serverHeadSeq).toBe(0);
    const complete = Buffer.concat([
      prefix,
      makeEpub(),
      Buffer.from('\r\n--' + boundary + '--\r\n'),
    ]);
    const imported = await jsonRequest(target.origin + '/api/v1/books', 'POST', headers, complete);
    expect(imported.status).toBe(201);
    expect(imported.json.data.id).toBeTruthy();
    expect((await jsonRequest(target.origin + '/api/v1/health')).status).toBe(200);
    expect(await readdir(path.join(target.dataDir, 'tmp'))).toEqual([]);
  } finally {
    await target.dispose();
  }
}, 20_000);
