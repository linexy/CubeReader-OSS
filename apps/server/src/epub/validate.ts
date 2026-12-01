import yauzl, { type Entry, type ZipFile } from 'yauzl';
import sharp from 'sharp';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { crc32 } from 'node:zlib';
import path from 'node:path';
import type { EpubLimits, EpubMetadata } from './types';
import { AppError, isStorageFailure } from '../utils/errors';
import { resolveEpubReference, safeZipPath } from './paths';
import { array, parseXml, record, validateXml, xmlText } from './xml';

// Small books avoid a filesystem round trip for every ZIP header and compressed chunk.
// Keep large uploads on the bounded streaming path in the 256 MiB validation worker.
const MEMORY_ARCHIVE_LIMIT = 32 * 1024 * 1024;
const limited = (name: string, limit: number): never => {
  throw new AppError('EPUB_RESOURCE_LIMIT', 413, 'EPUB 超出资源限制', {
    limit: name,
    maximum: limit,
  });
};
function invalid(message = 'EPUB 结构不完整或已损坏'): never {
  throw new AppError('INVALID_EPUB', 422, message);
}

export async function validateEpub(
  file: string,
  directory: string,
  limits: EpubLimits,
): Promise<EpubMetadata> {
  let zip: ZipFile | undefined;
  try {
    const bytes = (await stat(file)).size <= MEMORY_ARCHIVE_LIMIT ? await readFile(file) : null;
    zip = await new Promise<ZipFile>((resolve, reject) => {
      const options = {
        lazyEntries: true,
        autoClose: false,
        strictFileNames: true,
        validateEntrySizes: true,
      };
      const opened = (error: Error | null, archive?: ZipFile) =>
        error || !archive ? reject(error ?? new Error('ZIP open failed')) : resolve(archive);
      if (bytes) yauzl.fromBuffer(bytes, options, opened);
      else yauzl.open(file, options, opened);
    });
    const archive = zip;
    if (archive.entryCount > limits.zipMaxEntries) limited('ZIP_MAX_ENTRIES', limits.zipMaxEntries);
    let archiveFailure: Error | null = null;
    archive.on('error', (error) => {
      archiveFailure = error;
    });
    const entries = await new Promise<Map<string, Entry>>((resolve, reject) => {
      const result = new Map<string, Entry>();
      let declaredTotal = 0;
      let count = 0;
      archive.once('end', () => resolve(result));
      archive.once('error', reject);
      archive.on('entry', (entry: Entry) => {
        try {
          count++;
          if (count > limits.zipMaxEntries) limited('ZIP_MAX_ENTRIES', limits.zipMaxEntries);
          const name = safeZipPath(entry.fileName);
          if (
            result.has(name) ||
            entry.generalPurposeBitFlag & 1 ||
            ((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000 ||
            ![0, 8].includes(entry.compressionMethod)
          )
            invalid('EPUB 包含重复、加密或不安全的 ZIP 条目');
          if (entry.uncompressedSize > limits.zipMaxEntryBytes)
            limited('ZIP_MAX_ENTRY_MB', limits.zipMaxEntryBytes);
          declaredTotal += entry.uncompressedSize;
          if (declaredTotal > limits.zipMaxTotalBytes)
            limited('ZIP_MAX_TOTAL_UNCOMPRESSED_MB', limits.zipMaxTotalBytes);
          result.set(name, entry);
          archive.readEntry();
        } catch (error) {
          reject(error);
        }
      });
      archive.readEntry();
    });
    let totalActual = 0;
    const validated = new Set<string>();
    const xmlPaths = new Set<string>();
    const isXml = (name: string) =>
      /\.(?:xml|opf|ncx|xhtml|html|svg)$/i.test(name) || xmlPaths.has(name);
    const readEntry = async (
      name: string,
      capture: boolean,
      skipXmlValidation = false,
    ): Promise<Buffer> => {
      const entry = entries.get(name);
      if (!entry) return invalid('EPUB 引用的资源不存在');
      if (isXml(name) && entry.uncompressedSize > limits.zipMaxXmlBytes)
        limited('ZIP_MAX_XML_MB', limits.zipMaxXmlBytes);
      const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) =>
        archive.openReadStream(entry, (error, value) =>
          error || !value ? reject(error ?? new Error('ZIP stream failed')) : resolve(value),
        ),
      );
      let size = 0;
      let crc = 0;
      const chunks: Buffer[] = [];
      for await (const value of stream) {
        const chunk = value as Buffer;
        size += chunk.length;
        totalActual += chunk.length;
        if (size > limits.zipMaxEntryBytes) limited('ZIP_MAX_ENTRY_MB', limits.zipMaxEntryBytes);
        if (isXml(name) && size > limits.zipMaxXmlBytes)
          limited('ZIP_MAX_XML_MB', limits.zipMaxXmlBytes);
        if (totalActual > limits.zipMaxTotalBytes)
          limited('ZIP_MAX_TOTAL_UNCOMPRESSED_MB', limits.zipMaxTotalBytes);
        crc = crc32(chunk, crc);
        if (capture || isXml(name)) chunks.push(chunk);
      }
      if (archiveFailure || size !== entry.uncompressedSize || crc !== entry.crc32)
        invalid('EPUB ZIP 校验失败');
      validated.add(name);
      const result = Buffer.concat(chunks);
      if (isXml(name) && !skipXmlValidation) validateXml(result, name);
      return result;
    };
    if (
      !entries.has('mimetype') ||
      (await readEntry('mimetype', true)).toString('utf8').trim() !== 'application/epub+zip'
    )
      invalid('文件不是有效的 EPUB');
    const container = record(
      parseXml(await readEntry('META-INF/container.xml', true, true), 'META-INF/container.xml')
        .container,
    );
    const rootfiles = array(record(container.rootfiles).rootfile).map(record);
    const rootfile = rootfiles.find((r) => r['@_media-type'] === 'application/oebps-package+xml');
    const rootPath =
      rootfile && typeof rootfile['@_full-path'] === 'string'
        ? resolveEpubReference('', rootfile['@_full-path'])
        : null;
    if (!rootPath || !entries.has(rootPath)) invalid('EPUB 缺少有效 OPF');
    xmlPaths.add(rootPath);
    const pkg = record(parseXml(await readEntry(rootPath, true, true), rootPath).package);
    const metadata = record(pkg.metadata);
    const manifest = array(record(pkg.manifest).item).map(record);
    const spine = array(record(pkg.spine).itemref).map(record);
    if (!manifest.length || !spine.length) invalid('EPUB 缺少 manifest 或 spine');
    const items = new Map<
      string,
      { entry: string | null; mediaType: string; properties: string }
    >();
    for (const item of manifest) {
      const id = item['@_id'];
      const href = item['@_href'];
      const mediaType = item['@_media-type'];
      if (
        typeof id !== 'string' ||
        !id ||
        items.has(id) ||
        typeof href !== 'string' ||
        typeof mediaType !== 'string'
      )
        invalid('EPUB manifest 无效');
      const entry = resolveEpubReference(rootPath, href);
      if (entry && !entries.has(entry)) invalid('EPUB manifest 引用的文件不存在');
      if (entry && /xml|html/.test(mediaType)) xmlPaths.add(entry);
      items.set(id, { entry, mediaType, properties: String(item['@_properties'] ?? '') });
    }
    for (const ref of spine) {
      const idref = ref['@_idref'];
      const item = typeof idref === 'string' ? items.get(idref) : undefined;
      if (
        !item?.entry ||
        !['application/xhtml+xml', 'image/svg+xml', 'text/html'].includes(item.mediaType)
      )
        invalid('EPUB spine 引用无效');
    }
    const metaCover = array(metadata.meta)
      .map(record)
      .find((m) => m['@_name'] === 'cover')?.['@_content'];
    const cover =
      [...items.values()].find((item) => item.properties.split(/\s+/).includes('cover-image')) ??
      (typeof metaCover === 'string' ? items.get(metaCover) : undefined);
    const rasterCover =
      cover?.entry && /^image\/(?:jpeg|png|webp|gif|avif|tiff)$/.test(cover.mediaType)
        ? cover.entry
        : null;
    let coverBytes: Buffer | null = null;
    for (const name of entries.keys()) {
      if (validated.has(name)) continue;
      const bytes = await readEntry(name, name === rasterCover);
      if (name === rasterCover) coverBytes = bytes;
    }
    let hasCover = false;
    if (coverBytes) {
      try {
        const image = sharp(coverBytes, {
          limitInputPixels: limits.coverMaxInputPixels,
          animated: false,
          pages: 1,
        });
        const info = await image.metadata();
        if ((info.width ?? 0) * (info.height ?? 0) > limits.coverMaxInputPixels)
          limited('COVER_MAX_INPUT_PIXELS', limits.coverMaxInputPixels);
        if (
          info.format &&
          ['jpeg', 'png', 'webp', 'gif', 'avif', 'heif', 'tiff'].includes(info.format)
        ) {
          const output = await image
            .rotate()
            .resize({ width: 600, height: 900, fit: 'inside', withoutEnlargement: true })
            .webp({ quality: 82 })
            .toBuffer();
          await writeFile(path.join(directory, 'cover.webp'), output, { flag: 'wx', mode: 0o600 });
          hasCover = true;
        }
      } catch (error) {
        if (error instanceof AppError) throw error;
        if (error instanceof Error && /pixel limit/i.test(error.message))
          limited('COVER_MAX_INPUT_PIXELS', limits.coverMaxInputPixels);
        if (isStorageFailure(error))
          throw new AppError('STORAGE_UNAVAILABLE', 503, '封面文件无法写入');
        // Unsupported or corrupt optional raster covers fall back to the built-in cover.
      }
    }
    const truncated = (value: string, max = 512) => Array.from(value).slice(0, max).join('');
    const nullable = (value: unknown) => truncated(xmlText(value), 32768) || null;
    const identifiers = array(metadata.identifier);
    const primaryIdentifier =
      identifiers.find((id) => record(id)['@_id'] === pkg['@_unique-identifier']) ?? identifiers[0];
    return {
      title: truncated(xmlText(metadata.title)) || '未命名书籍',
      author: truncated(array(metadata.creator).map(xmlText).filter(Boolean).join('、')) || null,
      language: nullable(metadata.language),
      identifier: nullable(primaryIdentifier),
      publisher: nullable(metadata.publisher),
      hasCover,
    };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('INVALID_EPUB', 422, 'EPUB 结构不完整或已损坏');
  } finally {
    zip?.close();
  }
}
