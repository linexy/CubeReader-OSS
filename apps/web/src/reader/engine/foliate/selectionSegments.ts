/** Cache UTF-16 boundaries, using iteration because WebKit's containing() can merge the
 * preceding punctuation into an emoji segment at its exact start boundary. */
export function selectionSegments(granularity: 'word' | 'grapheme', locale?: string) {
  const segmenter = new Intl.Segmenter(locale, { granularity });
  const cache = new WeakMap<Text, { data: string; parts: Intl.SegmentData[] }>();
  return (node: Text) => {
    let entry = cache.get(node);
    if (!entry || entry.data !== node.data) {
      entry = { data: node.data, parts: Array.from(segmenter.segment(node.data)) };
      cache.set(node, entry);
    }
    const parts = entry.parts;
    return {
      containing(offset: number) {
        let low = 0;
        let high = parts.length;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (parts[middle]!.index <= offset) low = middle + 1;
          else high = middle;
        }
        const part = parts[low - 1];
        return part && offset < part.index + part.segment.length ? part : undefined;
      },
    };
  };
}
