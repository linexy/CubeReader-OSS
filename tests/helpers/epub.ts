import { zipSync, strToU8, type Zippable } from 'fflate';
import { deflateSync } from 'node:zlib';

const xml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
export function makePng(width = 120, height = 180): Uint8Array {
  function chunk(type: string, body: Buffer): Buffer {
    const label = Buffer.from(type);
    const header = Buffer.alloc(4);
    header.writeUInt32BE(body.length);
    const footer = Buffer.alloc(4);
    footer.writeUInt32BE(crc32(Buffer.concat([label, body])));
    return Buffer.concat([header, label, body, footer]);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const start = y * (width * 3 + 1) + 1 + x * 3;
      raw[start] = 57 + Math.floor((x / width) * 50);
      raw[start + 1] = 88 + Math.floor((y / height) * 35);
      raw[start + 2] = 72;
    }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
export interface EpubOptions {
  title?: string;
  author?: string;
  language?: string;
  body?: string;
  epub2?: boolean;
  cover?: 'png' | 'svg' | 'external' | 'none';
  coverBytes?: Uint8Array;
  additions?: Record<string, string | Uint8Array>;
  omit?: string[];
  container?: string;
  opf?: string;
}
export function makeEpub(options: EpubOptions = {}): Uint8Array {
  const title = options.title ?? '山间来信 · 测试书样';
  const author = options.author ?? 'CubeReader 测试';
  const cover = options.cover ?? 'png';
  const files: Record<string, Uint8Array> = {
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8(
      options.container ??
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    ),
    'OPS/package.opf': strToU8(
      options.opf ??
        `<?xml version="1.0" encoding="utf-8"?>
        <package version="${options.epub2 ? '2.0' : '3.0'}" unique-identifier="uid" xmlns="http://www.idpf.org/2007/opf">
          <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
            <dc:identifier id="uid">urn:cubereader:fixture:${xml(title)}</dc:identifier>
            <dc:title>${xml(title)}</dc:title><dc:creator>${xml(author)}</dc:creator>
            <dc:language>${xml(options.language ?? 'zh-CN')}</dc:language><dc:publisher>自制测试素材</dc:publisher>
            ${cover !== 'none' ? '<meta name="cover" content="cover"/>' : ''}
            ${options.epub2 ? '' : '<meta property="dcterms:modified">2020-01-01T00:00:00Z</meta>'}
          </metadata>
          <manifest>
            <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>
            ${options.epub2 ? '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>' : '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'}
            ${cover !== 'none' ? `<item id="cover" href="${cover === 'external' ? 'https://invalid.example/cover.png' : `cover.${cover}`}" media-type="image/${cover === 'svg' ? 'svg+xml' : 'png'}"${options.epub2 ? '' : ' properties="cover-image"'}/>` : ''}
          </manifest>
          <spine${options.epub2 ? ' toc="ncx"' : ''}><itemref idref="chapter"/></spine>
        </package>`,
    ),
    'OPS/chapter.xhtml': strToU8(
      `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" lang="${options.language ?? 'zh-CN'}"><head><title>${xml(title)}</title></head><body><h1>${xml(title)}</h1>${options.body ?? Array.from({ length: 20 }, (_, i) => `<p>这是第 ${i + 1} 段自制测试文字。清晨的山路很安静，我们停在树下，记下风经过纸页的声音。</p>`).join('')}</body></html>`,
    ),
    'OPS/nav.xhtml': strToU8(
      '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body><nav epub:type="toc"><ol><li><a href="chapter.xhtml">第一章</a></li></ol></nav></body></html>',
    ),
  };
  if (options.epub2) {
    delete files['OPS/nav.xhtml'];
    files['OPS/toc.ncx'] = strToU8(`<?xml version="1.0" encoding="utf-8"?>
      <ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
        <head><meta name="dtb:uid" content="urn:cubereader:fixture:${xml(title)}"/><meta name="dtb:depth" content="1"/><meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head>
        <docTitle><text>${xml(title)}</text></docTitle>
        <navMap><navPoint id="chapter" playOrder="1"><navLabel><text>Chapter 1</text></navLabel><content src="chapter.xhtml"/></navPoint></navMap>
      </ncx>`);
  }
  if (cover === 'png') files['OPS/cover.png'] = options.coverBytes ?? makePng();
  if (cover === 'svg')
    files['OPS/cover.svg'] = strToU8(
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="150"><rect width="100" height="150" fill="green"/></svg>',
    );
  for (const [name, value] of Object.entries(options.additions ?? {}))
    files[name] = typeof value === 'string' ? strToU8(value) : value;
  for (const name of options.omit ?? []) delete files[name];
  const zippable: Zippable = {};
  for (const [name, value] of Object.entries(files))
    zippable[name] = [
      value,
      { level: name === 'mimetype' ? 0 : 6, mtime: new Date('2020-01-01T00:00:00Z') },
    ];
  return zipSync(zippable);
}
export function corruptCentralEntry(
  bytes: Uint8Array,
  name: string,
  field: 'crc' | 'symlink' | 'encrypted',
): Uint8Array {
  const copy = Buffer.from(bytes);
  for (let offset = 0; offset + 46 < copy.length; offset++) {
    if (copy.readUInt32LE(offset) !== 0x02014b50) continue;
    const nameLength = copy.readUInt16LE(offset + 28);
    if (copy.subarray(offset + 46, offset + 46 + nameLength).toString() !== name) continue;
    if (field === 'crc') copy.writeUInt32LE(0, offset + 16);
    if (field === 'symlink') copy.writeUInt32LE((0xa1ff << 16) >>> 0, offset + 38);
    if (field === 'encrypted') copy.writeUInt16LE(copy.readUInt16LE(offset + 8) | 1, offset + 8);
    return copy;
  }
  throw new Error('Fixture central entry not found');
}
