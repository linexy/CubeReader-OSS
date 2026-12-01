import { deflateSync } from 'node:zlib';

export interface MdxFixtureEntry {
  key: string;
  html: string;
}
interface MdxFixtureOptions {
  version?: string;
  encoding?: string;
  encrypted?: string;
  source?: string;
  compression?: number;
  recordBlockSize?: number;
}
function u64(value: number): Buffer {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(value));
  return buffer;
}
function checksum(bytes: Buffer, littleEndian = false): Buffer {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  const result = Buffer.alloc(4);
  if (littleEndian) result.writeUInt32LE(((b << 16) | a) >>> 0);
  else result.writeUInt32BE(((b << 16) | a) >>> 0);
  return result;
}
function block(bytes: Buffer, compression: number): Buffer {
  const flag = Buffer.alloc(4);
  flag.writeUInt32LE(compression);
  return Buffer.concat([flag, checksum(bytes), compression === 0 ? bytes : deflateSync(bytes)]);
}
function keyBoundary(key: string): Buffer {
  const bytes = Buffer.from(key);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(bytes.length);
  return Buffer.concat([length, bytes, Buffer.alloc(1)]);
}
function attribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

/** Self-authored text encoded in the public MDX 2.0 layout; no downloaded dictionary data. */
export function makeMdx(entries: MdxFixtureEntry[], options: MdxFixtureOptions = {}): Buffer {
  const compression = options.compression ?? 2;
  const header = Buffer.from(
    `<Dictionary GeneratedByEngineVersion="${options.version ?? '2.0'}" RequiredEngineVersion="${options.version ?? '2.0'}" Encoding="${options.encoding ?? 'UTF-8'}" Encrypted="${options.encrypted ?? 'No'}" Format="Html" KeyCaseSensitive="No" Title="${attribute(options.source ?? '自造测试词典')}" />\r\n\0`,
    'utf16le',
  );
  const headerSize = Buffer.alloc(4);
  headerSize.writeUInt32BE(header.length);
  const records = entries.map((entry) => Buffer.from(`${entry.html}\0`));
  let offset = 0;
  const keys = entries.map((entry, index) => {
    const key = Buffer.concat([u64(offset), Buffer.from(entry.key), Buffer.alloc(1)]);
    offset += records[index]!.length;
    return key;
  });
  const keyBlocks: Buffer[] = [];
  const keyInfo: Buffer[] = [];
  for (let index = 0; index < entries.length; index += 2) {
    const group = entries.slice(index, index + 2);
    const bytes = Buffer.concat(keys.slice(index, index + 2));
    const packed = block(bytes, compression);
    keyBlocks.push(packed);
    keyInfo.push(
      Buffer.concat([
        u64(group.length),
        keyBoundary(group[0]!.key),
        keyBoundary(group.at(-1)!.key),
        u64(packed.length),
        u64(bytes.length),
      ]),
    );
  }
  const keyInfoBytes = Buffer.concat(keyInfo);
  const packedKeyInfo = block(keyInfoBytes, compression);
  const packedKeys = Buffer.concat(keyBlocks);
  const keyHeader = Buffer.concat([
    u64(keyBlocks.length),
    u64(entries.length),
    u64(keyInfoBytes.length),
    u64(packedKeyInfo.length),
    u64(packedKeys.length),
  ]);
  const recordBytes = Buffer.concat(records);
  const recordInfo: Buffer[] = [];
  const recordBlocks: Buffer[] = [];
  const recordBlockSize = options.recordBlockSize ?? 4096;
  for (let start = 0; start < recordBytes.length; start += recordBlockSize) {
    const bytes = recordBytes.subarray(start, start + recordBlockSize);
    const packed = block(bytes, compression);
    recordInfo.push(u64(packed.length), u64(bytes.length));
    recordBlocks.push(packed);
  }
  const packedRecordInfo = Buffer.concat(recordInfo);
  const packedRecords = Buffer.concat(recordBlocks);
  return Buffer.concat([
    headerSize,
    header,
    checksum(header, true),
    keyHeader,
    checksum(keyHeader),
    packedKeyInfo,
    packedKeys,
    u64(recordBlocks.length),
    u64(entries.length),
    u64(packedRecordInfo.length),
    u64(packedRecords.length),
    packedRecordInfo,
    packedRecords,
  ]);
}
