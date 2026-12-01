import type { DictionaryEntry } from '@cubereader/shared';
import { XMLParser } from 'fast-xml-parser';

type HtmlNode = Record<string, unknown>;
const ignoredTags = new Set([
  'head',
  'link',
  'meta',
  'title',
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'svg',
  'canvas',
  'audio',
  'video',
  'img',
]);
const blockTags = new Set([
  'br',
  'hr',
  'p',
  'div',
  'li',
  'tr',
  'table',
  'section',
  'article',
  'h1',
  'h2',
  'h3',
  'h4',
]);
const parser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  allowBooleanAttributes: true,
  processEntities: true,
  htmlEntities: true,
  maxNestedTags: 64,
  transformTagName: (name) => name.toLowerCase(),
  unpairedTags: ['br', 'hr', 'link', 'meta', 'img', 'input', 'source', 'wbr', 'embed'],
  stopNodes: ['*.script', '*.style'],
});

function nodes(value: unknown): HtmlNode[] {
  return Array.isArray(value) ? (value as HtmlNode[]) : [];
}
function tagOf(node: HtmlNode): string {
  return Object.keys(node).find((key) => key !== ':@' && key !== '#text') ?? '';
}
function classes(node: HtmlNode): string[] {
  const attributes = node[':@'] as Record<string, unknown> | undefined;
  return typeof attributes?.['@_class'] === 'string' ? attributes['@_class'].split(/\s+/u) : [];
}
function textOf(tree: HtmlNode[]): string {
  return tree
    .map((node) => {
      if (typeof node['#text'] === 'string') return node['#text'];
      const tag = tagOf(node);
      return ignoredTags.has(tag) ? '' : textOf(nodes(node[tag]));
    })
    .join('');
}
function findClass(tree: HtmlNode[], className: string): HtmlNode[] | null {
  for (const node of tree) {
    const tag = tagOf(node);
    if (!tag || ignoredTags.has(tag)) continue;
    const children = nodes(node[tag]);
    if (classes(node).includes(className)) return children;
    const match = findClass(children, className);
    if (match) return match;
  }
  return null;
}
const compact = (value: string) => value.replace(/\s+/gu, ' ').trim();

/** Extract only text. Dictionary markup and resources never reach the browser. */
export function parseDictionaryEntry(key: string, html: string): DictionaryEntry {
  // Never let a dictionary introduce entities, DTDs, or external definitions.
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/iu.test(html)) throw new Error('不支持词条中的文档声明');
  const tree = nodes(parser.parse(html));
  const title = findClass(tree, 'title');
  const pronunciation = findClass(tree, 'py');
  const lines: string[] = [];
  let current = '';
  function finish() {
    const line = compact(current);
    if (line) lines.push(line);
    current = '';
  }
  function visit(children: HtmlNode[]) {
    for (const node of children) {
      if (typeof node['#text'] === 'string') {
        current += node['#text'];
        continue;
      }
      const tag = tagOf(node);
      const names = classes(node);
      if (
        !tag ||
        ignoredTags.has(tag) ||
        names.some((name) => ['title', 'metadata', 'py'].includes(name))
      )
        continue;
      const content = nodes(node[tag]);
      if (names.some((name) => name === 'lya' || name === 'lyb')) {
        const label = compact(textOf(content));
        if (label) current += `〔${label}〕`;
        continue;
      }
      if (blockTags.has(tag)) finish();
      visit(content);
      if (blockTags.has(tag)) finish();
      if (tag === 'td' || tag === 'th') current += ' ';
      if (names.includes('usage-t')) current += '：';
    }
  }
  visit(tree);
  finish();
  return {
    headword: (title && compact(textOf(title))) || key,
    pinyin: (pronunciation && compact(textOf(pronunciation))) || null,
    definitions: lines,
  };
}
