export const TTS_MAX_CHARACTERS = 200;
export interface TtsTextSegment {
  text: string;
  start: number;
  end: number;
}

const abbreviations = new Set([
  'mr',
  'mrs',
  'ms',
  'dr',
  'prof',
  'sr',
  'jr',
  'st',
  'vs',
  'etc',
  'eg',
  'ie',
  'am',
  'pm',
  'no',
  'fig',
  'vol',
  'inc',
  'ltd',
  'us',
  'uk',
]);
const closers = /[”’」』）》〉】\]）)"']/u;
function fullStop(text: string, index: number) {
  const before = text[index - 1] ?? '',
    after = text[index + 1] ?? '';
  if (/\d/u.test(before) && /\d/u.test(after)) return false;
  // Domain names, decimal dates and dotted abbreviations stay intact.
  if (/[\p{L}\p{N}]/u.test(before) && /[\p{L}\p{N}]/u.test(after)) return false;
  const word =
    /([a-z](?:[a-z.]*)?)\.$/iu.exec(text.slice(Math.max(0, index - 32), index + 1))?.[1] ?? '';
  if (abbreviations.has(word.replaceAll('.', '').toLowerCase())) return false;
  if (/^[a-z]$/iu.test(word) && /^\s*[a-z]/iu.test(text.slice(index + 1))) return false;
  return true;
}

/** Sentence boundaries preserve DOM-compatible UTF-16 offsets; limits count Unicode characters. */
export function splitTtsText(text: string): TtsTextSegment[] {
  const segments: TtsTextSegment[] = [];
  const append = (start: number, end: number) => {
    const value = text.slice(start, end);
    // Do not send ornamental separators or emoji-only paragraphs to online synthesis.
    if (/[\p{L}\p{N}]/u.test(value)) segments.push({ text: value, start, end });
  };
  const push = (from: number, to: number) => {
    while (from < to && /\s/u.test(text[from]!)) from++;
    while (to > from && /\s/u.test(text[to - 1]!)) to--;
    if (from === to) return;
    let start = from;
    const chars = Array.from(text.slice(from, to));
    let position = 0;
    while (start < to) {
      const remaining = chars.length - position;
      if (remaining <= 100) {
        append(start, to);
        return;
      }
      let split = 0;
      for (let i = 39; i < Math.min(100, remaining); i++)
        if (/[，,、；;：:]/u.test(chars[position + i]!)) split = i + 1;
      if (!split)
        for (let i = 39; i < Math.min(100, remaining); i++)
          if (/\s/u.test(chars[position + i]!)) split = i + 1;
      if (!split && remaining <= TTS_MAX_CHARACTERS) split = remaining;
      if (!split) {
        // Prefer a complete word after the target size, within the hard ceiling.
        for (let i = 100; i < Math.min(TTS_MAX_CHARACTERS, remaining); i++)
          if (/\s/u.test(chars[position + i]!)) {
            split = i + 1;
            break;
          }
        if (!split) split = TTS_MAX_CHARACTERS;
      }
      const end = start + chars.slice(position, position + split).join('').length;
      let trimmedEnd = end;
      while (trimmedEnd > start && /\s/u.test(text[trimmedEnd - 1]!)) trimmedEnd--;
      if (trimmedEnd > start) append(start, trimmedEnd);
      start = end;
      position += split;
      while (start < to && /\s/u.test(chars[position]!)) {
        start += chars[position]!.length;
        position++;
      }
    }
  };
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (/\r|\n/u.test(char)) {
      push(start, i);
      start = i + 1;
    } else if (/[。！？!?]/u.test(char) || (char === '.' && fullStop(text, i))) {
      let end = i + 1;
      while (end < text.length && (/[。！？!?.]/u.test(text[end]!) || closers.test(text[end]!)))
        end++;
      push(start, end);
      i = end - 1;
      start = end;
    }
  }
  push(start, text.length);
  return segments;
}
