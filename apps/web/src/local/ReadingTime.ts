import type { ReaderDatabase } from '../db/database';

export const READING_IDLE_MS = 3 * 60_000;
const MAX_SEGMENT_MS = 30_000;
export interface TimeSpan {
  startedAt: number;
  durationMs: number;
}

/** Elapsed time uses a monotonic clock; wall time only locates persisted intervals. */
export class ReadingClock {
  private last: number;
  private lastWall: number;
  private deadline: number;
  constructor(now: number, wall: number) {
    this.last = now;
    this.lastWall = wall;
    this.deadline = now + READING_IDLE_MS;
  }
  flush(now: number, wall: number): TimeSpan | null {
    const start = this.last;
    const elapsed = now - start;
    const wallElapsed = wall - this.lastWall;
    this.last = now;
    this.lastWall = wall;
    // Never backfill sleep, a suspended timer, or a discontinuous system clock.
    if (elapsed <= 0 || elapsed >= MAX_SEGMENT_MS || Math.abs(wallElapsed - elapsed) > 1000)
      return null;
    const end = Math.min(now, this.deadline);
    const durationMs = Math.round(end - start);
    if (durationMs < 1) return null;
    return { startedAt: Math.round(wall - (now - start)), durationMs };
  }
  activity(now: number): void {
    this.deadline = now + READING_IDLE_MS;
  }
}

/** Union, including overlaps from different devices/books. Original records stay immutable. */
export function mergeReadingTime(
  rows: readonly TimeSpan[],
  from = 0,
  until = Infinity,
): TimeSpan[] {
  const sorted = rows
    .map(({ startedAt, durationMs }) => ({
      start: Math.max(from, startedAt),
      end: Math.min(until, startedAt + durationMs),
    }))
    .filter(({ start, end }) => end > start)
    .sort((a, b) => a.start - b.start);
  const result: TimeSpan[] = [];
  for (const { start, end } of sorted) {
    const last = result.at(-1);
    if (last && start <= last.startedAt + last.durationMs)
      last.durationMs = Math.max(last.startedAt + last.durationMs, end) - last.startedAt;
    else result.push({ startedAt: start, durationMs: end - start });
  }
  return result;
}

export function totalReadingTime(rows: readonly TimeSpan[]): number {
  return mergeReadingTime(rows).reduce((sum, row) => sum + row.durationMs, 0);
}

/** IndexedDB serializes these transactions across tabs, including offline tabs. */
export async function recordReadingTime(db: ReaderDatabase, bookId: string, span: TimeSpan) {
  await db.transaction('rw', db.readingTime, async () => {
    const end = span.startedAt + span.durationMs;
    const existing = await db.readingTime
      .where('startedAt')
      .between(Math.max(0, span.startedAt - MAX_SEGMENT_MS), end, true, false)
      .filter((row) => row.bookId === bookId)
      .toArray();
    let start = span.startedAt;
    const uncovered: TimeSpan[] = [];
    for (const row of mergeReadingTime(existing, start, end)) {
      if (row.startedAt > start)
        uncovered.push({ startedAt: start, durationMs: row.startedAt - start });
      start = row.startedAt + row.durationMs;
    }
    if (start < end) uncovered.push({ startedAt: start, durationMs: end - start });
    for (const row of uncovered)
      await db.readingTime.add({ ...row, bookId, id: crypto.randomUUID() });
  });
}
