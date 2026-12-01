import { z } from 'zod';
import {
  EntityIdSchema,
  ReadingStateValueSchema,
  Sha256Schema,
  UnixMsSchema,
} from '@cubereader/shared';
import type { SyncRepository } from '../repositories/SyncRepository';

const Position = ReadingStateValueSchema.omit({ bookId: true }).extend({
  finishedAt: UnixMsSchema.nullable(),
  clientUpdatedAt: UnixMsSchema,
  originDeviceId: EntityIdSchema,
});
export const ProgressRequest = z.strictObject({
  sha256: Sha256Schema,
  position: Position.nullable(),
});
type Position = z.infer<typeof Position>;

// Use file identity even when the EPUB has only ever existed on phones.
export function exchangeProgress(repo: SyncRepository, request: z.infer<typeof ProgressRequest>) {
  return repo.transaction(() => {
    const { sha256, position } = request;
    const db = repo.db.sqlite;
    const row = db.prepare('SELECT position FROM mobile_progress WHERE sha256 = ?').get(sha256) as
      { position: string } | undefined;
    const saved = row ? Position.parse(JSON.parse(row.position)) : null;
    const book = repo.library.bySha(sha256);
    const web = book?.deletedAt === null ? repo.reading(book.id) : null;
    const webPosition =
      web &&
      Position.parse({
        cfi: web.cfi,
        chapterHref: web.chapterHref,
        sectionIndex: web.sectionIndex,
        progress: web.progress,
        finishedAt: web.finishedAt ?? null,
        clientUpdatedAt: web.clientUpdatedAt,
        originDeviceId: web.originDeviceId,
      });
    let latest = [webPosition, saved, position].reduce<Position | null>(
      (best, value) =>
        value &&
        (!best ||
          value.clientUpdatedAt > best.clientUpdatedAt ||
          (value.clientUpdatedAt === best.clientUpdatedAt &&
            value.originDeviceId > best.originDeviceId))
          ? value
          : best,
      null,
    );
    if (!latest) return null;
    const completed = [webPosition?.finishedAt, saved?.finishedAt, position?.finishedAt].filter(
      (date): date is number => date != null,
    );
    if (completed.length && latest.finishedAt !== Math.min(...completed))
      latest = { ...latest, finishedAt: Math.min(...completed) };
    if (book && book.deletedAt === null) {
      if (latest !== webPosition) {
        const { finishedAt, ...fields } = latest;
        repo.registerDevice(fields.originDeviceId, Date.now());
        repo.saveReading({
          ...fields,
          ...(finishedAt !== null ? { finishedAt } : {}),
          bookId: book.id,
          revision: (web?.revision ?? 0) + 1,
          serverUpdatedAt: Date.now(),
        });
      }
      if (saved) db.prepare('DELETE FROM mobile_progress WHERE sha256 = ?').run(sha256);
    } else if (latest !== saved) {
      db.prepare(
        'INSERT INTO mobile_progress (sha256, position) VALUES (?, ?) ON CONFLICT(sha256) DO UPDATE SET position = excluded.position',
      ).run(sha256, JSON.stringify(latest));
    }
    return latest;
  });
}
