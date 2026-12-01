import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, open, rename, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LocalDictionary } from '../../apps/server/src/dictionary/LocalDictionary';
import { MAX_MDX_FILE_BYTES, MdxError, parseMdx } from '../../apps/server/src/dictionary/mdx';
import { makeMdx } from '../helpers/mdx';

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, open: vi.fn(fs.open) };
});
const filesystem = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

function html(key: string, pinyin: string, definition: string): string {
  return `<main><span class="title">${key}</span><div class="metadata"><div class="py">${pinyin}</div></div>${definition}</main>`;
}
const fixture = () => makeMdx([{ key: '测试', html: html('测试', 'cèshì', '自造的释义内容。') }]);

function recordHeaderOffset(file: Buffer): number {
  const keyHeader = 4 + file.readUInt32BE() + 4;
  return (
    keyHeader +
    44 +
    Number(file.readBigUInt64BE(keyHeader + 24)) +
    Number(file.readBigUInt64BE(keyHeader + 32))
  );
}

describe('MDX dictionary reader', () => {
  it.each([0, 2])(
    'reads compression %s, repeated headwords, and records crossing blocks',
    (compression) => {
      const dictionary = parseMdx(
        makeMdx(
          [
            { key: '重', html: html('重', 'zhòng', '测试读音甲。') },
            { key: '重', html: html('重', 'chóng', '测试读音乙。') },
            { key: '𠮷', html: html('𠮷', 'jí', '扩展汉字测试。') },
          ],
          { compression, recordBlockSize: 19, source: '本地 & 测试' },
        ),
      );
      expect(dictionary.source).toBe('本地 & 测试');
      expect(dictionary.lookup('重')).toEqual([
        { headword: '重', pinyin: 'zhòng', definitions: ['测试读音甲。'] },
        { headword: '重', pinyin: 'chóng', definitions: ['测试读音乙。'] },
      ]);
      expect(dictionary.lookup('𠮷')[0]?.definitions).toEqual(['扩展汉字测试。']);
      expect(dictionary.lookup('未收录')).toEqual([]);
    },
  );

  it('keeps senses and usage notes while removing nested metadata and active markup', () => {
    const dictionary = parseMdx(
      makeMdx([
        {
          key: '词目',
          html: `<link rel="stylesheet" href="external.css"><main>
            <span class="title">词目</span>
            <div class="metadata"><div class="py">cí<span>mù</span></div><div class="otherForms"><div>隐藏繁体</div></div></div>
            <span class="num">①</span><span class="lya">名</span>自造释义&nbsp;&amp;&nbsp;例子。<br/>
            <span class="num">②</span><span class="lyb">书</span>第二义项&#x3002;
            <div class="usage"><span class="usage-t">注意</span>保留这条说明。</div>
            <script src="script.js">alert('不应输出')</script><style>.x{color:red}</style>
            <a href="javascript:alert(1)" onclick="alert(2)">交叉说明</a>
            <br>&lt;示例&gt;
          </main>`,
        },
      ]),
    );
    expect(dictionary.lookup('词目')).toEqual([
      {
        headword: '词目',
        pinyin: 'címù',
        definitions: [
          '①〔名〕自造释义 & 例子。',
          '②〔书〕第二义项。',
          '注意：保留这条说明。',
          '交叉说明',
          '<示例>',
        ],
      },
    ]);
  });

  it('does not invent pronunciation for unstructured entries', () => {
    expect(
      parseMdx(makeMdx([{ key: '长词测试', html: '<p>仅有文字释义。</p>' }])).lookup('长词测试'),
    ).toEqual([{ headword: '长词测试', pinyin: null, definitions: ['仅有文字释义。'] }]);
  });

  it('resolves aliases without losing valid duplicate entries or looping forever', () => {
    const dictionary = parseMdx(
      makeMdx([
        { key: '甲', html: '@@@LINK=乙\n' },
        { key: '乙', html: '@@@LINK=甲\n' },
        { key: '乙', html: html('乙', 'yǐ', '有效的自造义项。') },
        { key: '别名', html: '首行标签\n@LINK=乙\n' },
        { key: '缺失', html: '@@@LINK=不存在\n' },
        { key: '空跳转', html: '@@@LINK=\n' },
        { key: 'ABC', html: html('ABC', '', '英文字母测试。') },
      ]),
    );
    expect(dictionary.lookup('甲')).toEqual(dictionary.lookup('别名'));
    expect(dictionary.lookup('甲')[0]?.headword).toBe('乙');
    expect(dictionary.lookup('缺失')).toEqual([]);
    expect(dictionary.lookup('空跳转')).toEqual([]);
    expect(dictionary.lookup('abc')[0]?.definitions).toEqual(['英文字母测试。']);
  });

  it('bounds long alias chains', () => {
    const entries = Array.from({ length: 30 }, (_, index) => ({
      key: `链${index}`,
      html: `@@@LINK=链${index + 1}\n`,
    }));
    entries.push({ key: '链30', html: '<p>链尾。</p>' });
    expect(parseMdx(makeMdx(entries)).lookup('链0')).toEqual([]);
  });

  it.each([{ version: '1.2' }, { encoding: 'UTF-16' }, { encrypted: 'Yes' }, { compression: 1 }])(
    'rejects unsupported formats: %j',
    (options) => {
      expect(() =>
        parseMdx(makeMdx([{ key: '测试', html: '<p>自造释义。</p>' }], options)),
      ).toThrow(MdxError);
    },
  );

  it('rejects truncated, extended, and checksum-damaged files', () => {
    const file = fixture();
    expect(() => parseMdx(file.subarray(0, 12))).toThrow(MdxError);
    expect(() => parseMdx(file.subarray(0, file.length - 1))).toThrow(MdxError);
    expect(() => parseMdx(Buffer.concat([file, Buffer.from('extra')]))).toThrow(MdxError);
    const damagedHeader = Buffer.from(file);
    damagedHeader[12] = damagedHeader[12]! ^ 1;
    expect(() => parseMdx(damagedHeader)).toThrow(MdxError);
    const damagedKeyHeader = Buffer.from(file);
    const keyHeader = 4 + file.readUInt32BE() + 4;
    damagedKeyHeader[keyHeader + 7] = damagedKeyHeader[keyHeader + 7]! ^ 1;
    expect(() => parseMdx(damagedKeyHeader)).toThrow(MdxError);
    const damagedRecord = Buffer.from(file);
    damagedRecord[damagedRecord.length - 2] = damagedRecord[damagedRecord.length - 2]! ^ 1;
    expect(() => parseMdx(damagedRecord).lookup('测试')).toThrow(MdxError);
    const damagedUncompressed = makeMdx([{ key: '测试', html: '<p>自造释义。</p>' }], {
      compression: 0,
    });
    damagedUncompressed[damagedUncompressed.length - 2] =
      damagedUncompressed[damagedUncompressed.length - 2]! ^ 1;
    expect(() => parseMdx(damagedUncompressed).lookup('测试')).toThrow(MdxError);
  });

  it('rejects oversized record declarations and oversized individual entries', () => {
    const file = fixture();
    file.writeBigUInt64BE(BigInt(5 * 1024 * 1024), recordHeaderOffset(file) + 40);
    expect(() => parseMdx(file)).toThrow(MdxError);
    expect(() => parseMdx(makeMdx([{ key: '测试', html: 'x'.repeat(65_537) }]))).toThrow(MdxError);
  });

  it('caps decompression at the declared output size', () => {
    const file = fixture();
    file.writeBigUInt64BE(1n, recordHeaderOffset(file) + 40);
    expect(() => parseMdx(file).lookup('测试')).toThrow(MdxError);
  });

  it('rejects entity declarations instead of expanding dictionary-provided entities', () => {
    const file = makeMdx([
      {
        key: '测试',
        html: '<!DOCTYPE main [<!ENTITY x "重复">]><main>&x;</main>',
      },
    ]);
    expect(() => parseMdx(file).lookup('测试')).toThrow(MdxError);
  });
});

describe('local dictionary lifecycle', () => {
  let directory: string;
  let file: string;
  beforeEach(async () => {
    vi.mocked(open).mockImplementation(filesystem.open);
    directory = await mkdtemp(path.join(tmpdir(), 'cubereader-dictionary-test-'));
    await mkdir(path.join(directory, 'dictionaries'));
    file = path.join(directory, 'dictionaries', 'default.mdx');
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(directory, { recursive: true, force: true });
  });

  it('starts without a file and retries successfully after a dictionary is installed', async () => {
    const dictionary = new LocalDictionary(directory);
    await expect(dictionary.lookup('测试')).rejects.toMatchObject({
      code: 'DICTIONARY_UNAVAILABLE',
      status: 503,
    });
    await writeFile(file, fixture());
    await expect(dictionary.lookup('测试')).resolves.toEqual({
      query: '测试',
      source: '自造测试词典',
      entries: [{ headword: '测试', pinyin: 'cèshì', definitions: ['自造的释义内容。'] }],
    });
  });

  it('retries after invalid files and keeps concurrent failures isolated', async () => {
    const dictionary = new LocalDictionary(directory);
    await writeFile(file, 'broken MDX');
    const results = await Promise.allSettled([dictionary.lookup('甲'), dictionary.lookup('乙')]);
    expect(results.every((result) => result.status === 'rejected')).toBe(true);
    await expect(dictionary.lookup('测试')).rejects.toMatchObject({ code: 'DICTIONARY_INVALID' });
    await writeFile(file, fixture());
    expect((await dictionary.lookup('测试')).entries).toHaveLength(1);
  });

  it('reuses the loaded index for concurrent and subsequent lookups', async () => {
    await writeFile(file, fixture());
    const dictionary = new LocalDictionary(directory);
    const [first, second] = await Promise.all([
      dictionary.lookup('测试'),
      dictionary.lookup('测试'),
    ]);
    expect(second).toEqual(first);
    await rename(file, `${file}.moved`);
    expect(await dictionary.lookup('测试')).toEqual(first);
  });

  it('rejects oversized files before reading their contents', async () => {
    await writeFile(file, fixture());
    await truncate(file, MAX_MDX_FILE_BYTES + 1);
    await expect(new LocalDictionary(directory).lookup('测试')).rejects.toMatchObject({
      code: 'DICTIONARY_INVALID',
      status: 422,
    });
  });

  it('wraps filesystem failures without exposing paths or poisoning library storage', async () => {
    vi.mocked(open).mockRejectedValueOnce(
      Object.assign(new Error(`EIO: unable to read ${file}`), { code: 'EIO' }),
    );
    try {
      await new LocalDictionary(directory).lookup('测试');
      expect.fail('expected the dictionary error');
    } catch (error) {
      expect(error).toMatchObject({ code: 'DICTIONARY_UNAVAILABLE', status: 503 });
      expect(String(error)).not.toContain(directory);
    }
  });
});
