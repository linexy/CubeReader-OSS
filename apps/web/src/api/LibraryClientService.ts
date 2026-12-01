import { BookSchema, type Book, type UpdateBookRequest } from '@cubereader/shared';
import { api, ApiError, ConnectionError } from './client';
import {
  LocalLibraryRepository,
  StaleResponseError,
  type RequestContext,
} from '../db/repositories/LibraryRepository';
import { useUiStore } from '../stores/uiStore';
import type { SyncClientService } from '../sync/SyncClientService';

export class LibraryClientService {
  private refreshing: Promise<void> | null = null;
  private networkGeneration = 0;
  constructor(
    readonly repository: LocalLibraryRepository,
    private readonly sync?: SyncClientService,
  ) {}
  refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.doRefresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }
  private async doRefresh(): Promise<void> {
    const generation = this.networkGeneration;
    try {
      if (!navigator.onLine) throw new ConnectionError();
      const meta = await this.repository.db.syncMeta.get('main');
      if (meta?.pendingLogout) {
        try {
          await api.auth.logout();
        } catch (error) {
          if (!(error instanceof ApiError && error.code === 'AUTH_REQUIRED')) throw error;
        }
        await this.repository.db.syncMeta.update('main', { pendingLogout: false });
      }
      const { data: auth } = await api.auth.status();
      if (generation !== this.networkGeneration) return;
      useUiStore.setState({ auth });
      if (!auth.authenticated) {
        this.sync?.pause();
        useUiStore.setState({
          connection: 'auth-required',
          connectionMessage: '登录后连接服务器。此设备已保存的内容会保留。',
        });
        return;
      }
      if (this.sync) await this.sync.connect();
      else {
        const context = await this.repository.context();
        const response = await api.bootstrap();
        if (generation !== this.networkGeneration) return;
        await this.repository.installBootstrap(response.data, context);
      }
      if (generation !== this.networkGeneration) return;
      useUiStore.setState({ connection: 'online', connectionMessage: null });
    } catch (error) {
      if (generation !== this.networkGeneration) return;
      if (error instanceof StaleResponseError) return;
      this.report(error);
    }
  }
  report(error: unknown): void {
    const message = error instanceof Error ? error.message : '无法完成请求';
    useUiStore.setState({
      connection:
        error instanceof ConnectionError
          ? 'offline'
          : error instanceof ApiError && error.code === 'AUTH_REQUIRED'
            ? 'auth-required'
            : 'error',
      connectionMessage: message,
    });
  }
  async login(password: string): Promise<void> {
    this.networkGeneration++;
    await this.refreshing;
    const { data: auth } = await api.auth.login(password);
    await this.repository.db.syncMeta.update('main', { pendingLogout: false });
    useUiStore.setState({ auth });
    await this.refresh();
  }
  async logout(): Promise<void> {
    this.networkGeneration++;
    this.sync?.pause();
    await this.repository.db.transaction('rw', this.repository.db.syncMeta, async () => {
      const meta = await this.repository.db.syncMeta.get('main');
      if (meta)
        await this.repository.db.syncMeta.put({
          ...meta,
          pendingLogout: true,
          generation: meta.generation + 1,
        });
    });
    try {
      await api.auth.logout();
      await this.repository.db.syncMeta.update('main', { pendingLogout: false });
      useUiStore.setState({
        connection: 'auth-required',
        auth: { enabled: true, authenticated: false, expiresAt: null },
        connectionMessage: '已退出登录，此设备内容已保留',
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'AUTH_REQUIRED') {
        await this.repository.db.syncMeta.update('main', { pendingLogout: false });
        useUiStore.setState({
          connection: 'auth-required',
          auth: { enabled: true, authenticated: false, expiresAt: null },
          connectionMessage: '登录已过期，此设备内容已保留',
        });
      } else
        useUiStore.setState({
          connection: 'offline',
          connectionMessage: '已暂停联网，服务器会话待退出',
        });
    }
  }
  private async writeContext(): Promise<RequestContext & { syncEpoch: string }> {
    const meta = await this.repository.db.syncMeta.get('main');
    if (!navigator.onLine || useUiStore.getState().connection !== 'online')
      throw new Error('连接服务器后才能管理书籍');
    if (!meta?.bootstrapComplete || meta.mode !== 'ready' || !meta.syncEpoch || meta.pendingLogout)
      throw new Error('书架尚未准备好，请刷新后重试');
    return { syncEpoch: meta.syncEpoch, generation: meta.generation };
  }
  private async handleWriteError(error: unknown, context: RequestContext): Promise<never> {
    if (
      error instanceof ApiError &&
      error.code === 'BOOK_REVISION_CONFLICT' &&
      typeof error.details === 'object' &&
      error.details !== null &&
      'current' in error.details
    ) {
      const current = BookSchema.safeParse(error.details.current);
      if (current.success) await this.repository.mergeBook(current.data, error.epoch, context);
    }
    if (
      (error instanceof ApiError && error.code === 'SYNC_EPOCH_MISMATCH') ||
      error instanceof StaleResponseError
    )
      await this.refresh();
    if (
      error instanceof ConnectionError ||
      (error instanceof ApiError && error.code === 'AUTH_REQUIRED')
    )
      this.report(error);
    throw error;
  }
  async upload(
    file: File,
    onProgress: (percent: number) => void,
    signal: AbortSignal,
  ): Promise<Book> {
    const context = await this.writeContext();
    try {
      const result = await api.books.upload(file, context.syncEpoch, onProgress, signal);
      await this.repository.mergeBook(result.data, result.epoch, context);
      return result.data;
    } catch (error) {
      return this.handleWriteError(error, context);
    }
  }
  async update(id: string, value: UpdateBookRequest): Promise<void> {
    const context = await this.writeContext();
    try {
      const result = await api.books.update(id, value, context.syncEpoch);
      await this.repository.mergeBook(result.data, result.epoch, context);
    } catch (error) {
      await this.handleWriteError(error, context);
    }
  }
  async delete(id: string, revision: number): Promise<void> {
    const context = await this.writeContext();
    try {
      await api.books.delete(id, revision, context.syncEpoch);
      // DELETE has no snapshot body. Obtain authoritative tombstones before changing the local shelf.
      if (this.sync) await this.sync.connect();
      else await this.repository.installBootstrap((await api.bootstrap()).data, context);
    } catch (error) {
      await this.handleWriteError(error, context);
    }
  }
}
