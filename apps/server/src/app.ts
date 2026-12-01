import { timingSafeEqual, createHash } from 'node:crypto';
import { exchangeProgress, ProgressRequest } from './api/progress';
import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { serveStatic } from '@hono/node-server/serve-static';
import type { HttpBindings } from '@hono/node-server';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  EntityIdSchema,
  ReadingTimeRequestSchema,
  UpdateBookRequestSchema,
  DeleteBookRequestSchema,
  LoginRequestSchema,
  DeviceTokenLoginRequestSchema,
  DictionaryQuerySchema,
  WikipediaModeSchema,
  WikipediaQuerySchema,
} from '@cubereader/shared';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { Config } from './config';
import { openDatabase } from './db/client';
import { LibraryRepository } from './repositories/LibraryRepository';
import { StorageService } from './services/StorageService';
import { LibraryService } from './services/LibraryService';
import { EpubService } from './services/EpubService';
import { AuthService, extractBearerToken } from './services/AuthService';
import { createLogger } from './utils/logger';
import { AppError, isStorageFailure, storageError } from './utils/errors';
import { readJson } from './api/http';
import { serveBookResource } from './api/resources';
import { readSyncRequest } from './api/sync';
import { SyncRepository } from './repositories/SyncRepository';
import { ReadingTimeService } from './services/ReadingTimeService';
import { SyncService } from './services/SyncService';
import { LocalDictionary } from './dictionary/LocalDictionary';
import { Wikipedia } from './dictionary/Wikipedia';
import { TtsService, TtsSpeechRequestSchema } from './services/TtsService';

export const APP_CSP =
  "default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; style-src 'self' 'unsafe-inline' blob:; font-src 'self' data: blob:; worker-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'";

export async function createApplication(
  config: Config,
  options: { maintenanceTimer?: boolean; staticDir?: string } = {},
) {
  const log = createLogger(config.logLevel);
  const storage = new StorageService(config, log);
  await storage.initialize();
  const db = openDatabase(config.dataDir);
  const repository = new LibraryRepository(db);
  try {
    await storage.assertIntegrity(repository);
    await storage.sweep(repository);
  } catch (error) {
    db.close();
    throw error;
  }
  const auth = new AuthService(config, Date.now, db);
  const dictionary = new LocalDictionary(config.dataDir);
  const wikipedia = new Wikipedia();
  const tts = new TtsService(config.mimoApiKey, config.dataDir);
  const library = new LibraryService(repository, storage, new EpubService(config), config, log);
  const syncRepository = new SyncRepository(repository);
  const sync = new SyncService(syncRepository);
  const readingTime = new ReadingTimeService(db);
  let stopping = false;
  let shutdown: Promise<void> | null = null;
  let closePromise: Promise<void> | null = null;
  const activeRequests = new Set<Promise<void>>();
  const beginShutdown = (): Promise<void> => {
    stopping = true;
    tts.stop();
    return (shutdown ??= Promise.all([storage.stopMaintenance(), library.stop()]).then(() => {}));
  };
  const app = new Hono<{ Bindings: HttpBindings }>();
  app.use('*', async (c, next) => {
    c.header('Content-Security-Policy', APP_CSP);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'same-origin');
    if (c.req.path.startsWith('/api/')) c.header('Cache-Control', 'private, no-store');
    else if (c.req.path.startsWith('/assets/'))
      c.header('Cache-Control', 'public, max-age=31536000, immutable, no-transform');
    // The offline manifest pins exact bytes; proxy script injection breaks SW installation.
    else c.header('Cache-Control', 'no-cache, no-transform');
    if (stopping) throw new AppError('SERVER_SHUTTING_DOWN', 503, '服务正在重启，请稍后重试');
    let finished!: () => void;
    const request = new Promise<void>((resolve) => {
      finished = resolve;
    });
    activeRequests.add(request);
    try {
      await next();
    } finally {
      activeRequests.delete(request);
      finished();
    }
  });
  app.use('/api/*', async (c, next) => {
    const bearer = extractBearerToken(c.req.header('authorization'));
    const originHeader = c.req.header('origin');
    const isMutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(c.req.method);
    if (isMutating) {
      if (originHeader !== undefined) {
        if (originHeader !== config.origin)
          throw new AppError('ORIGIN_NOT_ALLOWED', 403, '请求来源不被允许');
      } else {
        const allowOriginless =
          c.req.path === '/api/v1/auth/tokens' ||
          bearer !== undefined ||
          (!config.password && c.req.header('x-cubereader-client') === 'android');
        if (!allowOriginless) throw new AppError('ORIGIN_NOT_ALLOWED', 403, '请求来源不被允许');
      }
    }
    const publicRoute =
      (c.req.method === 'GET' && ['/api/v1/health', '/api/v1/auth/status'].includes(c.req.path)) ||
      (c.req.method === 'POST' &&
        ['/api/v1/auth/login', '/api/v1/auth/tokens'].includes(c.req.path));
    const progressAccess =
      c.req.method === 'POST' &&
      c.req.path === '/api/v1/progress' &&
      !!config.progressToken &&
      bearer !== undefined &&
      timingSafeEqual(
        createHash('sha256').update(bearer).digest(),
        createHash('sha256').update(config.progressToken).digest(),
      );
    if (
      !publicRoute &&
      !progressAccess &&
      !auth.status(getCookie(c, auth.cookieName), bearer).authenticated
    )
      throw new AppError('AUTH_REQUIRED', 401, '请登录以连接书库');
    if (
      isMutating &&
      !c.req.path.startsWith('/api/v1/auth/') &&
      !c.req.path.startsWith('/api/v1/tts/')
    )
      await storage.assertWritable();
    if (c.req.path.startsWith('/api/v1/books') || c.req.path.startsWith('/api/v1/tts/'))
      c.header('X-Sync-Epoch', repository.metadata().syncEpoch);
    await next();
  });
  let healthCheck: Promise<{ ok: boolean; dbOk: boolean }> | null = null;
  app.get('/api/v1/health', async (c) => {
    healthCheck ??= (async () => {
      let dbOk = false;
      try {
        db.sqlite.prepare('SELECT 1').get();
        dbOk = true;
        await storage.probe(false);
        await storage.assertIntegrity(repository);
        storage.clearFault();
        return { ok: true, dbOk: true };
      } catch {
        return { ok: false, dbOk };
      }
    })().finally(() => {
      healthCheck = null;
    });
    const result = await healthCheck;
    if (result.ok) return c.json({ data: { status: 'ok', database: 'ok', storage: 'ok' } });
    return c.json(
      { data: { status: 'error', database: result.dbOk ? 'ok' : 'error', storage: 'error' } },
      503,
    );
  });
  app.get('/api/v1/auth/status', (c) =>
    c.json({
      data: auth.status(
        getCookie(c, auth.cookieName),
        extractBearerToken(c.req.header('authorization')),
      ),
    }),
  );
  app.post('/api/v1/auth/login', async (c) => {
    const { password } = await readJson(c, LoginRequestSchema, 4096);
    const result = auth.login(password, c.env?.incoming?.socket.remoteAddress ?? 'local');
    if (result.token) setCookie(c, auth.cookieName, result.token, auth.cookieOptions());
    return c.json({ data: result.status });
  });
  app.post('/api/v1/auth/tokens', async (c) => {
    const { password, deviceId, deviceName } = await readJson(
      c,
      DeviceTokenLoginRequestSchema,
      4096,
    );
    const result = auth.issueDeviceToken(
      password,
      deviceId,
      deviceName,
      c.env?.incoming?.socket.remoteAddress ?? 'local',
    );
    return c.json({ data: result });
  });
  app.post('/api/v1/auth/tokens/revoke', (c) => {
    auth.revokeDeviceToken(extractBearerToken(c.req.header('authorization')));
    return c.json({ data: { revoked: true } });
  });
  app.post('/api/v1/auth/logout', (c) => {
    auth.logout(getCookie(c, auth.cookieName), extractBearerToken(c.req.header('authorization')));
    deleteCookie(c, auth.cookieName, { ...auth.cookieOptions(), maxAge: 0 });
    return c.json({ data: { loggedOut: true } });
  });
  app.get('/api/v1/bootstrap', (c) => c.json({ data: repository.bootstrap() }));
  app.post('/api/v1/progress', async (c) => {
    const input = await readJson(c, ProgressRequest.nullable(), 512 * 1024);
    return c.json({ data: input ? exchangeProgress(syncRepository, input) : null });
  });
  app.post('/api/v1/sync', async (c) => c.json({ data: sync.sync(await readSyncRequest(c)) }));
  app.post('/api/v1/reading-time/sync', async (c) =>
    c.json({
      data: readingTime.sync(await readJson(c, ReadingTimeRequestSchema, 128 * 1024)),
    }),
  );
  app.get('/api/v1/books', (c) => c.json({ data: repository.list() }));
  app.get('/api/v1/dictionary', async (c) => {
    const query = DictionaryQuerySchema.safeParse(c.req.query('q'));
    if (!query.success)
      throw new AppError('VALIDATION_ERROR', 400, '请选中字词后查询，最多支持 64 个字。');
    return c.json({ data: await dictionary.lookup(query.data) });
  });
  app.get('/api/v1/wikipedia', async (c) => {
    const query = WikipediaQuerySchema.safeParse(c.req.query('q'));
    const mode = WikipediaModeSchema.safeParse(c.req.query('mode') ?? 'lookup');
    if (!query.success || !mode.success)
      throw new AppError('VALIDATION_ERROR', 400, '请输入有效的百科标题，最多支持 256 个字。');
    return c.json({ data: await wikipedia.lookup(query.data, mode.data, c.req.raw.signal) });
  });
  app.get('/api/v1/tts/status', async (c) => c.json({ data: await tts.status(c.req.raw.signal) }));
  app.post('/api/v1/tts/speech', async (c) => {
    const epoch = c.req.header('x-sync-epoch');
    repository.assertEpoch(epoch);
    const request = await readJson(c, TtsSpeechRequestSchema, 4096);
    const assertIdentity = () => {
      const book = repository.active(request.bookId);
      if (book.sha256 !== request.bookSha256)
        throw new AppError('BOOK_IDENTITY_MISMATCH', 409, '书籍文件已变化，请重新打开后听书');
    };
    assertIdentity();
    const audio = await tts.speech(request, c.req.raw.signal);
    c.header('X-Sync-Epoch', repository.metadata().syncEpoch);
    repository.assertEpoch(epoch);
    assertIdentity();
    return c.body(audio, 200, {
      'Content-Type': 'audio/wav',
      'Content-Length': String(audio.byteLength),
    });
  });
  app.post('/api/v1/tts/release', async (c) => {
    const epoch = c.req.header('x-sync-epoch');
    repository.assertEpoch(epoch);
    await tts.release(c.req.raw.signal);
    c.header('X-Sync-Epoch', repository.metadata().syncEpoch);
    return c.body(null, 204);
  });
  app.post('/api/v1/books', async (c) => {
    const result = await library.upload(c.req.raw, c.req.header('x-sync-epoch'));
    c.header('X-Sync-Epoch', repository.metadata().syncEpoch);
    return c.json({ data: result.book }, result.restored ? 200 : 201);
  });
  const bookId = (id: string) => {
    const result = EntityIdSchema.safeParse(id);
    if (!result.success) throw new AppError('VALIDATION_ERROR', 400, '书籍 ID 无效');
    return result.data;
  };
  app.get('/api/v1/books/:id', (c) =>
    c.json({ data: repository.toBook(repository.active(bookId(c.req.param('id')))) }),
  );
  app.patch('/api/v1/books/:id', async (c) =>
    c.json({
      data: await library.update(
        bookId(c.req.param('id')),
        await readJson(c, UpdateBookRequestSchema),
        c.req.header('x-sync-epoch'),
      ),
    }),
  );
  app.delete('/api/v1/books/:id', async (c) => {
    await library.delete(
      bookId(c.req.param('id')),
      (await readJson(c, DeleteBookRequestSchema)).baseRevision,
      c.req.header('x-sync-epoch'),
    );
    return c.body(null, 204);
  });
  app.on(['GET', 'HEAD'], '/api/v1/books/:id/file', (c) =>
    serveBookResource(c, bookId(c.req.param('id')), 'file', repository, storage),
  );
  app.on(['GET', 'HEAD'], '/api/v1/books/:id/cover', (c) =>
    serveBookResource(c, bookId(c.req.param('id')), 'cover', repository, storage),
  );
  app.all('/api/*', (c) =>
    c.json({ error: { code: 'VALIDATION_ERROR', message: '接口尚不存在', details: null } }, 404),
  );
  const staticDir = options.staticDir ?? fileURLToPath(new URL('../../web/dist', import.meta.url));
  app.on(['GET', 'HEAD'], '*', serveStatic({ root: staticDir }));
  app.on(['GET', 'HEAD'], '/assets/*', (c) => {
    c.header('Cache-Control', 'no-store, no-transform');
    return c.text('Not Found', 404);
  });
  app.get('*', async (c) => {
    try {
      return c.html(await readFile(`${staticDir}/index.html`, 'utf8'));
    } catch {
      return c.text('CubeReader web build is not available. Run pnpm build.', 503);
    }
  });
  app.onError((error, c) => {
    if (isStorageFailure(error)) storage.markUnavailable();
    const failure =
      error instanceof AppError
        ? error
        : isStorageFailure(error)
          ? storageError(error)
          : new AppError('INTERNAL_ERROR', 500, '服务器暂时无法完成请求');
    if (failure.status >= 500)
      log('error', 'request.failed', {
        code: failure.code,
        method: c.req.method,
        route: c.req.routePath,
      });
    if (failure.retryAfter) c.header('Retry-After', String(failure.retryAfter));
    return c.json(
      { error: { code: failure.code, message: failure.message, details: failure.details } },
      failure.status as ContentfulStatusCode,
    );
  });
  const timer =
    options.maintenanceTimer === false
      ? undefined
      : setInterval(() => {
          void storage.sweep(repository).catch(() => log('warn', 'storage.maintenance_failed'));
        }, 600_000);
  timer?.unref();
  return {
    app,
    db,
    repository,
    storage,
    library,
    sync,
    auth,
    beginShutdown,
    close(): Promise<void> {
      return (closePromise ??= (async () => {
        if (timer) clearInterval(timer);
        await beginShutdown();
        await Promise.all([...activeRequests]);
        await storage.commitMutex.run(async () => {
          db.sqlite.pragma('wal_checkpoint(TRUNCATE)');
          db.close();
        });
      })());
    },
  };
}
