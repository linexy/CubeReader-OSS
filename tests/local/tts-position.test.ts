import { describe, expect, it } from 'vitest';
import { ListeningPositionStore } from '../../apps/web/src/reader/tts/position';
import type { ListeningIdentity, ListeningPosition } from '../../apps/web/src/reader/tts/types';

const identity: ListeningIdentity = {
  syncEpoch: 'history-a',
  bookId: 'book-a',
  bookSha256: 'a'.repeat(64),
};
const position: ListeningPosition = {
  version: 3,
  chapterIndex: 2,
  cfi: 'epubcfi(/6/6!/4/2)',
  seconds: 3.75,
  voice: '白桦',
  rate: 1.25,
  updatedAt: 1_000,
};

function memory() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

describe('local TTS listening position', () => {
  it('isolates records by server history, book ID and EPUB SHA without overwriting old identities', () => {
    const storage = memory();
    const original = new ListeningPositionStore(identity, storage);
    expect(original.save(position)).toBe(true);
    expect(original.load()).toEqual(position);
    for (const changed of [
      { ...identity, syncEpoch: 'history-b' },
      { ...identity, bookId: 'book-b' },
      { ...identity, bookSha256: 'b'.repeat(64) },
    ]) {
      const other = new ListeningPositionStore(changed, storage);
      expect(other.load()).toBeNull();
      expect(other.save({ ...position, seconds: 1 })).toBe(true);
      expect(other.load()?.seconds).toBe(1);
      expect(original.load()).toEqual(position);
    }
    expect(storage.values.size).toBe(4);
    expect([...storage.values.keys()].every((key) => key.startsWith('cubereader:tts:v1:'))).toBe(
      true,
    );
  });

  it('ignores malformed or unsupported records without deleting other browser data', () => {
    const storage = memory();
    storage.setItem('unrelated-user-data', 'keep');
    const store = new ListeningPositionStore(identity, storage);
    store.save(position);
    const key = [...storage.values.keys()].find((value) => value.startsWith('cubereader:tts:'))!;
    for (const corrupt of [
      '{',
      JSON.stringify(null),
      JSON.stringify({ ...position, version: 4 }),
      JSON.stringify({ ...position, chapterIndex: -1 }),
      JSON.stringify({ ...position, seconds: -1 }),
      JSON.stringify({ ...position, seconds: 301 }),
      JSON.stringify({ ...position, voice: 'unknown' }),
      JSON.stringify({ ...position, rate: 3 }),
      JSON.stringify({ ...position, cfi: '' }),
      JSON.stringify({ ...position, unexpected: true }),
    ]) {
      storage.values.set(key, corrupt);
      expect(store.load()).toBeNull();
    }
    expect(storage.getItem('unrelated-user-data')).toBe('keep');
  });

  it.each([
    ['zf_001', '冰糖'],
    ['zm_010', '白桦'],
    ['zf_036', '冰糖'],
    ['zm_037', '白桦'],
  ] as const)('migrates %s to %s at the same sentence start', (oldVoice, newVoice) => {
    const storage = memory();
    const store = new ListeningPositionStore(identity, storage);
    store.save(position);
    const key = [...storage.values.keys()][0]!;
    const legacy = { ...position, version: 1, voice: oldVoice };
    storage.values.set(key, JSON.stringify(legacy));
    const migrated = store.load()!;
    expect(migrated).toEqual({ ...position, version: 3, voice: newVoice, seconds: 0 });
    expect(JSON.parse(storage.getItem(key)!)).toEqual(legacy);
    expect(store.save(migrated)).toBe(true);
    expect(JSON.parse(storage.getItem(key)!)).toEqual(migrated);
  });

  it('degrades cleanly when storage is absent, denied or full', () => {
    const denied = {
      getItem() {
        throw new DOMException('denied', 'SecurityError');
      },
      setItem() {
        throw new DOMException('full', 'QuotaExceededError');
      },
    };
    for (const storage of [null, denied]) {
      const store = new ListeningPositionStore(identity, storage);
      expect(store.load()).toBeNull();
      expect(store.save(position)).toBe(false);
    }
  });
});
