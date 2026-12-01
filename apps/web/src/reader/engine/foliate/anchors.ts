import { anchorFingerprint } from '../../anchors';
import type {
  ReaderAnchorInput,
  ReaderAnchorOutcome,
  ReaderAnchorResult,
  ReaderSession,
} from '../types';
import type { FoliateView } from './vendorTypes';
import { abortable } from './async';
import { normalizeText, quoteContext, textIndex } from './text';

interface Candidate {
  index: number;
  start: number;
  end: number;
}

/** Uses detached, sanitized chapter DOMs; never navigates or changes the user's search. */
export async function* resolveAnchors(
  view: FoliateView,
  inputs: readonly ReaderAnchorInput[],
  identity: { session: ReaderSession; engineVersion: string; transformVersion: string },
  signal: AbortSignal,
): AsyncIterable<ReaderAnchorResult> {
  const sections = view.book.sections;
  const documents = new Map<number, { doc: Document; mapped: ReturnType<typeof textIndex> }>();
  const load = async (index: number) => {
    signal.throwIfAborted();
    const cached = documents.get(index);
    if (cached) return cached;
    const doc = await abortable(sections[index]!.createDocument(), signal);
    signal.throwIfAborted();
    const value = { doc, mapped: textIndex(doc) };
    if (documents.size >= 3) documents.delete(documents.keys().next().value!);
    documents.set(index, value);
    return value;
  };
  const navigation = (target: string | null) => {
    if (!target) return undefined;
    try {
      const value = view.resolveNavigation(target);
      return value && sections[value.index] ? value : undefined;
    } catch {
      return undefined;
    }
  };
  const resolve = async (input: ReaderAnchorInput): Promise<ReaderAnchorOutcome> => {
    const exact = normalizeText(input.quoteExact);
    if (!exact) return { status: 'orphaned', reason: 'unresolvable' };
    const original = navigation(input.cfi);
    if (original?.anchor) {
      // An invalid CFI is recoverable. A temporary load failure is retried during quote lookup.
      try {
        const { doc, mapped } = await load(original.index);
        const range = original.anchor(doc);
        if (
          range &&
          typeof range !== 'number' &&
          'startContainer' in range &&
          mapped.quote(range)?.exact === exact
        )
          return {
            status: 'resolved',
            resolvedCfi: input.cfi,
            chapterHref: sections[original.index]!.id,
          };
      } catch {
        signal.throwIfAborted();
      }
    }
    const chapter = navigation(input.chapterHref);
    const scope = chapter ? [chapter.index] : sections.map((_, index) => index);
    let count = 0,
      contextualCount = 0;
    let first: Candidate | null = null,
      contextual: Candidate | null = null;
    for (const index of scope) {
      const { mapped } = await load(index);
      for (
        let start = mapped.text.indexOf(exact);
        start !== -1;
        start = mapped.text.indexOf(exact, start + 1)
      ) {
        signal.throwIfAborted();
        const candidate = { index, start, end: start + exact.length };
        first ??= candidate;
        count++;
        const context = quoteContext(mapped.text, start, candidate.end);
        if (
          (input.quotePrefix || input.quoteSuffix) &&
          (!input.quotePrefix ||
            (context.prefix ?? '').endsWith(normalizeText(input.quotePrefix))) &&
          (!input.quoteSuffix ||
            (context.suffix ?? '').startsWith(normalizeText(input.quoteSuffix)))
        ) {
          contextual ??= candidate;
          contextualCount++;
        }
        if (count % 512 === 0) await abortable(new Promise((done) => setTimeout(done, 0)), signal);
      }
      await abortable(new Promise((done) => setTimeout(done, 0)), signal);
    }
    const match = count === 1 ? first : contextualCount === 1 ? contextual : null;
    if (!match) return { status: 'orphaned', reason: count ? 'ambiguous' : 'not-found' };
    const { mapped } = await load(match.index);
    const range = mapped.range(match.start, match.end);
    if (mapped.quote(range)?.exact !== exact) return { status: 'orphaned', reason: 'unresolvable' };
    return {
      status: 'reanchored',
      resolvedCfi: view.getCFI(match.index, range),
      chapterHref: sections[match.index]!.id,
    };
  };
  for (const input of inputs.map((input) => ({ ...input }))) {
    signal.throwIfAborted();
    const fingerprint = await anchorFingerprint(input);
    signal.throwIfAborted();
    let result: ReaderAnchorOutcome;
    try {
      result = await resolve(input);
    } catch {
      signal.throwIfAborted();
      result = { status: 'error', code: 'ANCHOR_LOAD_FAILED', retryable: true };
    }
    signal.throwIfAborted();
    yield {
      ...identity,
      annotationId: input.annotationId,
      anchorFingerprint: fingerprint,
      ...result,
    };
  }
}
