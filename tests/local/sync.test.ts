import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SYNC_REQUEST_MAX_BYTES,
  type BootstrapResponse,
  type SyncResponse,
} from '../../packages/shared/src';
import { ReaderDatabase } from '../../apps/web/src/db/database';
import { LocalLibraryRepository } from '../../apps/web/src/db/repositories/LibraryRepository';
import { NotebookRepository } from '../../apps/web/src/db/repositories/NotebookRepository';
import { LocalReadingService } from '../../apps/web/src/local/LocalReadingService';
import { LocalAnnotationService } from '../../apps/web/src/local/LocalAnnotationService';
import { LocalSyncRepository } from '../../apps/web/src/sync/SyncRepository';
import { SyncLeaseManager, type LeaseGuard } from '../../apps/web/src/sync/SyncLease';
import { freezeIntent } from '../../apps/web/src/sync/intents';
import { syncRequestBytes } from '../../apps/web/src/sync/payload';
import { SyncClientService, type SyncTransport } from '../../apps/web/src/sync/SyncClientService';
import { ApiError, ConnectionError } from '../../apps/web/src/api/client';
import * as schema from '../../apps/server/src/db/schema';
import {
  createNote,
  deleteNote,
  location,
  newNote,
  patchNote,
  progressMutation,
  syncFixture,
  type SyncFixture,
} from '../helpers/sync';

let fixture: SyncFixture;
let db: ReaderDatabase;
let local: LocalSyncRepository;
let leases: SyncLeaseManager;
const opened: ReaderDatabase[] = [];
const services: SyncClientService[] = [];
beforeEach(async () => {
  fixture = await syncFixture();
  db = await database();
  local = new LocalSyncRepository(db);
  leases = new SyncLeaseManager(db);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  services.forEach((service) => service.stop());
  services.length = 0;
  for (const database of opened) database.close();
  for (const name of new Set(opened.map((database) => database.name))) {
    const database = new ReaderDatabase(name);
    await database.delete();
  }
  opened.length = 0;
  await fixture?.dispose();
});
async function database(name = 'm7-local-' + crypto.randomUUID()) {
  const value = new ReaderDatabase(name);
  opened.push(value);
  await value.initialize();
  if (!(await value.syncMeta.get('main'))?.bootstrapComplete) {
    const repo = new LocalLibraryRepository(value);
    await repo.installBootstrap(fixture.repository.bootstrap(), await repo.context());
  }
  return value;
}
function commitProgress(value: number) {
  const { bookId, ...locator } = location(fixture.book, value);
  return new LocalReadingService(db).commitUserProgress({ bookId, locator });
}
async function note() {
  const value = newNote(fixture.book);
  await fixture.send([createNote(value)]);
  const repo = new LocalLibraryRepository(db);
  await repo.installBootstrap(fixture.repository.bootstrap(), await repo.context());
  return value;
}
async function legacyOversizedNote(operation: 'create' | 'patch') {
  const annotations = new LocalAnnotationService(db);
  let value;
  if (operation === 'patch') {
    value = await note();
    await annotations.patch(value.id, { note: '旧客户端最初的内容' });
  } else {
    const {
      id: _id,
      createdAt: _createdAt,
      deletedAt: _deletedAt,
      ...input
    } = newNote(fixture.book);
    value = (await annotations.create(input)).value;
  }
  const intent = (await db.mutations.toArray()).find((row) => row.entityId === value.id)!;
  if (intent.desired.entityType !== 'annotation') throw new Error('annotation required');
  const oversized = { ...value, note: '中'.repeat(750_000) };
  await db.mutations.put({
    ...intent,
    desired: {
      ...intent.desired,
      value: oversized,
      ...(operation === 'patch' ? { patch: { note: oversized.note } } : {}),
    },
  });
  await db.annotations.update(value.id, { effective: oversized });
  return oversized;
}
const network: SyncTransport = {
  bootstrap: async () => fixture.repository.bootstrap(),
  sync: async (request) => {
    const response = await fixture.json('/sync', request);
    const value = await response.json();
    if (!response.ok)
      throw new ApiError(
        value.error.message,
        value.error.code,
        response.status,
        value.error.details,
        null,
      );
    return value.data;
  },
};
function client(database = db, transport = network) {
  const callbacks = {
    status: vi.fn(),
    connected: vi.fn(),
    failed: vi.fn(),
    canSend: () => true,
    canBootstrap: () => true,
  };
  const service = new SyncClientService(database, callbacks, transport);
  services.push(service);
  return { service, callbacks };
}
async function exchange(guard: LeaseGuard, repo = local) {
  const batch = await repo.prepare(guard);
  const result = await network.sync(batch.request, guard.signal);
  await repo.apply(batch, result, guard);
  return { batch, result };
}

describe('automatic synchronization scheduling', () => {
  it('saves completion offline, preserves its date on earlier pages and synchronizes to another store', async () => {
    const reading = new LocalReadingService(db);
    await commitProgress(1);
    expect((await db.readingStates.get(fixture.book.id))?.effective?.finishedAt).toBeUndefined();
    await reading.markFinished(fixture.book.id, location(fixture.book, 1));
    const finishedAt = (await db.readingStates.get(fixture.book.id))?.effective?.finishedAt;
    expect(finishedAt).toBeGreaterThan(0);
    await reading.markFinished(fixture.book.id, location(fixture.book, 1));
    await commitProgress(0.2);
    expect((await db.readingStates.get(fixture.book.id))?.effective).toMatchObject({
      progress: 0.2,
      finishedAt,
    });
    await leases.run((guard) => exchange(guard));
    const other = await database();
    expect((await other.readingStates.get(fixture.book.id))?.effective).toMatchObject({
      progress: 0.2,
      finishedAt,
    });
    expect((await new LocalLibraryRepository(other).libraryView()).books[0]?.finishedAt).toBe(
      finishedAt,
    );
  });

  it('keeps remote completion visible while an older page turn is queued or awaiting acknowledgement', async () => {
    await commitProgress(0.3);
    const completion = progressMutation(fixture.book, 1);
    const finishedAt = Date.now() - 1000;
    completion.payload.finishedAt = finishedAt;
    await leases.run(async (guard) => {
      const batch = await local.prepare(guard);
      const frozen = JSON.stringify(batch.request.mutations);
      await fixture.send([completion], { deviceId: fixture.deviceB });
      await local.library.installBootstrap(
        fixture.repository.bootstrap(),
        await local.library.context(),
        guard.assert,
      );
      expect((await db.readingStates.get(fixture.book.id))?.effective).toMatchObject({
        progress: 0.3,
        finishedAt,
      });
      const retry = await local.prepare(guard);
      expect(JSON.stringify(retry.request.mutations)).toBe(frozen);
      const response = await network.sync(retry.request, guard.signal);
      await local.apply(retry, response, guard);
    });
    expect((await db.readingStates.get(fixture.book.id))?.canonical).toMatchObject({
      progress: 0.3,
      finishedAt,
    });
    expect(await db.mutations.count()).toBe(0);
  });

  it.each([false, true])(
    'retries a legacy full-size frozen request after cursor growth without rewriting it (server already received: %s)',
    async (delivered) => {
      while (fixture.repository.metadata().serverHeadSeq < 9)
        await fixture.send([
          progressMutation(fixture.book, fixture.repository.metadata().serverHeadSeq / 100),
        ]);
      const library = new LocalLibraryRepository(db);
      await library.installBootstrap(fixture.repository.bootstrap(), await library.context());
      const {
        id: _id,
        createdAt: _createdAt,
        deletedAt: _deletedAt,
        ...input
      } = newNote(fixture.book);
      const value = (await new LocalAnnotationService(db).create({ ...input, note: '' })).value;
      const intent = (await db.mutations.toArray()).find((row) => row.entityId === value.id)!;
      if (intent.desired.entityType !== 'annotation') throw new Error('annotation required');
      const device = (await db.device.toCollection().first())!;
      const envelope = {
        protocolVersion: 1 as const,
        syncEpoch: fixture.epoch,
        deviceId: device.id,
        lastServerSeq: 9,
        mutations: [freezeIntent(intent, 0)],
      };
      const available = SYNC_REQUEST_MAX_BYTES - syncRequestBytes(envelope);
      const note = '\u0001'.repeat(Math.floor(available / 6)) + 'a'.repeat(available % 6);
      await db.mutations.put({
        ...intent,
        desired: { ...intent.desired, value: { ...value, note } },
      });
      await db.annotations.update(value.id, { effective: { ...value, note } });
      await leases.run(async (guard) => {
        const original = await local.prepare(guard);
        expect(syncRequestBytes(original.request)).toBe(SYNC_REQUEST_MAX_BYTES);
        const frozen = JSON.stringify(original.request.mutations[0]);
        if (delivered) await network.sync(original.request, guard.signal);
        while (fixture.repository.metadata().serverHeadSeq < 11)
          await fixture.send([
            progressMutation(fixture.book, fixture.repository.metadata().serverHeadSeq / 100),
          ]);
        await library.installBootstrap(
          fixture.repository.bootstrap(),
          await library.context(),
          guard.assert,
        );
        await new LocalAnnotationService(db).patch(value.id, { note: '缩短后的下一次编辑' });
        const retry = await local.prepare(guard);
        expect(retry.request.mutations).toHaveLength(1);
        expect(JSON.stringify(retry.request.mutations[0]) === frozen).toBe(true);
        expect(retry.request.lastServerSeq).toBe(9);
        expect(syncRequestBytes(retry.request)).toBe(SYNC_REQUEST_MAX_BYTES);
        const response = await network.sync(retry.request, guard.signal);
        expect(response.mutationResults[0]?.duplicate).toBe(delivered);
        // A valid overlapping pull page may end before the cursor already stored on this device.
        await local.apply(
          retry,
          {
            ...response,
            changes: response.changes.slice(0, 1),
            nextServerSeq: response.changes[0]!.seq,
            hasMore: true,
          },
          guard,
        );
        expect((await db.syncMeta.get('main'))?.lastServerSeq).toBe(11);
        await exchange(guard);
        expect(await db.mutations.count()).toBe(0);
        expect((await db.annotations.get(value.id))?.effective?.note).toBe('缩短后的下一次编辑');
        expect(
          fixture.repository.bootstrap().annotations.find((row) => row.id === value.id)?.note,
        ).toBe('缩短后的下一次编辑');
      });
    },
  );
  it.each(['create', 'patch'] as const)(
    'isolates a legacy oversized %s while syncing progress, pulls and reading time, then resumes a shortened note',
    async (operation) => {
      const value = await legacyOversizedNote(operation);
      await commitProgress(0.6);
      await db.readingTime.add({
        id: crypto.randomUUID(),
        bookId: fixture.book.id,
        startedAt: Date.now(),
        durationMs: 10_000,
      });
      const send = vi.fn(network.sync);
      const readingTime = vi.fn<NonNullable<SyncTransport['readingTime']>>(async (request) => {
        const response = await fixture.json('/reading-time/sync', request);
        return (await response.json()).data;
      });
      const { service, callbacks } = client(db, { ...network, sync: send, readingTime });
      await service.connect();
      expect(send.mock.calls.length).toBeLessThanOrEqual(2);
      expect(readingTime).toHaveBeenCalledTimes(1);
      expect(fixture.repository.bootstrap().readingStates[0]?.progress).toBe(0.6);
      expect((await db.annotations.get(value.id))?.effective?.note).toBe(value.note);
      expect(await db.mutations.count()).toBe(1);
      expect(
        (await new NotebookRepository(db).view()).entries.find((row) => row.value.id === value.id)
          ?.syncIssue,
      ).toContain('内容过长');
      expect(callbacks.failed).not.toHaveBeenCalled();
      expect(callbacks.status).toHaveBeenLastCalledWith(
        'idle',
        expect.stringContaining('内容过长'),
      );
      await new LocalAnnotationService(db).patch(value.id, { note: '已缩短，可以正常同步' });
      await service.flush();
      expect(await db.mutations.count()).toBe(0);
      expect(
        fixture.repository.bootstrap().annotations.find((row) => row.id === value.id)?.note,
      ).toBe('已缩短，可以正常同步');
      expect(callbacks.status).toHaveBeenLastCalledWith('idle', null);
    },
  );
  it('allows explicit deletion of a never-sent oversized create without keeping an orphaned queue item', async () => {
    const value = await legacyOversizedNote('create');
    const { service, callbacks } = client();
    service.start();
    await service.connect();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await new LocalAnnotationService(db).delete(value.id);
    expect(await db.mutations.count()).toBe(0);
    expect(await db.annotations.get(value.id)).toBeUndefined();
    await vi.waitFor(() => expect(callbacks.status).toHaveBeenLastCalledWith('idle', null), {
      timeout: 2000,
    });
  });
  it.each(['create', 'patch'] as const)(
    'retains an isolated %s after remote book deletion until the user explicitly discards it',
    async (operation) => {
      const value = await legacyOversizedNote(operation);
      const { service } = client();
      await service.connect();
      const response = await fixture.json(
        '/books/' + fixture.book.id,
        { baseRevision: fixture.book.revision },
        'DELETE',
      );
      expect(response.ok).toBe(true);
      await service.flush();
      expect((await db.annotations.get(value.id))?.effective?.note?.length).toBe(750_000);
      expect(
        (await new NotebookRepository(db).view()).entries.find((row) => row.value.id === value.id)
          ?.syncIssue,
      ).toContain('书籍已移除');
      const exported = JSON.parse(await new LocalLibraryRepository(db).exportRecords());
      expect(
        exported.data.mutations.find((row: { entityId: string }) => row.entityId === value.id)
          .desired.value.note.length,
      ).toBe(750_000);
      await new LocalAnnotationService(db).delete(value.id);
      expect(await db.mutations.count()).toBe(0);
      const library = new LocalLibraryRepository(db);
      await library.installBootstrap(fixture.repository.bootstrap(), await library.context());
      await service.flush();
      expect(
        (await new NotebookRepository(db).view()).entries.some(
          (row) => row.value.id === value.id && row.value.deletedAt === null,
        ),
      ).toBe(false);
    },
  );
  it('keeps an isolated patch after the remote annotation is deleted, and refuses an edit that would drop that local content', async () => {
    const value = await legacyOversizedNote('patch');
    const { service } = client();
    await service.connect();
    await fixture.send([deleteNote(value)]);
    await service.flush();
    expect((await db.annotations.get(value.id))?.effective?.note?.length).toBe(750_000);
    await expect(new LocalAnnotationService(db).patch(value.id, { note: '缩短' })).rejects.toThrow(
      '已删除',
    );
    expect((await db.annotations.get(value.id))?.effective?.note?.length).toBe(750_000);
    await new LocalAnnotationService(db).delete(value.id);
    expect(await db.mutations.count()).toBe(0);
    expect((await db.annotations.get(value.id))?.effective?.deletedAt).not.toBeNull();
  });
  it('automatically retries a lost response with the same frozen request', async () => {
    await commitProgress(0.4);
    let lost = false;
    const send = vi.fn<SyncTransport['sync']>(async (request, signal) => {
      const response = await network.sync(request, signal);
      if (!lost) {
        lost = true;
        throw new ConnectionError();
      }
      return response;
    });
    const { service, callbacks } = client(db, { ...network, sync: send });
    await expect(service.connect()).rejects.toBeInstanceOf(ConnectionError);
    expect((await db.mutations.toArray())[0]?.status).toBe('inflight');
    await vi.waitFor(() => expect(callbacks.connected).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(await db.mutations.count()).toBe(0);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]?.[0].mutations).toEqual(send.mock.calls[0]?.[0].mutations);
    expect(fixture.repository.bootstrap().readingStates[0]?.revision).toBe(1);
  });
  it('pauses after expired authentication and resumes the original request after login', async () => {
    await commitProgress(0.4);
    const send = vi
      .fn(network.sync)
      .mockRejectedValueOnce(new ApiError('请登录', 'AUTH_REQUIRED', 401, null, null));
    const { service } = client(db, { ...network, sync: send });
    await expect(service.connect()).rejects.toThrow('请登录');
    const frozen = (await db.mutations.toArray())[0]?.frozen;
    await service.flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(await db.mutations.count()).toBe(1);
    await service.connect();
    expect(send.mock.calls[1]?.[0].mutations[0]).toEqual(frozen);
    expect(await db.mutations.count()).toBe(0);
  });
  it('debounces the last annotation edit while sending sustained editing within three seconds', async () => {
    const value = await note();
    const sent: string[] = [];
    const { service } = client(db, {
      ...network,
      sync: async (request, signal) => {
        for (const mutation of request.mutations)
          if (mutation.entityType === 'annotation') sent.push(mutation.mutationId);
        return network.sync(request, signal);
      },
    });
    await service.connect();
    service.start();
    const annotations = new LocalAnnotationService(db);
    const tick = () => new Promise((resolve) => setTimeout(resolve, 400));
    for (let index = 0; index < 3; index++) {
      await annotations.patch(value.id, { note: `短时连续编辑 ${index}` });
      await tick();
    }
    expect(sent).toHaveLength(0);
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 1500 });
    await service.flush();
    expect(fixture.repository.bootstrap().annotations[0]?.note).toBe('短时连续编辑 2');
    sent.length = 0;
    for (let index = 0; index < 9; index++) {
      await annotations.patch(value.id, { note: `持续编辑 ${index}` });
      await tick();
    }
    expect(sent.length).toBeGreaterThan(0);
    await service.flush();
    expect(fixture.repository.bootstrap().annotations[0]?.note).toBe('持续编辑 8');
  });
});

describe('protocol upgrade reconnection', () => {
  async function records() {
    return JSON.parse(await new LocalLibraryRepository(db).exportRecords()).data;
  }
  async function interruptedUpgrade() {
    await commitProgress(0.4);
    const { service } = client(db, {
      ...network,
      sync: async () => {
        await commitProgress(0.75);
        throw new ApiError('请更新应用', 'SYNC_PROTOCOL_UNSUPPORTED', 409, null, null);
      },
    });
    await expect(service.connect()).rejects.toThrow('请更新应用');
    service.stop();
    expect((await db.syncMeta.get('main'))?.mode).toBe('upgrade_required');
    const name = db.name;
    db.close();
    db = await database(name);
    const intents = await db.mutations.toArray();
    expect(intents.map((intent) => intent.status).sort()).toEqual(['inflight', 'queued']);
    return {
      before: await records(),
      intents,
      inflight: intents.find((intent) => intent.status === 'inflight')!,
      queued: intents.find((intent) => intent.status === 'queued')!,
    };
  }

  it('renegotiates after reopening and preserves both the frozen request and its queued successor', async () => {
    const { intents, inflight, queued } = await interruptedUpgrade();
    const bootstrap = vi.fn(network.bootstrap);
    const send = vi.fn<SyncTransport['sync']>(async (request, signal) => {
      if (send.mock.calls.length === 1) {
        expect(bootstrap).toHaveBeenCalledTimes(1);
        expect(await db.mutations.toArray()).toEqual(intents);
        expect((await db.readingStates.get(fixture.book.id))?.effective?.progress).toBe(0.75);
      }
      return network.sync(request, signal);
    });
    const { service } = client(db, { ...network, bootstrap, sync: send });
    await service.connect();
    expect(bootstrap).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]?.[0].mutations).toEqual([inflight.frozen]);
    expect(send.mock.calls[1]?.[0].mutations[0]).toMatchObject({
      mutationId: queued.id,
      payload: { progress: 0.75 },
    });
    expect(await db.mutations.count()).toBe(0);
    expect((await db.syncMeta.get('main'))?.mode).toBe('ready');
    expect(fixture.repository.bootstrap().readingStates[0]?.progress).toBe(0.75);
    await expect(commitProgress(0.8)).resolves.toBeUndefined();
  });

  it.each(['unsupported protocol', 'changed epoch', 'older cursor', 'offline'] as const)(
    'preserves local work without sending when negotiation returns %s',
    async (failure) => {
      const { before } = await interruptedUpgrade();
      const bootstrap = vi.fn(async () => {
        if (failure === 'offline') throw new ConnectionError();
        const snapshot = fixture.repository.bootstrap();
        if (failure === 'unsupported protocol')
          return { ...snapshot, protocolVersion: 2 } as unknown as BootstrapResponse;
        if (failure === 'changed epoch') return { ...snapshot, syncEpoch: crypto.randomUUID() };
        if (failure === 'older cursor') return { ...snapshot, serverHeadSeq: 0 };
        return snapshot;
      });
      const send = vi.fn(network.sync);
      const { service, callbacks } = client(db, { ...network, bootstrap, sync: send });
      await expect(service.connect()).rejects.toThrow();
      if (failure === 'older cursor') {
        expect(callbacks.failed).toHaveBeenCalledTimes(1);
        expect(callbacks.status).toHaveBeenLastCalledWith(
          'error',
          expect.stringContaining('已暂停同步'),
        );
        await service.flush();
        await new Promise((resolve) => setTimeout(resolve, 2250));
      }
      service.stop();
      expect(bootstrap).toHaveBeenCalledTimes(1);
      expect(send).not.toHaveBeenCalled();
      expect(callbacks.connected).not.toHaveBeenCalled();
      expect(await records()).toEqual(before);
    },
  );

  it('keeps the upgrade pause while uncommitted editor work prevents snapshot installation', async () => {
    const { before } = await interruptedUpgrade();
    const bootstrap = vi.fn(network.bootstrap);
    const send = vi.fn(network.sync);
    const { service, callbacks } = client(db, { ...network, bootstrap, sync: send });
    callbacks.canBootstrap = () => false;
    await expect(service.connect()).rejects.toThrow('尚未落盘');
    service.stop();
    expect(bootstrap).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    expect(await records()).toEqual(before);
  });

  it.each(['pause', 'inactive', 'logout', 'generation change', 'lease takeover'] as const)(
    'does not install or send a negotiation response after %s',
    async (invalidation) => {
      const { before } = await interruptedUpgrade();
      let expected = before;
      const bootstrap = vi.fn(async () => {
        if (invalidation === 'pause') service.pause();
        else if (invalidation === 'inactive') callbacks.canSend = () => false;
        else if (invalidation === 'logout')
          await db.syncMeta.update('main', { pendingLogout: true });
        else if (invalidation === 'generation change') {
          const meta = (await db.syncMeta.get('main'))!;
          await db.syncMeta.update('main', { generation: meta.generation + 1 });
        } else {
          const lease = (await db.syncLease.get('main'))!;
          await db.syncLease.put({
            ...lease,
            generation: lease.generation + 1,
            ownerId: crypto.randomUUID(),
          });
        }
        expected = await records();
        return fixture.repository.bootstrap();
      });
      const send = vi.fn(network.sync);
      const { service, callbacks } = client(db, { ...network, bootstrap, sync: send });
      await service.connect().catch(() => {});
      service.stop();
      expect(bootstrap).toHaveBeenCalledTimes(1);
      expect(send).not.toHaveBeenCalled();
      expect(callbacks.connected).not.toHaveBeenCalled();
      expect(await records()).toEqual(expected);
    },
  );

  it('requires a fresh negotiation if the client pauses and reconnects during the first request', async () => {
    const { before, inflight } = await interruptedUpgrade();
    let reconnect: Promise<void> | undefined;
    const bootstrap = vi.fn(async () => {
      if (bootstrap.mock.calls.length === 1) {
        service.pause();
        reconnect = service.connect();
      } else expect(await records()).toEqual(before);
      return fixture.repository.bootstrap();
    });
    const send = vi.fn(network.sync);
    const { service } = client(db, { ...network, bootstrap, sync: send });
    await service.connect();
    await reconnect;
    expect(bootstrap).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]?.[0].mutations).toEqual([inflight.frozen]);
    expect(await db.mutations.count()).toBe(0);
  });

  it('rolls back snapshot installation if activity changes before its transaction commits', async () => {
    const { before } = await interruptedUpgrade();
    const bootstrap = vi.fn(network.bootstrap);
    const send = vi.fn(network.sync);
    const { service } = client(db, { ...network, bootstrap, sync: send });
    const pauseBeforeCommit = (changes: unknown) => {
      if (changes && typeof changes === 'object' && 'mode' in changes && changes.mode === 'ready')
        service.pause();
    };
    db.syncMeta.hook('updating', pauseBeforeCommit);
    try {
      await service.connect().catch(() => {});
    } finally {
      db.syncMeta.hook('updating').unsubscribe(pauseBeforeCommit);
      service.stop();
    }
    expect(bootstrap).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    expect(await records()).toEqual(before);
  });
});

describe('atomic client outbox and authoritative merge', () => {
  it('freezes before sending and retries the identical mutation after a response loss and database reopen', async () => {
    await commitProgress(0.4);
    let original: unknown;
    await leases.run(async (guard) => {
      const batch = await local.prepare(guard);
      original = batch.request.mutations;
      await network.sync(batch.request, guard.signal); // The server committed, but the ACK never reached IDB.
    });
    const name = db.name;
    db.close();
    db = await database(name);
    local = new LocalSyncRepository(db);
    leases = new SyncLeaseManager(db);
    await leases.run(async (guard) => {
      const batch = await local.prepare(guard);
      expect(batch.request.mutations).toEqual(original);
      const response = await network.sync(batch.request, guard.signal);
      expect(response.mutationResults[0]?.duplicate).toBe(true);
      await local.apply(batch, response, guard);
    });
    expect(await db.mutations.count()).toBe(0);
    expect((await db.readingStates.get(fixture.book.id))?.canonical?.revision).toBe(1);
  });
  it('keeps edits made during a request and sends them after the original ACK', async () => {
    const value = await note();
    const annotations = new LocalAnnotationService(db);
    await annotations.patch(value.id, { note: '第一份输入' });
    await leases.run(async (guard) => {
      const first = await local.prepare(guard);
      await annotations.patch(value.id, { note: '继续输入，仍保留' });
      await fixture.send([patchNote(value, { color: '#abcdef' })], { deviceId: fixture.deviceB });
      await local.apply(first, await network.sync(first.request, guard.signal), guard);
      expect((await db.annotations.get(value.id))?.effective).toMatchObject({
        note: '继续输入，仍保留',
        color: '#abcdef',
      });
      expect((await db.mutations.toArray())[0]).toMatchObject({
        status: 'queued',
        dependsOnMutationId: null,
        baseRevision: 3,
      });
      await exchange(guard);
    });
    expect(fixture.repository.bootstrap().annotations[0]).toMatchObject({
      note: '继续输入，仍保留',
      color: '#abcdef',
      revision: 4,
    });
  });
  it('applies the latest receipt snapshot without overwriting a newer unsent edit', async () => {
    const value = await note();
    const annotations = new LocalAnnotationService(db);
    await annotations.patch(value.id, { note: '在途文字' });
    await leases.run(async (guard) => {
      const first = await local.prepare(guard);
      await network.sync(first.request, guard.signal);
      await annotations.patch(value.id, { note: '后续文字必须保留' });
      const canonical = fixture.repository.bootstrap().annotations[0]!;
      await fixture.send([patchNote(canonical, { note: '另一设备随后保存的文字' })]);
      const duplicate = await network.sync(first.request, guard.signal);
      expect(duplicate.mutationResults[0]).toMatchObject({ status: 'applied', duplicate: true });
      await local.apply(first, duplicate, guard);
      expect((await db.annotations.get(value.id))?.canonical?.note).toBe('另一设备随后保存的文字');
      expect((await db.annotations.get(value.id))?.effective?.note).toBe('后续文字必须保留');
      expect((await db.mutations.toArray())[0]).toMatchObject({
        status: 'queued',
        dependsOnMutationId: null,
      });
      await exchange(guard);
    });
    expect(await db.mutations.count()).toBe(0);
    expect(fixture.repository.bootstrap().annotations[0]?.note).toBe('后续文字必须保留');
    expect(await db.localRecoveries.count()).toBe(0);
    expect(await db.recoveryItems.count()).toBe(0);
  });
  it('accepts an authoritative ACK even when its change page is empty', async () => {
    const value = await note();
    await new LocalAnnotationService(db).patch(value.id, { note: '第一份本机想法' });
    await leases.run(async (guard) => {
      const batch = await local.prepare(guard);
      const response = await network.sync(batch.request, guard.signal);
      response.changes = [];
      response.nextServerSeq = batch.request.lastServerSeq;
      response.hasMore = false;
      await local.apply(batch, response, guard);
      expect((await db.annotations.get(value.id))?.canonical?.note).toBe('第一份本机想法');
      expect(await db.mutations.count()).toBe(0);
      await exchange(guard);
    });
    expect((await db.syncMeta.get('main'))?.lastServerSeq).toBe(
      fixture.repository.metadata().serverHeadSeq,
    );
  });
  it('keeps the cursor on the consumed page and ignores older snapshots after a newer receipt', async () => {
    for (let index = 0; index < 3; index++) await fixture.send([createNote(newNote(fixture.book))]);
    await commitProgress(0.4);
    await leases.run(async (guard) => {
      const batch = await local.prepare(guard);
      batch.request.limit = 1;
      const response = await network.sync(batch.request, guard.signal);
      await local.apply(batch, response, guard);
      expect((await db.syncMeta.get('main'))?.lastServerSeq).toBe(2);
      expect((await db.readingStates.get(fixture.book.id))?.canonical?.progress).toBe(0.4);
      while ((await db.syncMeta.get('main'))!.lastServerSeq < response.serverHeadSeq)
        await exchange(guard);
    });
    expect(await db.annotations.count()).toBe(3);
    expect((await db.readingStates.get(fixture.book.id))?.canonical?.progress).toBe(0.4);
  });
  it('rolls back ACK, effective records and cursor if the final IDB write fails', async () => {
    await commitProgress(0.5);
    await leases.run(async (guard) => {
      const batch = await local.prepare(guard);
      const response = await network.sync(batch.request, guard.signal);
      const before = await db.syncMeta.get('main');
      vi.spyOn(db.syncMeta, 'put').mockRejectedValueOnce(
        new DOMException('Storage exhausted', 'QuotaExceededError'),
      );
      await expect(local.apply(batch, response, guard)).rejects.toThrow('Storage exhausted');
      expect(await db.syncMeta.get('main')).toEqual(before);
      expect((await db.mutations.toArray())[0]?.frozen).toEqual(batch.request.mutations[0]);
      expect((await db.readingStates.get(fixture.book.id))?.canonical).toBeNull();
      await local.apply(batch, response, guard);
      expect(await db.mutations.count()).toBe(0);
    });
  });
  it('rejects same-revision contradictions and unrelated receipts without clearing the outbox', async () => {
    const value = await note();
    await new LocalAnnotationService(db).patch(value.id, { note: '本机修改' });
    await leases.run(async (guard) => {
      const batch = await local.prepare(guard);
      const response = await network.sync(batch.request, guard.signal);
      const malformed = structuredClone(response);
      malformed.mutationResults[0]!.mutationId = crypto.randomUUID();
      await expect(local.apply(batch, malformed, guard)).rejects.toThrow('不匹配');
      const original = (await db.annotations.get(value.id))!.canonical!;
      const conflict = structuredClone(response);
      conflict.changes = [];
      conflict.nextServerSeq = batch.request.lastServerSeq;
      conflict.mutationResults[0]!.authoritative = { ...original, note: '相同版本中的错误值' };
      await expect(local.apply(batch, conflict, guard)).rejects.toThrow('版本相同');
      expect(await db.mutations.count()).toBe(1);
    });
  });
  it('leaves unacknowledged mutations inflight and retains isolated legacy UTF-8 content', async () => {
    await commitProgress(0.5);
    await leases.run(async (guard) => {
      const batch = await local.prepare(guard);
      const empty: SyncResponse = {
        protocolVersion: 1,
        syncEpoch: fixture.epoch,
        mutationResults: [],
        changes: [],
        nextServerSeq: batch.request.lastServerSeq,
        serverHeadSeq: batch.request.lastServerSeq,
        hasMore: false,
      };
      await local.apply(batch, empty, guard);
      expect((await db.mutations.toArray())[0]?.status).toBe('inflight');
      await exchange(guard);
    });
    const value = await legacyOversizedNote('patch');
    await leases.run(async (guard) => {
      const batch = await local.prepare(guard);
      expect(batch.request.mutations).toEqual([]);
    });
    expect((await db.mutations.toArray())[0]).toMatchObject({
      status: 'queued',
      desired: { value: { note: value.note } },
      syncIssue: { code: 'payload_too_large' },
    });
    expect((await db.annotations.get(value.id))?.effective?.note).toBe(value.note);
    expect(await db.localRecoveries.count()).toBe(0);
  });
});

describe('tab coordination and history safety', () => {
  it('waits for the durable lease without Web Locks instead of returning before synchronization', async () => {
    vi.stubGlobal('navigator', {});
    const second = await database(db.name);
    const other = new SyncLeaseManager(second);
    let release!: () => void;
    let entered!: () => void;
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = leases.run(async () => {
      entered();
      await held;
    });
    await ready;
    let sends = 0;
    const waiting = other.run(async (guard) => {
      await guard.assert();
      sends++;
    }, true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const sendsWhileHeld = sends;
    release();
    await Promise.all([first, waiting]);
    expect(sendsWhileHeld).toBe(0);
    expect(sends).toBe(1);
  });
  it('coordinates two database connections and fences a late response after lease takeover', async () => {
    const second = await database(db.name);
    const other = new SyncLeaseManager(second);
    await commitProgress(0.4);
    await leases.run(async (guard) => {
      expect(await other.run(async () => 'should not send')).toBeUndefined();
      const batch = await local.prepare(guard);
      const response = await network.sync(batch.request, guard.signal);
      await second.syncLease.update('main', {
        generation: guard.token.generation + 1,
        ownerId: 'new-owner',
        expiresAt: Date.now() + 15_000,
      });
      await expect(local.apply(batch, response, guard)).rejects.toThrow();
      expect(await db.mutations.count()).toBe(1);
    });
    await second.syncLease.update('main', { expiresAt: 0 });
    await other.run(async (guard) => {
      await exchange(guard, new LocalSyncRepository(second));
    });
    expect(await db.mutations.count()).toBe(0);
  });
  it('invalidates a lease on a wall-clock jump without changing business versions', async () => {
    await leases.run(async (guard) => {
      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now - 86_400_000);
      await expect(guard.assert()).rejects.toThrow();
      vi.restoreAllMocks();
    });
    expect(fixture.repository.bootstrap().readingStates).toEqual([]);
  });
  it('pauses on an epoch change without replacing or archiving local records', async () => {
    const { service, callbacks } = client();
    await commitProgress(0.4);
    await service.connect();
    await commitProgress(0.75);
    const before = await db.readingStates.toArray();
    const queued = (await db.mutations.toArray())[0]!;
    const meta = await db.syncMeta.get('main');
    const nextEpoch = crypto.randomUUID();
    fixture.db.orm.update(schema.syncMetadata).set({ syncEpoch: nextEpoch }).run();
    await expect(service.flush()).rejects.toThrow('书库历史已变化');
    expect(await db.syncMeta.get('main')).toEqual(meta);
    expect(await db.readingStates.toArray()).toEqual(before);
    expect((await db.mutations.get(queued.id))?.desired).toEqual(queued.desired);
    expect(await db.localRecoveries.count()).toBe(0);
    expect(await db.reconciliationSnapshots.count()).toBe(0);
    expect(callbacks.status).toHaveBeenLastCalledWith(
      'error',
      expect.stringContaining('已暂停同步'),
    );
    const calls = callbacks.status.mock.calls.length;
    await service.flush();
    expect(callbacks.status).toHaveBeenCalledTimes(calls);
    fixture.db.orm.update(schema.syncMetadata).set({ syncEpoch: fixture.epoch }).run();
    await service.connect();
    expect(await db.mutations.count()).toBe(0);
    expect(fixture.repository.bootstrap().readingStates[0]?.progress).toBe(0.75);
  });
  it('pauses on an invalid cursor and leaves the frozen request retryable', async () => {
    const transport = { ...network, sync: vi.fn(network.sync) };
    const { service } = client(db, transport);
    await service.connect();
    await commitProgress(0.4);
    const before = await db.readingStates.toArray();
    transport.sync.mockRejectedValueOnce(
      new ApiError('invalid cursor', 'SYNC_CURSOR_INVALID', 409, null, null),
    );
    await expect(service.flush()).rejects.toThrow('已暂停同步');
    const frozen = (await db.mutations.toArray())[0]!.frozen;
    expect(frozen?.entityId).toBe(fixture.book.id);
    expect(await db.readingStates.toArray()).toEqual(before);
    const calls = transport.sync.mock.calls.length;
    await service.flush();
    expect(transport.sync).toHaveBeenCalledTimes(calls);
    await service.connect();
    expect(transport.sync.mock.calls.at(-1)?.[0].mutations[0]).toEqual(frozen);
    expect(await db.mutations.count()).toBe(0);
  });
  it('keeps unsubmitted editor drafts local while synchronizing saved annotations', async () => {
    const value = await note();
    const annotations = new LocalAnnotationService(db);
    const draftId = crypto.randomUUID();
    await annotations.saveEditorDraft(
      draftId,
      {
        entityType: 'annotation',
        operation: 'patch',
        value: { ...value, note: '未提交的草稿' },
        patch: { note: '未提交的草稿' },
      },
      { syncEpoch: fixture.epoch, bookSha256: fixture.book.sha256 },
      value,
    );
    const before = await db.localRecoveries.get(draftId);
    const { service } = client();
    await service.connect();
    expect(await db.localRecoveries.get(draftId)).toEqual(before);
    expect(fixture.repository.bootstrap().annotations[0]?.note).toBe(value.note);
    expect(fixture.repository.bootstrap().recoveryItems).toEqual([]);
    expect(await db.mutations.count()).toBe(0);
    expect((await new LocalLibraryRepository(db).deviceSummary()).drafts).toBe(1);
  });
  it('preserves auth failures and fences a response that arrives after logout', async () => {
    await commitProgress(0.4);
    await leases.run(async (guard) => {
      const batch = await local.prepare(guard);
      const response = await network.sync(batch.request, guard.signal);
      await db.syncMeta.update('main', {
        pendingLogout: true,
        generation: batch.context.generation + 1,
      });
      await expect(local.apply(batch, response, guard)).rejects.toThrow();
      expect(await db.mutations.count()).toBe(1);
    });
  });
});
