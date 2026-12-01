import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { database } from '../../app/services';
import { mergeReadingTime } from '../../local/ReadingTime';
export function durationLabel(ms: number) {
  const minutes = Math.floor(ms / 60_000);
  return minutes >= 60 ? `${Math.floor(minutes / 60)}小时${minutes % 60}分钟` : `${minutes}分钟`;
}
export function ReadingStats() {
  const [period, setPeriod] = useState<'周' | '月' | '年' | '总'>('周');
  const data = useLiveQuery(async () => ({
    time: await database.readingTime.toArray(),
    states: await database.readingStates.toArray(),
    notes: await database.annotations.toArray(),
  }));
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (period === '周') start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  if (period === '月') start.setDate(1);
  if (period === '年') start.setMonth(0, 1);
  const from = period === '总' ? 0 : start.getTime();
  const rows = (data?.time ?? []).filter((r) => r.startedAt + r.durationMs > from);
  const intervals = mergeReadingTime(rows, from);
  const inPeriod = (timestamp: number | null | undefined) =>
    period === '总' ||
    (timestamp !== null && timestamp !== undefined && timestamp >= start.getTime());
  const finished =
    data?.states.filter(
      (row) => row.effective?.finishedAt !== undefined && inPeriod(row.effective.finishedAt),
    ).length ?? 0;
  const notes =
    data?.notes.filter(
      (row) =>
        row.effective && row.effective.deletedAt === null && inPeriod(row.effective.createdAt),
    ).length ?? 0;
  const total = intervals.reduce((sum, r) => sum + r.durationMs, 0);
  const minutes = Math.floor(total / 60_000);
  const buckets = new Map<string, number>();
  const keyFor = (date: Date) =>
    period === '总'
      ? String(date.getFullYear())
      : period === '年'
        ? `${date.getMonth() + 1}月`
        : `${date.getMonth() + 1}/${date.getDate()}`;
  const count =
    period === '周'
      ? 7
      : period === '月'
        ? new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
        : period === '年'
          ? 12
          : 0;
  for (let i = 0; i < count; i++) {
    const date = new Date(start);
    if (period === '年') date.setMonth(i);
    else date.setDate(start.getDate() + i);
    buckets.set(keyFor(date), 0);
  }
  const days = new Set<string>();
  for (const row of intervals) {
    const end = row.startedAt + row.durationMs;
    for (let cursor = row.startedAt; cursor < end;) {
      const date = new Date(cursor);
      const midnight = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
      const next = Math.min(end, midnight.getTime());
      const key = keyFor(date);
      days.add(date.toLocaleDateString());
      buckets.set(key, (buckets.get(key) ?? 0) + next - cursor);
      cursor = next;
    }
  }
  if (!buckets.size) buckets.set(String(now.getFullYear()), 0);
  const bars = [...buckets].sort((a, b) => (period === '总' ? Number(a[0]) - Number(b[0]) : 0));
  const max = Math.max(60_000, ...buckets.values());
  return (
    <section aria-label="阅读时长统计" className="reading-stats">
      <div className="reading-summary">
        <h1 className="text-base font-medium">我的阅读</h1>
        <div className="reading-periods">
          {(['周', '月', '年', '总'] as const).map((p) => (
            <button key={p} aria-pressed={period === p} onClick={() => setPeriod(p)}>
              {p}
            </button>
          ))}
        </div>
        <p className="reading-total">
          <strong>{Math.floor(minutes / 60)}</strong> 小时 <strong>{minutes % 60}</strong> 分钟
        </p>
      </div>
      <div className="reading-metrics">
        <span>
          读过 <b>{new Set(rows.map((r) => r.bookId)).size}</b> 本
        </span>
        <span>
          阅读 <b>{days.size}</b> 天
        </span>
        <span>
          读完 <b>{finished}</b> 本
        </span>
        <span>
          笔记 <b>{notes}</b> 条
        </span>
      </div>
      <div className="reading-chart">
        <h3>阅读时长分布</h3>
        <div className="reading-bars">
          {bars.map(([label, value], index) => (
            <div
              className="reading-bar-column"
              key={label}
              title={`${label}：${durationLabel(value)}`}
            >
              <span className="reading-bar-track">
                <span
                  style={{ height: `${(value / max) * 100}%` }}
                  aria-label={`${label}：${durationLabel(value)}`}
                />
              </span>
              <small>
                {bars.length > 14 && index % 5 !== 0 && index !== bars.length - 1 ? '' : label}
              </small>
            </div>
          ))}
        </div>
        {!total && <p className="text-center text-sm text-muted">暂无阅读记录</p>}
      </div>
    </section>
  );
}
