import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import * as schema from '../../apps/server/src/db/schema';
import {
  syncFixture,
  type SyncFixture,
  progressMutation,
  newNote,
  createNote,
  patchNote,
  deleteNote,
} from '../helpers/sync';

let fixture: SyncFixture;
beforeEach(async () => {
  fixture = await syncFixture();
});
afterEach(async () => {
  await fixture?.dispose();
});
const count = (table: string) =>
  (fixture.db.sqlite.prepare('SELECT COUNT(*) AS n FROM ' + table).get() as { n: number }).n;
async function annotation() {
  const value = newNote(fixture.book);
  await fixture.send([createNote(value)]);
  return fixture.repository.bootstrap().annotations[0]!;
}

describe('M7 single-user synchronization with real SQLite', () => {
  it('exchanges Android-only progress by hash and shares matching Web book positions', async () => {
    const newer = {
      ...progressMutation(fixture.book, 0.7).payload,
      originDeviceId: fixture.deviceA,
      finishedAt: null,
      clientUpdatedAt: 200,
    };
    const older = { ...newer, progress: 0.1, clientUpdatedAt: 100 };
    const send = async (
      sha256: string,
      position: (Omit<typeof newer, 'finishedAt'> & { finishedAt: number | null }) | null,
    ) => {
      const response = await fixture.json('/progress', { sha256, position });
      expect(response.status).toBe(200);
      return (await response.json()).data;
    };
    for (const hash of ['a'.repeat(64), fixture.book.sha256]) {
      expect(await send(hash, null)).toBeNull();
      expect(await send(hash, newer)).toEqual(newer);
      expect(await send(hash, older)).toEqual(newer);
      expect(await send(hash, null)).toEqual(newer);
    }
    const mobileOnly = 'a'.repeat(64);
    await send(mobileOnly, { ...newer, clientUpdatedAt: 201, finishedAt: 201 });
    expect(await send(mobileOnly, { ...older, clientUpdatedAt: 202 })).toMatchObject({
      progress: 0.1,
      finishedAt: 201,
    });
    expect(fixture.repository.bootstrap().readingStates[0]?.progress).toBe(0.7);
    await fixture.send([progressMutation(fixture.book, 0.25)]);
    expect(await send(fixture.book.sha256, older)).toMatchObject({ progress: 0.25 });
  });

  it('records only explicit completion and preserves its first date through rereading, retries and reimport', async () => {
    await fixture.send([progressMutation(fixture.book, 1)]);
    expect(fixture.repository.bootstrap().readingStates[0]).not.toHaveProperty('finishedAt');
    const finishedAt = Date.now() - 86400_000;
    const completion = progressMutation(fixture.book, 1);
    completion.payload.finishedAt = finishedAt;
    const result = await fixture.send([completion]);
    expect(result.mutationResults[0]).toMatchObject({
      status: 'applied',
      authoritative: { finishedAt, progress: 1 },
    });
    expect((await fixture.send([completion])).mutationResults[0]?.duplicate).toBe(true);
    await fixture.send([progressMutation(fixture.book, 0.2)], { deviceId: fixture.deviceB });
    expect(fixture.repository.bootstrap().readingStates[0]).toMatchObject({
      finishedAt,
      progress: 0.2,
    });
    const repeated = progressMutation(fixture.book, 1);
    repeated.payload.finishedAt = Date.now();
    await fixture.send([repeated], { deviceId: fixture.deviceB });
    expect(fixture.repository.bootstrap().readingStates[0]?.finishedAt).toBe(finishedAt);
    await fixture.json('/books/' + fixture.book.id, { baseRevision: 1 }, 'DELETE');
    await fixture.upload();
    expect(fixture.repository.bootstrap().readingStates[0]?.finishedAt).toBe(finishedAt);
  });

  it('accepts progress in server receipt order, including rereading and inaccurate device clocks', async () => {
    const first = progressMutation(fixture.book, 0.75);
    first.clientUpdatedAt = Date.now() + 86_400_000;
    await fixture.send([first]);
    const back = progressMutation(fixture.book, 0.2, 0);
    back.clientUpdatedAt = 1;
    const response = await fixture.send([back], { deviceId: fixture.deviceB });
    expect(response.mutationResults[0]).toMatchObject({
      status: 'applied',
      authoritative: { progress: 0.2, revision: 2, clientUpdatedAt: 1 },
      recovery: null,
    });
    expect(count('devices')).toBe(2);
    expect(count('recovery_items')).toBe(0);
  });

  it('applies the latest received text and style without conflicts or recovery copies', async () => {
    const original = await annotation();
    await fixture.send([patchNote(original, { note: '电脑上保存的想法', color: '#abcdef' })]);
    const response = await fixture.send(
      [patchNote(original, { note: '随后在手机修改的想法\n保留换行。', kind: 'wavy' })],
      { deviceId: fixture.deviceB },
    );
    expect(response.mutationResults[0]).toMatchObject({
      status: 'applied',
      authoritative: {
        note: '随后在手机修改的想法\n保留换行。',
        kind: 'wavy',
        color: '#abcdef',
        cfi: original.cfi,
        quoteExact: original.quoteExact,
        revision: 3,
      },
      recovery: null,
    });
    expect(count('recovery_items')).toBe(0);
    expect(response.changes.some((change) => change.entityType === 'recovery')).toBe(false);
  });

  it('deletes the latest note regardless of a stale base and never resurrects a tombstone with a patch', async () => {
    const original = await annotation();
    await fixture.send([patchNote(original, { note: '删除前的修改' })]);
    const deletion = await fixture.send([deleteNote(original)]);
    expect(deletion.mutationResults[0]?.status).toBe('applied');
    const response = await fixture.send([patchNote(original, { note: '已删除的笔记' })]);
    expect(response.mutationResults[0]).toMatchObject({
      status: 'rejected',
      reason: 'ANNOTATION_DELETED',
      recovery: null,
    });
    expect(fixture.repository.bootstrap().annotations[0]?.deletedAt).not.toBeNull();
    expect((await fixture.send([deleteNote(original)])).mutationResults[0]?.status).toBe('noop');
    expect(count('recovery_items')).toBe(0);
  });

  it('replays lost-response receipts with current state and rejects mutation ID reuse', async () => {
    const mutation = progressMutation(fixture.book, 0.3);
    await fixture.send([mutation]);
    const latest = await fixture.send([progressMutation(fixture.book, 0.8, 1)]);
    const duplicate = await fixture.send([mutation], { lastServerSeq: latest.serverHeadSeq });
    expect(duplicate.changes).toEqual([]);
    expect(duplicate.mutationResults[0]).toMatchObject({
      status: 'applied',
      duplicate: true,
      appliedRevision: 1,
      authoritative: { revision: 2, progress: 0.8 },
    });
    const changed = { ...progressMutation(fixture.book, 0.1), mutationId: mutation.mutationId };
    expect((await fixture.send([changed])).mutationResults[0]?.reason).toBe('MUTATION_ID_REUSE');
    expect(
      (await fixture.send([mutation], { deviceId: fixture.deviceB })).mutationResults[0]?.reason,
    ).toBe('MUTATION_ID_REUSE');
    expect(count('sync_mutations')).toBe(2);
    expect(fixture.repository.bootstrap().readingStates[0]?.progress).toBe(0.8);
  });

  it('records no-op receipts without creating extra changes or revisions', async () => {
    const original = await annotation();
    const before = count('sync_changes');
    const mutation = patchNote(original, { note: original.note });
    expect((await fixture.send([mutation])).mutationResults[0]).toMatchObject({
      status: 'noop',
      appliedRevision: 1,
      resultSeq: null,
    });
    expect((await fixture.send([mutation])).mutationResults[0]?.duplicate).toBe(true);
    expect(count('sync_changes')).toBe(before);
    expect(fixture.repository.bootstrap().annotations[0]?.revision).toBe(1);
  });

  it('rejects annotation identity and anchor changes without overwriting the original', async () => {
    const original = await annotation();
    const wrongBook = { ...patchNote(original, { note: 'bad' }), bookId: randomUUID() };
    expect((await fixture.send([wrongBook])).mutationResults[0]?.reason).toBe(
      'SYNC_INVALID_MUTATION',
    );
    const changedAnchor = {
      ...patchNote(original, { note: 'bad' }),
      payload: { note: 'bad', quoteExact: '伪造原始摘录', cfi: 'epubcfi(/6/4)' },
    };
    expect(
      (await fixture.json('/sync', { ...fixture.request(), mutations: [changedAnchor] })).status,
    ).toBe(400);
    expect(fixture.repository.bootstrap().annotations[0]).toEqual(original);
  });

  it('rejects invalid envelopes, duplicate entities and oversized UTF-8 requests before writing', async () => {
    const duplicateEntities = fixture.request([
      progressMutation(fixture.book, 0.1),
      progressMutation(fixture.book, 0.2),
    ]);
    expect((await fixture.json('/sync', duplicateEntities)).status).toBe(400);
    expect((await fixture.json('/sync', { ...fixture.request(), protocolVersion: 2 })).status).toBe(
      409,
    );
    expect((await fixture.json('/sync', { ...fixture.request(), unknown: true })).status).toBe(400);
    expect(
      (await fixture.json('/sync', { ...fixture.request(), padding: '文'.repeat(800_000) })).status,
    ).toBe(413);
    expect(
      (
        await fixture.json(
          '/sync',
          fixture.request([{ ...createNote(newNote(fixture.book)), baseRevision: 1 }]),
        )
      ).status,
    ).toBe(400);
    expect(count('devices')).toBe(0);
    expect(count('sync_mutations')).toBe(0);
  });

  it('rejects stale epochs and invalid cursors before registration or any mutation', async () => {
    for (const options of [{ syncEpoch: randomUUID() }, { lastServerSeq: 999 }])
      expect(
        (
          await fixture.json(
            '/sync',
            fixture.request([progressMutation(fixture.book, 0.1)], options),
          )
        ).status,
      ).toBe(409);
    expect(count('devices')).toBe(0);
    expect(count('sync_mutations')).toBe(0);
    const epoch = randomUUID();
    fixture.db.orm.update(schema.syncMetadata).set({ syncEpoch: epoch, epochStartSeq: 1 }).run();
    expect(
      (await fixture.json('/sync', fixture.request([], { syncEpoch: epoch, lastServerSeq: 0 })))
        .status,
    ).toBe(409);
  });

  it('rolls back entities, receipts, devices and changes when a later batch write fails', async () => {
    const note = newNote(fixture.book);
    const before = count('sync_changes');
    fixture.db.sqlite.exec(
      "CREATE TRIGGER fail_annotation BEFORE INSERT ON annotations BEGIN SELECT RAISE(ABORT, 'simulated power interruption'); END",
    );
    const response = await fixture.json(
      '/sync',
      fixture.request([progressMutation(fixture.book, 0.5), createNote(note)]),
    );
    expect(response.status).toBe(500);
    for (const table of [
      'reading_states',
      'annotations',
      'sync_mutations',
      'devices',
      'recovery_items',
    ])
      expect(count(table)).toBe(0);
    expect(count('sync_changes')).toBe(before);
    fixture.db.sqlite.exec('DROP TRIGGER fail_annotation');
    expect(
      (
        await fixture.send([progressMutation(fixture.book, 0.5), createNote(note)])
      ).mutationResults.every((result) => result.status === 'applied'),
    ).toBe(true);
    expect(fixture.db.sqlite.pragma('quick_check', { simple: true })).toBe('ok');
    expect(fixture.db.sqlite.pragma('foreign_key_check')).toEqual([]);
  });

  it('paginates without jumping to a receipt sequence or dropping unrelated changes', async () => {
    const notes = [newNote(fixture.book), newNote(fixture.book), newNote(fixture.book)];
    const result = await fixture.send(notes.map(createNote), { limit: 1 });
    expect(result.changes.map((change) => change.entityType)).toEqual(['book']);
    expect(result.nextServerSeq).toBe(1);
    expect(result.mutationResults[2]!.resultSeq).toBeGreaterThan(result.nextServerSeq);
    const ids: string[] = [];
    let cursor = result.nextServerSeq,
      more = result.hasMore;
    while (more) {
      const page = await fixture.send([], { limit: 1, lastServerSeq: cursor });
      ids.push(...page.changes.map((change) => change.entityId));
      cursor = page.nextServerSeq;
      more = page.hasMore;
    }
    expect(ids).toEqual(notes.map((note) => note.id));
    expect(cursor).toBe(result.serverHeadSeq);
  });

  it('retains child records through book deletion and reimport of the same EPUB', async () => {
    const original = await annotation();
    await fixture.send([progressMutation(fixture.book, 0.65), deleteNote(original)]);
    await fixture.json('/books/' + fixture.book.id, { baseRevision: 1 }, 'DELETE');
    const deleted = fixture.repository.bootstrap();
    expect(deleted.books[0]?.deletedAt).not.toBeNull();
    expect(deleted.annotations[0]?.deletedAt).not.toBeNull();
    const rejected = await fixture.send([patchNote(original, { note: '离线新文字' })]);
    expect(rejected.mutationResults[0]).toMatchObject({ reason: 'BOOK_DELETED', recovery: null });
    expect((await fixture.upload()).id).toBe(fixture.book.id);
    const page = await fixture.send([], {
      lastServerSeq: rejected.serverHeadSeq,
      deviceId: fixture.deviceB,
    });
    expect(page.changes.map((change) => [change.entityType, change.operation])).toEqual([
      ['book', 'upsert'],
      ['reading_state', 'upsert'],
      ['annotation', 'delete'],
    ]);
    expect(fixture.repository.bootstrap().readingStates[0]?.progress).toBe(0.65);
  });

  it('does not expose content recovery APIs', async () => {
    const id = randomUUID();
    expect((await fixture.app.request('/api/v1/recoveries')).status).toBe(404);
    expect((await fixture.app.request('/api/v1/recoveries/' + id)).status).toBe(404);
    expect((await fixture.json('/recoveries/import', {})).status).toBe(404);
    expect((await fixture.json('/recoveries/' + id, {}, 'PATCH')).status).toBe(404);
  });
});
