export const normalizeText = (text: string) => text.replace(/\s+/gu, ' ').trim();
export const quoteContext = (text: string, start: number, end: number) => ({
  exact: text.slice(start, end),
  prefix: Array.from(text.slice(0, start).trimEnd()).slice(-64).join('') || null,
  suffix: Array.from(text.slice(end).trimStart()).slice(0, 64).join('') || null,
});

interface TextIndex {
  text: string;
  quote(range: Range): ReturnType<typeof quoteContext> | null;
  range(start: number, end: number): Range;
}
const cachedIndices = new WeakMap<Document, TextIndex>();

/** Normalize whitespace while retaining UTF-16 DOM boundaries (including surrogate pairs). */
export function textIndex(doc: Document): TextIndex {
  if (!doc.body) {
    return {
      text: '',
      quote: () => null,
      range: () => {
        throw new Error('文字位置无效');
      },
    };
  }
  const existing = cachedIndices.get(doc);
  if (existing) return existing;
  const starts: { node: Text; offset: number }[] = [];
  const ends: { node: Text; offset: number }[] = [];
  let text = '';
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest('script,style,noscript,[data-touch-selection-overlay]')
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    for (let i = 0; i < node.length; i++) {
      const char = node.data[i]!;
      if (/\s/u.test(char)) {
        if (!text.length) continue;
        if (text.endsWith(' ')) {
          ends[ends.length - 1] = { node, offset: i + 1 };
          continue;
        }
        text += ' ';
      } else text += char;
      starts.push({ node, offset: i });
      ends.push({ node, offset: i + 1 });
    }
  }
  if (text.endsWith(' ')) {
    text = text.slice(0, -1);
    starts.pop();
    ends.pop();
  }
  const index: TextIndex = {
    text,
    quote(range: Range) {
      if (range.collapsed || !doc.body || !doc.body.contains(range.commonAncestorContainer))
        return null;
      // Binary search start & end boundaries in O(log N) instead of O(N) DOM comparePoint calls.
      let low = 0,
        high = starts.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (range.comparePoint(starts[mid]!.node, starts[mid]!.offset) < 0) low = mid + 1;
        else high = mid;
      }
      let start = low;
      low = start;
      high = ends.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (range.comparePoint(ends[mid]!.node, ends[mid]!.offset) <= 0) low = mid + 1;
        else high = mid;
      }
      let end = low;
      while (text[start] === ' ' && start < end) start++;
      while (text[end - 1] === ' ' && end > start) end--;
      return end > start ? quoteContext(text, start, end) : null;
    },
    range(start: number, end: number) {
      const a = starts[start],
        b = ends[end - 1];
      if (!a || !b) throw new Error('文字位置无效');
      const range = doc.createRange();
      range.setStart(a.node, a.offset);
      range.setEnd(b.node, b.offset);
      return range;
    },
  };
  cachedIndices.set(doc, index);
  return index;
}
