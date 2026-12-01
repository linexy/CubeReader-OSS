import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { AppError } from '../utils/errors';

export function decodeXml(bytes: Buffer): string {
  try {
    const encoding =
      bytes[0] === 0xff && bytes[1] === 0xfe
        ? 'utf-16le'
        : bytes[0] === 0xfe && bytes[1] === 0xff
          ? 'utf-16be'
          : 'utf-8';
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw new AppError('INVALID_EPUB', 422, 'EPUB XML 字符编码无效');
  }
}

function hasForbiddenDeclaration(source: string): boolean {
  const declaration = /<!\s*(?:DOCTYPE|ENTITY)\b/iy;
  for (let offset = source.indexOf('<'); offset !== -1; offset = source.indexOf('<', offset + 1)) {
    // Markup-looking examples inside these XML lexical contexts are literal content.
    const [opener, terminator] = source.startsWith('<!--', offset)
      ? ['<!--', '-->']
      : source.startsWith('<![CDATA[', offset)
        ? ['<![CDATA[', ']]>']
        : source.startsWith('<?', offset)
          ? ['<?', '?>']
          : [null, null];
    if (opener && terminator) {
      const end = source.indexOf(terminator, offset + opener.length);
      if (end === -1) return false; // The XML validator reports the unterminated context.
      offset = end + terminator.length - 1;
      continue;
    }
    declaration.lastIndex = offset;
    if (declaration.test(source)) return true;
  }
  return false;
}

export function validateXml(bytes: Buffer, name = 'XML'): string {
  let source = decodeXml(bytes);
  // Ignore a prolog-only document type with no internal subset. Never pass its
  // external identifier to the parser or resolve a DTD. Preserve diagnostic lines.
  const prefixLength = source.match(/^(?:\s|<\?[\s\S]*?\?>|<!--[\s\S]*?-->)*/)?.[0].length ?? 0;
  const documentType = source
    .slice(prefixLength)
    .match(
      /^<!DOCTYPE\s+[A-Za-z_][\w.:-]*(?:\s+(?:SYSTEM\s+(?:"[^"<>]*"|'[^'<>]*')|PUBLIC\s+(?:"[^"<>]*"|'[^'<>]*')\s+(?:"[^"<>]*"|'[^'<>]*')))?\s*>/,
    )?.[0];
  if (documentType) {
    source =
      source.slice(0, prefixLength) +
      documentType.replace(/[^\r\n]/g, ' ') +
      source.slice(prefixLength + documentType.length);
  }
  const forbiddenDeclaration = hasForbiddenDeclaration(source);
  const validation = forbiddenDeclaration ? false : XMLValidator.validate(source);
  if (validation !== true) {
    const detail =
      typeof validation === 'object' && validation !== null && 'err' in validation
        ? String(
            (validation as { err: { line?: number; col?: number; msg?: string } }).err.msg ?? '',
          )
        : forbiddenDeclaration
          ? '包含 DTD 或实体声明'
          : '语法结构不完整';
    throw new AppError('INVALID_EPUB', 422, `EPUB XML 无效（${name}）：${detail}`);
  }
  return source;
}
export function parseXml(
  input: Buffer | string,
  name = 'XML',
  alreadyValidated = false,
): Record<string, unknown> {
  const invalidReference = () =>
    new AppError('INVALID_EPUB', 422, `EPUB XML 字符引用无效（${name}）`);
  const predefined: Record<string, string> = { amp: '&', lt: '<', gt: '>', apos: "'", quot: '"' };
  const source =
    typeof input === 'string' && alreadyValidated
      ? input
      : validateXml(typeof input === 'string' ? Buffer.from(input, 'utf8') : input, name);
  return new XMLParser({
    ignoreAttributes: false,
    removeNSPrefix: true,
    parseTagValue: false,
    trimValues: false,
    // Decode once, only in parser-recognized text/attributes. CDATA is deliberately left literal.
    processEntities: true,
    entityDecoder: {
      reset() {
        /* The character-reference decoder is stateless. */
      },
      setXmlVersion() {
        /* EPUB metadata uses the XML character repertoire below. */
      },
      addInputEntities() {
        throw invalidReference();
      },
      setExternalEntities() {
        throw invalidReference();
      },
      decode(text) {
        return text.replace(
          /&([a-zA-Z][a-zA-Z0-9]*|#(?:[0-9]+|x[0-9a-fA-F]+));/g,
          (_reference, entity: string) => {
            if (Object.hasOwn(predefined, entity)) return predefined[entity]!;
            if (!entity.startsWith('#')) throw invalidReference();
            const code = entity.startsWith('#x')
              ? parseInt(entity.slice(2), 16)
              : Number(entity.slice(1));
            if (
              ![9, 10, 13].includes(code) &&
              !(code >= 0x20 && code <= 0xd7ff) &&
              !(code >= 0xe000 && code <= 0xfffd) &&
              !(code >= 0x10000 && code <= 0x10ffff)
            )
              throw invalidReference();
            return String.fromCodePoint(code);
          },
        );
      },
    },
  }).parse(source) as Record<string, unknown>;
}
export const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
export const array = (value: unknown): unknown[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];
export function xmlText(value: unknown): string {
  if (Array.isArray(value)) return xmlText(value[0]);
  if (typeof value === 'string' || typeof value === 'number') return String(value).trim();
  if (value && typeof value === 'object') return xmlText(record(value)['#text']);
  return '';
}
