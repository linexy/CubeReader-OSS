import { expect, it } from 'vitest';
import {
  ReadingClock,
  mergeReadingTime,
  totalReadingTime,
} from '../../apps/web/src/local/ReadingTime';

const wall = 1_700_000_000_000;
it('caps twenty minutes of visible inactivity at three minutes', () => {
  const clock = new ReadingClock(0, wall);
  let total = 0;
  for (let now = 10_000; now <= 1_200_000; now += 10_000)
    total += clock.flush(now, wall + now)?.durationMs ?? 0;
  expect(total).toBe(180_000);
});

it('keeps counting while reading actions renew the idle window', () => {
  const clock = new ReadingClock(0, wall);
  let total = 0;
  for (let now = 10_000; now <= 1_200_000; now += 10_000) {
    total += clock.flush(now, wall + now)?.durationMs ?? 0;
    if (now % 120_000 === 0) clock.activity(now);
  }
  expect(total).toBe(1_200_000);
});

it('clips the last heartbeat to the exact deadline and never backfills idle time', () => {
  const clock = new ReadingClock(0, wall);
  clock.activity(1250);
  for (let now = 10_000; now <= 180_000; now += 10_000) clock.flush(now, wall + now);
  expect(clock.flush(190_000, wall + 190_000)).toEqual({
    startedAt: wall + 180_000,
    durationMs: 1250,
  });
  expect(clock.flush(600_000, wall + 600_000)).toBeNull();
  clock.activity(600_000);
  expect(clock.flush(610_000, wall + 610_000)).toEqual({
    startedAt: wall + 600_000,
    durationMs: 10_000,
  });
});

it('discards suspended timer gaps and forward or backward clock jumps', () => {
  const clock = new ReadingClock(0, wall);
  expect(clock.flush(60_000, wall + 60_000)).toBeNull();
  expect(clock.flush(70_000, wall + 70_000)?.durationMs).toBe(10_000);
  expect(clock.flush(80_000, wall + 3_680_000)).toBeNull();
  expect(clock.flush(90_000, wall + 90_000)).toBeNull();
  expect(clock.flush(100_000, wall + 100_000)?.durationMs).toBe(10_000);
});

it('unions duplicate, contained, adjacent and partially overlapping device intervals', () => {
  const spans = [
    { startedAt: 15_000, durationMs: 10_000 },
    { startedAt: 0, durationMs: 10_000 },
    { startedAt: 0, durationMs: 10_000 },
    { startedAt: 2000, durationMs: 1000 },
    { startedAt: 10_000, durationMs: 10_000 },
    { startedAt: 30_000, durationMs: 10_000 },
  ];
  const original = structuredClone(spans);
  expect(mergeReadingTime(spans)).toEqual([
    { startedAt: 0, durationMs: 25_000 },
    { startedAt: 30_000, durationMs: 10_000 },
  ]);
  expect(totalReadingTime(spans)).toBe(35_000);
  expect(spans).toEqual(original);
});

it('clips intervals at period boundaries without dropping time that straddles midnight', () => {
  expect(mergeReadingTime([{ startedAt: 5000, durationMs: 20_000 }], 10_000, 20_000)).toEqual([
    { startedAt: 10_000, durationMs: 10_000 },
  ]);
  expect(totalReadingTime([])).toBe(0);
});
