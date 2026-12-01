/** A local, bounded preview. Import acceptance and integrity checks remain on the server. */
export interface EpubPreview {
  title: string;
  author: string | null;
  cover: Blob | null;
}
interface Entry {
  offset: number;
  compressed: number;
  size: number;
  method: number;
  encrypted: boolean;
}
const decode = (bytes: ArrayBuffer | Uint8Array) =>
  new TextDecoder('utf-8', { fatal: true }).decode(bytes);
const invalid = () => new Error('无法提取本地封面');
const safePath = (name: string) => {
  if (
    !name ||
    name.startsWith('/') ||
    name.includes('\\') ||
    name.includes('\u0000') ||
    name.split('/').includes('..')
  )
    throw invalid();
  return name
    .split('/')
    .filter((part) => part && part !== '.')
    .join('/');
};
function xml(bytes: Uint8Array): XMLDocument {
  const source = decode(bytes);
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(source)) throw invalid();
  const doc = new DOMParser().parseFromString(source, 'application/xml');
  if (doc.querySelector('parsererror')) throw invalid();
  return doc;
}
const elements = (parent: Document | Element, name: string) => [
  ...parent.getElementsByTagNameNS('*', name),
];
const text = (parent: Element, name: string) =>
  elements(parent, name)
    .map((el) => el.textContent?.trim())
    .filter(Boolean)
    .join('、');
const truncate = (value: string) => Array.from(value).slice(0, 512).join('');

export async function readEpubPreview(file: File, signal: AbortSignal): Promise<EpubPreview> {
  const read = async (start: number, size: number) => {
    signal.throwIfAborted();
    if (start < 0 || size < 0 || start + size > file.size) throw invalid();
    const bytes = await file.slice(start, start + size).arrayBuffer();
    signal.throwIfAborted();
    return bytes;
  };
  const tail = new DataView(
    await read(Math.max(0, file.size - 65_557), Math.min(file.size, 65_557)),
  );
  let end = tail.byteLength - 22;
  while (
    end >= 0 &&
    (tail.getUint32(end, true) !== 0x06054b50 ||
      end + 22 + tail.getUint16(end + 20, true) !== tail.byteLength)
  )
    end--;
  if (end < 0 || tail.getUint16(end + 4, true) || tail.getUint16(end + 6, true)) throw invalid();
  const count = tail.getUint16(end + 10, true);
  const directorySize = tail.getUint32(end + 12, true);
  if (count > 10_000 || directorySize > 2 * 1024 * 1024) throw invalid();
  const directory = await read(tail.getUint32(end + 16, true), directorySize);
  const view = new DataView(directory);
  const entries = new Map<string, Entry>();
  let offset = 0;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > view.byteLength || view.getUint32(offset, true) !== 0x02014b50)
      throw invalid();
    const nameSize = view.getUint16(offset + 28, true);
    const next =
      offset +
      46 +
      nameSize +
      view.getUint16(offset + 30, true) +
      view.getUint16(offset + 32, true);
    if (next > view.byteLength) throw invalid();
    const name = safePath(decode(directory.slice(offset + 46, offset + 46 + nameSize)));
    if (entries.has(name)) throw invalid();
    entries.set(name, {
      offset: view.getUint32(offset + 42, true),
      compressed: view.getUint32(offset + 20, true),
      size: view.getUint32(offset + 24, true),
      method: view.getUint16(offset + 10, true),
      encrypted: Boolean(view.getUint16(offset + 8, true) & 1),
    });
    offset = next;
  }
  const extract = async (name: string, limit: number): Promise<Uint8Array> => {
    const entry = entries.get(safePath(name));
    if (
      !entry ||
      entry.encrypted ||
      entry.size > limit ||
      entry.compressed > limit ||
      ![0, 8].includes(entry.method)
    )
      throw invalid();
    const header = new DataView(await read(entry.offset, 30));
    if (header.getUint32(0, true) !== 0x04034b50) throw invalid();
    const start = entry.offset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
    if (start + entry.compressed > file.size) throw invalid();
    let stream = file.slice(start, start + entry.compressed).stream();
    if (entry.method === 8) stream = stream.pipeThrough(new DecompressionStream('deflate-raw'));
    const reader = stream.getReader();
    const cancel = () => {
      void reader.cancel().catch(() => {});
    };
    signal.addEventListener('abort', cancel, { once: true });
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        signal.throwIfAborted();
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > limit || size > entry.size) throw invalid();
        chunks.push(chunk.value);
      }
      signal.throwIfAborted();
      if (size !== entry.size) throw invalid();
      const bytes = new Uint8Array(size);
      let position = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, position);
        position += chunk.length;
      }
      return bytes;
    } finally {
      signal.removeEventListener('abort', cancel);
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  };
  const container = xml(await extract('META-INF/container.xml', 512 * 1024));
  const root = elements(container, 'rootfile')
    .find((el) => el.getAttribute('media-type') === 'application/oebps-package+xml')
    ?.getAttribute('full-path');
  if (!root) throw invalid();
  const opfPath = safePath(root);
  const opf = xml(await extract(opfPath, 2 * 1024 * 1024));
  const metadata = elements(opf, 'metadata')[0];
  if (!metadata) throw invalid();
  const result: EpubPreview = {
    title: truncate(text(metadata, 'title')) || file.name.replace(/\.epub$/i, ''),
    author: truncate(text(metadata, 'creator')) || null,
    cover: null,
  };
  const coverId = elements(metadata, 'meta')
    .find((el) => el.getAttribute('name') === 'cover')
    ?.getAttribute('content');
  const items = elements(opf, 'item');
  const cover =
    items.find((el) => el.getAttribute('properties')?.split(/\s+/).includes('cover-image')) ??
    items.find((el) => el.getAttribute('id') === coverId);
  const mediaType = cover?.getAttribute('media-type') ?? '';
  const href = cover?.getAttribute('href');
  if (href && /^image\/(?:jpeg|png|webp|gif|avif)$/.test(mediaType)) {
    try {
      const target = new URL(href, `https://epub-preview.invalid/${opfPath}`);
      if (target.origin === 'https://epub-preview.invalid') {
        const coverBytes = await extract(
          decodeURIComponent(target.pathname.slice(1)),
          8 * 1024 * 1024,
        );
        result.cover = new Blob([coverBytes as BlobPart], { type: mediaType });
      }
    } catch {
      signal.throwIfAborted();
    }
  }
  return result;
}
