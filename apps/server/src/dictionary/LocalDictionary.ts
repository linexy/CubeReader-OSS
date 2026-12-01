import type { DictionaryLookup } from '@cubereader/shared';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { AppError, isFsError } from '../utils/errors';
import { MAX_MDX_FILE_BYTES, MdxError, parseMdx, type MdxDictionary } from './mdx';

function dictionaryError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof MdxError) return new AppError('DICTIONARY_INVALID', 422, error.message);
  return new AppError(
    'DICTIONARY_UNAVAILABLE',
    503,
    isFsError(error, 'ENOENT')
      ? '尚未配置本地词典，请先放入 MDX 文件'
      : '本地词典暂不可用，请检查词典文件',
  );
}

export class LocalDictionary {
  private loading: Promise<MdxDictionary> | undefined;
  private readonly file: string;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'dictionaries', 'default.mdx');
  }

  private async read(): Promise<MdxDictionary> {
    const handle = await open(this.file, 'r');
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size === 0 || info.size > MAX_MDX_FILE_BYTES)
        throw new MdxError('词典为空或超过当前支持的 64 MB 大小限制');
      // Read only the checked size, even if a file is being replaced during a lookup.
      const bytes = Buffer.alloc(info.size);
      let offset = 0;
      while (offset < bytes.length) {
        const read = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (read.bytesRead === 0) throw new MdxError();
        offset += read.bytesRead;
      }
      const extra = await handle.read(Buffer.alloc(1), 0, 1, bytes.length);
      if (extra.bytesRead !== 0) throw new MdxError();
      return parseMdx(bytes);
    } finally {
      await handle.close();
    }
  }

  async lookup(query: string): Promise<DictionaryLookup> {
    const loading = (this.loading ??= this.read());
    let dictionary: MdxDictionary;
    try {
      dictionary = await loading;
    } catch (error) {
      if (this.loading === loading) this.loading = undefined;
      throw dictionaryError(error);
    }
    try {
      return { query, source: dictionary.source, entries: dictionary.lookup(query) };
    } catch (error) {
      throw dictionaryError(error);
    }
  }
}
