import Dexie, { type Table } from 'dexie';
import { DEFAULT_READER_PREFERENCES } from '@cubereader/shared';
import type {
  AnchorResolution,
  Book,
  CachedBookCover,
  Device,
  LocalAnnotationRecord,
  LocalIntent,
  LocalReadingStateRecord,
  LocalRecovery,
  OfflineBookFile,
  ReaderPreferenceRecord,
  ReconciliationSnapshot,
  RecoveryItem,
  SyncLease,
  SyncMeta,
} from './schema';

export class ReaderDatabase extends Dexie {
  readingTime!: Table<
    {
      id: string;
      bookId: string;
      startedAt: number;
      durationMs: number;
      deviceId?: string;
      syncedEpoch?: string;
      /** Indexed form of syncedEpoch; an empty key includes pre-sync local segments. */
      syncKey?: string;
    },
    string
  >;
  readingTimeCursor!: Table<{ key: 'main'; syncEpoch: string; seq: number }, string>;
  books!: Table<Book, string>;
  bookFiles!: Table<OfflineBookFile, string>;
  bookCovers!: Table<CachedBookCover, [string, string]>;
  readingStates!: Table<LocalReadingStateRecord, string>;
  annotations!: Table<LocalAnnotationRecord, string>;
  preferences!: Table<ReaderPreferenceRecord, string>;
  mutations!: Table<LocalIntent, string>;
  recoveryItems!: Table<RecoveryItem, string>;
  localRecoveries!: Table<LocalRecovery, string>;
  reconciliationSnapshots!: Table<ReconciliationSnapshot, string>;
  anchorResolutions!: Table<AnchorResolution, string>;
  syncMeta!: Table<SyncMeta, string>;
  syncLease!: Table<SyncLease, string>;
  device!: Table<Device, string>;
  constructor(name = 'ReaderLocalDB', onBlocked?: (message: string) => void) {
    super(name);
    this.version(1).stores({
      books: '&id, sha256, title, deletedAt',
      bookFiles: '&bookId, sha256, downloadedAt, lastAccessedAt',
      readingStates: '&bookId, lastLocalActionAt',
      annotations: '&id, bookId, deletedAt',
      preferences: '&key',
      mutations: '&id, &slotKey, [entityType+entityId], status, queuedAt',
      recoveryItems: '&id, bookId, resolvedAt, createdAt',
      localRecoveries: '&id, &dedupeKey, bookId, uploadStatus, createdAt',
      reconciliationSnapshots: '&key, sourceEpoch, entityType, entityId',
      anchorResolutions: '&key, annotationId, bookId',
      syncMeta: '&key',
      syncLease: '&key',
      device: '&id',
    });
    // Retain the prior development schema for existing databases; no feature reads or writes it.
    this.version(2).stores({ recoveryActions: '&id, recoveryId, mutationId, status' });
    this.version(3).stores({ readingTime: '&id, bookId, startedAt' });
    this.version(4).stores({ readingTimeCursor: '&key' });
    this.version(5).stores({ bookCovers: '&[bookId+sha256], bookId' });
    this.version(6)
      .stores({ readingTime: '&id, bookId, startedAt, syncKey' })
      .upgrade((transaction) =>
        transaction
          .table('readingTime')
          .toCollection()
          .modify((row) => {
            row.syncKey = row.syncedEpoch ?? '';
          }),
      );
    // All writers, including pre-sync imports and bulk inserts, maintain the pending index.
    this.readingTime.hook('creating', (_key, row) => {
      row.syncKey = row.syncedEpoch ?? '';
    });
    this.readingTime.hook('updating', (changes, _key, row) => {
      const syncedEpoch = Object.hasOwn(changes, 'syncedEpoch')
        ? (changes as { syncedEpoch?: string }).syncedEpoch
        : row.syncedEpoch;
      return { syncKey: syncedEpoch ?? '' };
    });
    this.on('blocked', () =>
      onBlocked?.('请关闭其他 CubeReader 页面，再重试本地数据库升级。现有内容会保留。'),
    );
    this.on('versionchange', () => {
      this.close();
      onBlocked?.('本地数据库已在其他页面升级，请重新打开此页面。');
    });
  }
  async initialize(): Promise<void> {
    await this.open();
    await this.transaction('rw', [this.syncMeta, this.device, this.preferences], async () => {
      if (!(await this.syncMeta.get('main')))
        await this.syncMeta.add({
          key: 'main',
          protocolVersion: 1,
          syncEpoch: null,
          lastServerSeq: 0,
          bootstrapComplete: false,
          mode: 'uninitialized',
          generation: 0,
          pendingLogout: false,
        });
      if (!(await this.device.count()))
        await this.device.add({ id: crypto.randomUUID(), name: '此设备', createdAt: Date.now() });
      if (!(await this.preferences.get('reader')))
        await this.preferences.add({ key: 'reader', value: { ...DEFAULT_READER_PREFERENCES } });
    });
  }
}
