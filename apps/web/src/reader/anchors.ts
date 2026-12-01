import { canonicalJson, type AnnotationValue } from '@cubereader/shared';
import type { ReaderAnchorInput } from './engine/types';

export const anchorInput = (value: AnnotationValue): ReaderAnchorInput => ({
  annotationId: value.id,
  cfi: value.cfi,
  chapterHref: value.chapterHref,
  quoteExact: value.quoteExact,
  quotePrefix: value.quotePrefix,
  quoteSuffix: value.quoteSuffix,
});
export const anchorIdentity = (input: ReaderAnchorInput) =>
  canonicalJson([
    input.cfi,
    input.chapterHref,
    input.quoteExact,
    input.quotePrefix,
    input.quoteSuffix,
  ]);
export async function anchorFingerprint(input: ReaderAnchorInput): Promise<string> {
  const bytes = new TextEncoder().encode(anchorIdentity(input));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (value) =>
    value.toString(16).padStart(2, '0'),
  ).join('');
}
