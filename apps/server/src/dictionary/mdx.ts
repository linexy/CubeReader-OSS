import type { DictionaryEntry } from '@cubereader/shared';
import { inflateSync } from 'node:zlib';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { parseDictionaryEntry } from './entry';

export const MAX_MDX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_HEADER_BYTES = 64 * 1024;
const MAX_BLOCK_BYTES = 4 * 1024 * 1024;
const MAX_KEY_BYTES = 4096;
const MAX_ENTRIES = 500_000;
const MAX_BLOCKS = 16_384;
const MAX_KEY_DATA_BYTES = 64 * 1024 * 1024;
const MAX_RECORD_DATA_BYTES = 256 * 1024 * 1024;
const MAX_RECORD_BYTES = 64 * 1024;
const MAX_LOOKUP_RECORDS = 64;
const MAX_ALIAS_DEPTH = 16;
const MAX_CACHED_BLOCKS = 8;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const utf16 = new TextDecoder('utf-16le', { fatal: true });

export class MdxError extends Error {
  constructor(message = '词典文件损坏或格式不受支持，请检查 MDX 文件') {
    super(message);
    this.name = 'MdxError';
  }
}
function check(condition: boolean, message?: string): asserts condition {
  if (!condition) throw new MdxError(message);
}
function limit(value: number, maximum: number): number {
  check(
    Number.isSafeInteger(value) && value >= 0 && value <= maximum,
    '词典超过当前支持的大小限制',
  );
  return value;
}
function adler32(bytes: Buffer): number {
  let a = 1;
  let b = 0;
  for (let start = 0; start < bytes.length; start += 5552) {
    const end = Math.min(start + 5552, bytes.length);
    for (let offset = start; offset < end; offset++) {
      a += bytes[offset]!;
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}
class Cursor {
  offset = 0;
  constructor(readonly bytes: Buffer) {}
  take(length: number): Buffer {
    check(Number.isSafeInteger(length) && length >= 0 && length <= this.bytes.length - this.offset);
    const result = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return result;
  }
  u16(): number {
    return this.take(2).readUInt16BE();
  }
  u32(): number {
    return this.take(4).readUInt32BE();
  }
  u64(): number {
    const value = this.take(8).readBigUInt64BE();
    check(value <= BigInt(Number.MAX_SAFE_INTEGER));
    return Number(value);
  }
  key(): string {
    const end = this.bytes.indexOf(0, this.offset);
    check(end >= this.offset && end - this.offset <= MAX_KEY_BYTES);
    const key = utf8.decode(this.take(end - this.offset));
    this.take(1);
    check(key.length > 0);
    return key;
  }
  finish() {
    check(this.offset === this.bytes.length);
  }
}
function decompress(block: Buffer, expectedLength: number): Buffer {
  limit(expectedLength, MAX_BLOCK_BYTES);
  check(expectedLength > 0 && block.length >= 8);
  const compression = block.readUInt32LE();
  check(
    compression === 0 || compression === 2,
    '暂不支持此 MDX 压缩格式，请使用未加密的 zlib 词典',
  );
  let result: Buffer;
  try {
    result =
      compression === 0
        ? block.subarray(8)
        : inflateSync(block.subarray(8), { maxOutputLength: expectedLength });
  } catch {
    throw new MdxError();
  }
  check(result.length === expectedLength && adler32(result) === block.readUInt32BE(4));
  return result;
}
interface KeyBlock {
  count: number;
  compressedSize: number;
  size: number;
}
interface RecordBlock {
  start: number;
  size: number;
  compressed: Buffer;
}
interface RecordReference {
  key: string;
  start: number;
  end: number;
}
interface Header {
  source: string;
  caseSensitive: boolean;
}
function readHeader(reader: Cursor): Header {
  const size = limit(reader.u32(), MAX_HEADER_BYTES);
  check(size > 0 && size % 2 === 0);
  const bytes = reader.take(size);
  check(adler32(bytes) === reader.take(4).readUInt32LE());
  const xml = utf16.decode(bytes).replace(/\0+$/u, '').trim();
  check(!/<!\s*(?:DOCTYPE|ENTITY)\b/iu.test(xml) && XMLValidator.validate(xml) === true);
  const header = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '',
    parseAttributeValue: false,
    processEntities: true,
  }).parse(xml).Dictionary as Record<string, unknown> | undefined;
  check(!!header && typeof header === 'object');
  check(
    header.GeneratedByEngineVersion === '2.0' &&
      header.RequiredEngineVersion === '2.0' &&
      String(header.Encoding).toUpperCase() === 'UTF-8' &&
      /^(?:no|0)$/iu.test(String(header.Encrypted ?? 'No')),
    '当前仅支持未加密的 UTF-8 MDX 2.0 词典',
  );
  const title = typeof header.Title === 'string' ? header.Title.trim() : '';
  return {
    source: title.replace(/<[^>]*>/gu, '').slice(0, 200) || '本地词典',
    caseSensitive: String(header.KeyCaseSensitive).toLowerCase() === 'yes',
  };
}

/** A checked key index with lazy, bounded decompression of the matching record blocks. */
export class MdxDictionary {
  private readonly cache = new Map<number, Buffer>();
  private readonly index = new Map<string, RecordReference[]>();

  constructor(
    readonly source: string,
    private readonly caseSensitive: boolean,
    keys: RecordReference[],
    private readonly blocks: RecordBlock[],
  ) {
    for (const reference of keys) {
      const key = this.normalize(reference.key);
      const references = this.index.get(key);
      if (references) references.push(reference);
      else this.index.set(key, [reference]);
    }
  }
  private normalize(key: string): string {
    const normalized = key.normalize('NFC');
    return this.caseSensitive ? normalized : normalized.toLowerCase();
  }
  private block(index: number): Buffer {
    const cached = this.cache.get(index);
    if (cached) {
      this.cache.delete(index);
      this.cache.set(index, cached);
      return cached;
    }
    const block = this.blocks[index];
    check(!!block);
    const content = decompress(block.compressed, block.size);
    this.cache.set(index, content);
    if (this.cache.size > MAX_CACHED_BLOCKS) this.cache.delete(this.cache.keys().next().value!);
    return content;
  }
  private record(reference: RecordReference): string {
    let low = 0;
    let high = this.blocks.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.blocks[middle]!.start <= reference.start) low = middle + 1;
      else high = middle;
    }
    const fragments: Buffer[] = [];
    let position = reference.start;
    for (let index = low - 1; position < reference.end; index++) {
      const block = this.blocks[index];
      check(!!block && position >= block.start && position < block.start + block.size);
      const end = Math.min(block.start + block.size, reference.end);
      fragments.push(this.block(index).subarray(position - block.start, end - block.start));
      position = end;
    }
    return utf8.decode(Buffer.concat(fragments)).replace(/\0+$/u, '');
  }
  lookup(query: string): DictionaryEntry[] {
    try {
      const entries: DictionaryEntry[] = [];
      const visited = new Set<string>();
      const seenRecords = new Set<number>();
      let attempts = 0;
      const resolve = (key: string, depth: number) => {
        const normalized = this.normalize(key);
        if (depth >= MAX_ALIAS_DEPTH || visited.has(normalized)) return;
        visited.add(normalized);
        for (const reference of this.index.get(normalized) ?? []) {
          if (seenRecords.has(reference.start)) continue;
          check(++attempts <= MAX_LOOKUP_RECORDS, '词典的跳转或同名词条过多');
          seenRecords.add(reference.start);
          const html = this.record(reference);
          // Some files spell LINK with one @, or put an alias label on the first line.
          const alias = /<[a-z]/iu.test(html) ? null : html.match(/^@{1,3}LINK=([^\r\n]*)$/mu);
          if (alias) {
            const target = alias[1]!.trim();
            if (target) resolve(target, depth + 1);
          } else {
            const entry = parseDictionaryEntry(reference.key, html);
            if (entry.definitions.length > 0) entries.push(entry);
          }
        }
      };
      resolve(query, 0);
      return entries;
    } catch (error) {
      if (error instanceof MdxError) throw error;
      throw new MdxError();
    }
  }
}

/** Parse MDX 2.0 UTF-8 headers/indexes without trusting lengths or allocating record data. */
export function parseMdx(file: Buffer): MdxDictionary {
  try {
    limit(file.length, MAX_MDX_FILE_BYTES);
    const reader = new Cursor(file);
    const header = readHeader(reader);
    const headerBytes = reader.take(40);
    check(adler32(headerBytes) === reader.u32());
    const keyHeader = new Cursor(headerBytes);
    const keyBlockCount = limit(keyHeader.u64(), MAX_BLOCKS);
    const entryCount = limit(keyHeader.u64(), MAX_ENTRIES);
    const keyInfoSize = limit(keyHeader.u64(), MAX_BLOCK_BYTES);
    const keyInfoCompressedSize = keyHeader.u64();
    const keyBlocksSize = keyHeader.u64();
    check(keyBlockCount > 0 && entryCount > 0 && keyBlockCount <= entryCount);
    const keyInfo = new Cursor(decompress(reader.take(keyInfoCompressedSize), keyInfoSize));
    const keyBlocks: KeyBlock[] = [];
    let declaredEntries = 0;
    let keyDataSize = 0;
    for (let index = 0; index < keyBlockCount; index++) {
      const count = limit(keyInfo.u64(), entryCount);
      check(count > 0);
      for (let word = 0; word < 2; word++) {
        const length = limit(keyInfo.u16(), MAX_KEY_BYTES);
        utf8.decode(keyInfo.take(length));
        check(keyInfo.take(1)[0] === 0);
      }
      const compressedSize = keyInfo.u64();
      const size = limit(keyInfo.u64(), MAX_BLOCK_BYTES);
      check(compressedSize >= 8 && size > 0);
      declaredEntries += count;
      keyDataSize = limit(keyDataSize + size, MAX_KEY_DATA_BYTES);
      keyBlocks.push({ count, compressedSize, size });
    }
    keyInfo.finish();
    check(declaredEntries === entryCount);
    const keyData = new Cursor(reader.take(keyBlocksSize));
    const keys: RecordReference[] = [];
    for (const block of keyBlocks) {
      const content = new Cursor(decompress(keyData.take(block.compressedSize), block.size));
      for (let index = 0; index < block.count; index++) {
        const start = content.u64();
        check(keys.length === 0 || start >= keys[keys.length - 1]!.start);
        keys.push({ key: content.key(), start, end: 0 });
      }
      content.finish();
    }
    keyData.finish();
    const recordBlockCount = limit(reader.u64(), MAX_BLOCKS);
    check(recordBlockCount > 0 && reader.u64() === entryCount);
    check(reader.u64() === recordBlockCount * 16);
    const recordBlocksSize = reader.u64();
    const recordSizes: { compressedSize: number; size: number }[] = [];
    let recordDataSize = 0;
    for (let index = 0; index < recordBlockCount; index++) {
      const compressedSize = reader.u64();
      const size = limit(reader.u64(), MAX_BLOCK_BYTES);
      check(compressedSize >= 8 && size > 0);
      recordDataSize = limit(recordDataSize + size, MAX_RECORD_DATA_BYTES);
      recordSizes.push({ compressedSize, size });
    }
    const recordData = new Cursor(reader.take(recordBlocksSize));
    const blocks: RecordBlock[] = [];
    let start = 0;
    for (const block of recordSizes) {
      const compressed = recordData.take(block.compressedSize);
      const compression = compressed.readUInt32LE();
      check(
        compression === 0 || compression === 2,
        '暂不支持此 MDX 压缩格式，请使用未加密的 zlib 词典',
      );
      blocks.push({ start, size: block.size, compressed });
      start += block.size;
    }
    recordData.finish();
    reader.finish();
    check(keys[0]!.start === 0);
    let end = recordDataSize;
    for (let index = keys.length - 1; index >= 0; index--) {
      const key = keys[index]!;
      const next = keys[index + 1];
      if (next && next.start !== key.start) end = next.start;
      check(end > key.start);
      limit(end - key.start, MAX_RECORD_BYTES);
      key.end = end;
    }
    return new MdxDictionary(header.source, header.caseSensitive, keys, blocks);
  } catch (error) {
    if (error instanceof MdxError) throw error;
    throw new MdxError();
  }
}
