import type { WikipediaLookup, WikipediaMode } from '@cubereader/shared';
import { z } from 'zod';
import serverPackage from '../../package.json' with { type: 'json' };
import { AppError } from '../utils/errors';

const API_URL = 'https://zh.wikipedia.org/w/api.php';
const REQUEST_TIMEOUT_MS = 6_000;
const CACHE_LIMIT = 128;
const ARTICLE_TTL_MS = 24 * 60 * 60 * 1_000;
const OTHER_TTL_MS = 60 * 60 * 1_000;

const TitleSchema = z.string().trim().min(1).max(512);
const VariantTitlesSchema = z.object({ 'zh-hans': TitleSchema.optional() }).optional();
const RedirectSchema = z.object({ from: TitleSchema, to: TitleSchema });
const LookupResponseSchema = z.object({
  query: z.object({
    redirects: z.array(RedirectSchema).max(25).optional(),
    pages: z
      .array(
        z.object({
          pageid: z.number().int().positive().optional(),
          ns: z.number().int(),
          title: TitleSchema,
          varianttitles: VariantTitlesSchema,
          missing: z.boolean().optional(),
          invalid: z.boolean().optional(),
          extract: z.string().max(20_000).optional(),
          pageprops: z.record(z.string(), z.unknown()).optional(),
        }),
      )
      .length(1),
  }),
});
const SearchResponseSchema = z
  .object({
    batchcomplete: z.literal(true).optional(),
    query: z
      .object({
        pages: z
          .array(
            z.object({
              ns: z.number().int(),
              title: TitleSchema,
              index: z.number().int().positive(),
              varianttitles: VariantTitlesSchema,
            }),
          )
          .max(50),
      })
      .optional(),
  })
  .refine((response) => response.query !== undefined || response.batchcomplete === true);

function unavailable(): AppError {
  return new AppError('WIKIPEDIA_UNAVAILABLE', 503, '维基百科暂不可用，请稍后重试');
}

function articleUrl(title: string): string {
  return `https://zh.wikipedia.org/zh-hans/${encodeURIComponent(title.replaceAll(' ', '_'))}`;
}

function redirectedFrom(title: string, redirects: z.infer<typeof RedirectSchema>[]): string | null {
  const destinations = new Map(redirects.map(({ from, to }) => [from, to]));
  for (const redirect of redirects) {
    const visited = new Set<string>();
    let current = redirect.from;
    while (!visited.has(current)) {
      if (current === title) return redirect.from;
      visited.add(current);
      const next = destinations.get(current);
      if (!next) break;
      current = next;
    }
  }
  return null;
}

async function request(parameters: Record<string, string>, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted();
  const url = new URL(API_URL);
  url.search = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    variant: 'zh-hans',
    uselang: 'zh-hans',
    ...parameters,
  }).toString();
  const response = await fetch(url, {
    signal,
    redirect: 'error',
    headers: {
      Accept: 'application/json',
      'User-Agent': `CubeReader/${serverPackage.version} (self-hosted reader; interactive Wikipedia lookup)`,
    },
  });
  if (!response.ok) throw unavailable();
  const body: unknown = await response.json();
  if (!body || typeof body !== 'object' || Array.isArray(body) || 'error' in body)
    throw unavailable();
  return body;
}

export class Wikipedia {
  private readonly cache = new Map<string, { expiresAt: number; value: WikipediaLookup }>();

  private async search(
    query: string,
    signal: AbortSignal,
    disambiguationTitle?: string,
  ): Promise<WikipediaLookup> {
    const searchTerm = disambiguationTitle
      ? disambiguationTitle.replace(/\s*[（(]消歧[义義][)）]$/u, '')
      : query;
    // Quote the selection as a literal title phrase, not arbitrary CirrusSearch syntax.
    const literal = searchTerm.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
    const response = SearchResponseSchema.parse(
      await request(
        {
          generator: 'search',
          gsrsearch: `intitle:"${literal}"`,
          gsrnamespace: '0',
          gsrlimit: disambiguationTitle ? '4' : '3',
          prop: 'info',
          inprop: 'varianttitles',
        },
        signal,
      ),
    );
    const seen = new Set<string>();
    const choices: { title: string; displayTitle: string; url: string }[] = [];
    // Generator pages arrive in page-ID order; index preserves search relevance.
    for (const result of (response.query?.pages ?? []).sort((a, b) => a.index - b.index)) {
      if (result.ns !== 0 || result.title === disambiguationTitle || seen.has(result.title))
        continue;
      seen.add(result.title);
      choices.push({
        title: result.title,
        displayTitle: result.varianttitles?.['zh-hans'] ?? result.title,
        url: articleUrl(result.title),
      });
      if (choices.length === 3) break;
    }
    return choices.length
      ? {
          kind: 'choices',
          query,
          reason: disambiguationTitle ? 'disambiguation' : 'search',
          choices,
        }
      : { kind: 'missing', query };
  }

  private async resolve(query: string, signal: AbortSignal): Promise<WikipediaLookup> {
    const response = LookupResponseSchema.parse(
      await request(
        {
          // MediaWiki's alternate separator keeps a literal pipe from querying multiple titles.
          titles: query.includes('|') ? `\u001f${query}` : query,
          redirects: '1',
          converttitles: '1',
          prop: 'extracts|pageprops|info',
          inprop: 'varianttitles',
          exintro: '1',
          explaintext: '1',
          exchars: '600',
          ppprop: 'disambiguation',
        },
        signal,
      ),
    );
    const page = response.query.pages[0]!;
    if (page.missing || page.invalid || page.ns !== 0) return this.search(query, signal);
    if (!page.pageid) throw unavailable();
    if (page.pageprops && Object.hasOwn(page.pageprops, 'disambiguation'))
      return this.search(query, signal, page.title);
    if (page.extract === undefined) throw unavailable();
    const characters = Array.from(page.extract.trim());
    const extract =
      characters.length > 600 ? `${characters.slice(0, 599).join('')}…` : characters.join('');
    return {
      kind: 'article',
      query,
      article: {
        title: page.title,
        displayTitle: page.varianttitles?.['zh-hans'] ?? page.title,
        extract,
        url: articleUrl(page.title),
        redirectedFrom: redirectedFrom(page.title, response.query.redirects ?? []),
      },
    };
  }

  async lookup(
    query: string,
    mode: WikipediaMode = 'lookup',
    signal?: AbortSignal,
  ): Promise<WikipediaLookup> {
    if (signal?.aborted) throw unavailable();
    const key = `${mode}\u0000${query}`;
    const cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key);
      if (cached.expiresAt > Date.now()) {
        this.cache.set(key, cached);
        return structuredClone(cached.value);
      }
    }

    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(abort, REQUEST_TIMEOUT_MS);
    timeout.unref();
    try {
      const result =
        mode === 'search'
          ? await this.search(query, controller.signal)
          : await this.resolve(query, controller.signal);
      controller.signal.throwIfAborted();
      this.cache.delete(key);
      this.cache.set(key, {
        expiresAt: Date.now() + (result.kind === 'article' ? ARTICLE_TTL_MS : OTHER_TTL_MS),
        value: result,
      });
      if (this.cache.size > CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value!);
      return structuredClone(result);
    } catch {
      // No transport details or filesystem-shaped errors escape into the app's storage handler.
      throw unavailable();
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
    }
  }
}
