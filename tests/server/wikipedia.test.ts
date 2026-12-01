import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Wikipedia } from '../../apps/server/src/dictionary/Wikipedia';
import { AppError } from '../../apps/server/src/utils/errors';

const fetchMock = vi.fn<typeof fetch>();
const unavailable = { code: 'WIKIPEDIA_UNAVAILABLE', status: 503 };

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function article(title = '相对论', extra: Record<string, unknown> = {}): Response {
  return json({
    query: {
      pages: [{ pageid: 6907, ns: 0, title, extract: '关于时空和引力的理论。', ...extra }],
    },
  });
}

function missing(title = '未收录'): Response {
  return json({ query: { pages: [{ ns: 0, title, missing: true }] } });
}

function choices(titles: string[]): Response {
  return json(
    titles.length
      ? { query: { pages: titles.map((title, index) => ({ ns: 0, title, index: index + 1 })) } }
      : { batchcomplete: true },
  );
}

function parameters(call = 0): URLSearchParams {
  return new URL(String(fetchMock.mock.calls[call]![0])).searchParams;
}

function pendingRequest(): void {
  fetchMock.mockImplementation(
    (_input, init) =>
      new Promise((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
      }),
  );
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Wikipedia lookup', () => {
  it('uses the simplified display title without changing the canonical article identity', async () => {
    fetchMock.mockResolvedValueOnce(
      article('蘋果公司', {
        extract: '苹果公司是一家科技公司。',
        varianttitles: { 'zh-hans': '苹果公司' },
      }),
    );
    await expect(new Wikipedia().lookup('蘋果公司')).resolves.toMatchObject({
      query: '蘋果公司',
      article: {
        title: '蘋果公司',
        displayTitle: '苹果公司',
        extract: '苹果公司是一家科技公司。',
        url: 'https://zh.wikipedia.org/zh-hans/%E8%98%8B%E6%9E%9C%E5%85%AC%E5%8F%B8',
      },
    });
    expect(parameters().get('variant')).toBe('zh-hans');
    expect(parameters().get('uselang')).toBe('zh-hans');
    expect(parameters().get('inprop')).toBe('varianttitles');
  });

  it('preserves search rank and distinct canonical titles when simplified labels coincide', async () => {
    fetchMock.mockResolvedValueOnce(
      json({
        query: {
          pages: [
            { ns: 0, title: '乙', index: 2, varianttitles: { 'zh-hans': '同名' } },
            { ns: 0, title: '甲', index: 1, varianttitles: { 'zh-hans': '同名' } },
          ],
        },
      }),
    );
    await expect(new Wikipedia().lookup('词语', 'search')).resolves.toMatchObject({
      kind: 'choices',
      choices: [
        { title: '甲', displayTitle: '同名' },
        { title: '乙', displayTitle: '同名' },
      ],
    });
    expect(parameters().get('generator')).toBe('search');
    expect(parameters().get('variant')).toBe('zh-hans');
    expect(parameters().get('inprop')).toBe('varianttitles');
  });

  it('rejects a malformed search response instead of treating it as no matches', async () => {
    fetchMock.mockResolvedValueOnce(json({}));
    await expect(new Wikipedia().lookup('词语', 'search')).rejects.toMatchObject(unavailable);
  });

  it('requests only the selected title and returns a plain introduction with its own source URL', async () => {
    fetchMock.mockResolvedValueOnce(
      article('相对论', {
        fullurl: 'https://untrusted.example/article',
        html: '<script>untrusted()</script>',
      }),
    );
    await expect(new Wikipedia().lookup('相对论')).resolves.toEqual({
      kind: 'article',
      query: '相对论',
      article: {
        title: '相对论',
        displayTitle: '相对论',
        extract: '关于时空和引力的理论。',
        url: 'https://zh.wikipedia.org/zh-hans/%E7%9B%B8%E5%AF%B9%E8%AE%BA',
        redirectedFrom: null,
      },
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(new URL(String(url)).origin).toBe('https://zh.wikipedia.org');
    expect(new URL(String(url)).pathname).toBe('/w/api.php');
    expect(Object.fromEntries(parameters())).toEqual({
      action: 'query',
      format: 'json',
      formatversion: '2',
      variant: 'zh-hans',
      uselang: 'zh-hans',
      titles: '相对论',
      redirects: '1',
      converttitles: '1',
      prop: 'extracts|pageprops|info',
      inprop: 'varianttitles',
      exintro: '1',
      explaintext: '1',
      exchars: '600',
      ppprop: 'disambiguation',
    });
    expect(init).toMatchObject({ redirect: 'error', signal: expect.any(AbortSignal) });
    expect(new Headers(init?.headers).get('User-Agent')).toMatch(/^CubeReader\/[\d.]+ /u);
    expect(new Headers(init?.headers).has('Cookie')).toBe(false);
    expect(new Headers(init?.headers).has('Authorization')).toBe(false);
  });

  it('keeps the actual article title and actual redirect source after variant conversion', async () => {
    fetchMock.mockResolvedValueOnce(
      json({
        query: {
          converted: [{ from: '参差', to: '參差' }],
          redirects: [{ from: '參差', to: '排簫' }],
          pages: [{ pageid: 751764, ns: 0, title: '排簫', extract: '一种吹奏乐器。' }],
        },
      }),
    );
    await expect(new Wikipedia().lookup('参差')).resolves.toMatchObject({
      kind: 'article',
      query: '参差',
      article: { title: '排簫', redirectedFrom: '參差' },
    });
  });

  it('does not label title normalization or variant conversion alone as a redirect', async () => {
    fetchMock.mockResolvedValueOnce(
      json({
        query: {
          normalized: [{ from: '電腦', to: '電腦' }],
          converted: [{ from: '电脑', to: '電腦' }],
          pages: [{ pageid: 23, ns: 0, title: '電腦', extract: '一种电子设备。' }],
        },
      }),
    );
    await expect(new Wikipedia().lookup('电脑')).resolves.toMatchObject({
      article: { title: '電腦', redirectedFrom: null },
    });
  });

  it('only follows real redirect chains that reach the returned article', async () => {
    fetchMock.mockResolvedValueOnce(
      json({
        query: {
          redirects: [
            { from: '无关甲', to: '无关乙' },
            { from: '无关乙', to: '无关甲' },
            { from: '别名', to: '旧名' },
            { from: '旧名', to: '现名' },
          ],
          pages: [{ pageid: 23, ns: 0, title: '现名', extract: '概念简介。' }],
        },
      }),
    );
    await expect(new Wikipedia().lookup('别名')).resolves.toMatchObject({
      article: { title: '现名', redirectedFrom: '别名' },
    });
  });

  it('bounds the introduction without splitting supplementary Unicode characters', async () => {
    fetchMock.mockResolvedValueOnce(article('测试', { extract: '𠮷'.repeat(700) }));
    const result = await new Wikipedia().lookup('测试');
    expect(result.kind).toBe('article');
    if (result.kind !== 'article') return;
    expect(Array.from(result.article.extract)).toHaveLength(600);
    expect(result.article.extract).toBe(`${'𠮷'.repeat(599)}…`);
  });

  it('shows at most three distinct article candidates instead of selecting the first search hit', async () => {
    fetchMock.mockResolvedValueOnce(missing('苹果术语')).mockResolvedValueOnce(
      json({
        query: {
          pages: [
            { ns: 0, title: '苹果' },
            { ns: 0, title: '苹果' },
            { ns: 6, title: 'File:苹果.jpg' },
            { ns: 0, title: '蘋果公司' },
            { ns: 0, title: '苹果 (电影)' },
            { ns: 0, title: '其他条目' },
          ].map((page, index) => ({ ...page, index: index + 1 })),
        },
      }),
    );
    const result = await new Wikipedia().lookup('苹果术语');
    expect(result).toEqual({
      kind: 'choices',
      query: '苹果术语',
      reason: 'search',
      choices: ['苹果', '蘋果公司', '苹果 (电影)'].map((title) => ({
        title,
        displayTitle: title,
        url: `https://zh.wikipedia.org/zh-hans/${encodeURIComponent(title.replaceAll(' ', '_'))}`,
      })),
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(parameters(1).get('gsrsearch')).toBe('intitle:"苹果术语"');
    expect(parameters(1).get('gsrnamespace')).toBe('0');
    expect(parameters(1).get('gsrlimit')).toBe('3');
    expect(parameters(1).get('variant')).toBe('zh-hans');
    expect(parameters(1).get('inprop')).toBe('varianttitles');
    expect(parameters(1).has('gsrwhat')).toBe(false);
  });

  it('recognizes an empty-string disambiguation property and avoids suggesting the same page again', async () => {
    fetchMock
      .mockResolvedValueOnce(article('苹果 (消歧义)', { pageprops: { disambiguation: '' } }))
      .mockResolvedValueOnce(choices(['苹果 (消歧义)', '苹果', '蘋果公司']));
    await expect(new Wikipedia().lookup('蘋果 (消歧義)')).resolves.toMatchObject({
      kind: 'choices',
      query: '蘋果 (消歧義)',
      reason: 'disambiguation',
      choices: [{ title: '苹果' }, { title: '蘋果公司' }],
    });
    expect(parameters(1).get('gsrsearch')).toBe('intitle:"苹果"');
  });

  it('returns missing when neither the title nor title search has a result', async () => {
    fetchMock.mockResolvedValueOnce(missing()).mockResolvedValueOnce(choices([]));
    await expect(new Wikipedia().lookup('未收录')).resolves.toEqual({
      kind: 'missing',
      query: '未收录',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('excludes non-article namespaces from both lookup and fallback results', async () => {
    fetchMock
      .mockResolvedValueOnce(article('File:苹果.jpg', { ns: 6 }))
      .mockResolvedValueOnce(
        json({ query: { pages: [{ ns: 6, title: 'File:苹果.jpg', index: 1 }] } }),
      );
    await expect(new Wikipedia().lookup('File:苹果.jpg')).resolves.toMatchObject({
      kind: 'missing',
    });
  });

  it('lets the user request related titles explicitly and escapes embedded search syntax', async () => {
    fetchMock.mockResolvedValueOnce(choices(['测试条目']));
    const query = '苹果" OR intitle:其他\\名称';
    await expect(new Wikipedia().lookup(query, 'search')).resolves.toMatchObject({
      kind: 'choices',
      query,
      reason: 'search',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(parameters().has('titles')).toBe(false);
    expect(parameters().get('gsrsearch')).toBe('intitle:"苹果\\" OR intitle:其他\\\\名称"');
  });

  it('does not interpret a literal pipe in a selection as multiple API titles', async () => {
    fetchMock.mockResolvedValueOnce(missing('甲|乙')).mockResolvedValueOnce(choices([]));
    await new Wikipedia().lookup('甲|乙');
    expect(parameters().get('titles')).toBe('\u001f甲|乙');
  });
});

describe('Wikipedia failures and cancellation', () => {
  it.each([
    ['HTTP failure', () => json({}, 503)],
    ['rate limiting', () => json({}, 429)],
    ['HTTP 200 API error', () => json({ error: { code: 'search-title-disabled' } })],
    ['non-JSON body', () => new Response('<html>upstream error</html>')],
    ['missing query result', () => json({ batchcomplete: true })],
    ['invalid page data', () => article('相对论', { extract: 42 })],
    ['incomplete extract', () => article('相对论', { extract: undefined })],
  ])('wraps %s as an encyclopedia error without caching it', async (_name, response) => {
    fetchMock.mockResolvedValueOnce(response()).mockResolvedValueOnce(article());
    const wikipedia = new Wikipedia();
    await expect(wikipedia.lookup('相对论')).rejects.toMatchObject(unavailable);
    await expect(wikipedia.lookup('相对论')).resolves.toMatchObject({ kind: 'article' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    Object.assign(new Error('private/local/path: denied'), { code: 'EACCES' }),
    Object.assign(new Error('private database details'), { code: 'SQLITE_IOERR' }),
    new AppError('STORAGE_UNAVAILABLE', 503, 'private storage details'),
  ])('isolates transport exceptions from storage health and hides their details', async (error) => {
    fetchMock.mockRejectedValueOnce(error);
    await expect(new Wikipedia().lookup('相对论')).rejects.toMatchObject({
      ...unavailable,
      message: '维基百科暂不可用，请稍后重试',
      details: null,
    });
  });

  it('applies one six-second deadline across the exact lookup and fallback search', async () => {
    vi.useFakeTimers();
    pendingRequest();
    fetchMock.mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve(missing()), 4_000)),
    );
    const result = new Wikipedia().lookup('未收录');
    const rejection = expect(result).rejects.toMatchObject(unavailable);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]![1]!.signal).toBe(fetchMock.mock.calls[1]![1]!.signal);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(fetchMock.mock.calls[1]![1]!.signal!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await rejection;
    expect(fetchMock.mock.calls[1]![1]!.signal!.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts the active fetch when its caller cancels and allows a fresh retry', async () => {
    vi.useFakeTimers();
    pendingRequest();
    const controller = new AbortController();
    const wikipedia = new Wikipedia();
    const result = wikipedia.lookup('相对论', 'lookup', controller.signal);
    const rejection = expect(result).rejects.toMatchObject(unavailable);
    controller.abort();
    await rejection;
    expect(fetchMock.mock.calls[0]![1]!.signal!.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    fetchMock.mockResolvedValueOnce(article());
    await expect(wikipedia.lookup('相对论')).resolves.toMatchObject({ kind: 'article' });
  });

  it('does not fetch or reuse cache for an already-cancelled request', async () => {
    fetchMock.mockResolvedValueOnce(article());
    const wikipedia = new Wikipedia();
    await wikipedia.lookup('相对论');
    await expect(wikipedia.lookup('相对论', 'lookup', AbortSignal.abort())).rejects.toMatchObject(
      unavailable,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('Wikipedia cache', () => {
  it.each([
    ['article', 24 * 60 * 60 * 1_000],
    ['choices', 60 * 60 * 1_000],
    ['missing', 60 * 60 * 1_000],
  ] as const)('expires cached %s results after their intended lifetime', async (kind, ttl) => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    fetchMock.mockImplementation(async (input) => {
      const params = new URL(String(input)).searchParams;
      if (params.has('titles')) return kind === 'article' ? article() : missing();
      return choices(kind === 'choices' ? ['相关条目'] : []);
    });
    const wikipedia = new Wikipedia();
    expect((await wikipedia.lookup('测试')).kind).toBe(kind);
    const initialCalls = fetchMock.mock.calls.length;
    vi.setSystemTime(ttl - 1);
    expect((await wikipedia.lookup('测试')).kind).toBe(kind);
    expect(fetchMock).toHaveBeenCalledTimes(initialCalls);
    vi.setSystemTime(ttl);
    expect((await wikipedia.lookup('测试')).kind).toBe(kind);
    expect(fetchMock).toHaveBeenCalledTimes(initialCalls * 2);
  });

  it('keeps an explicit related search separate from the cached exact article', async () => {
    fetchMock.mockResolvedValueOnce(article()).mockResolvedValueOnce(choices(['狭义相对论']));
    const wikipedia = new Wikipedia();
    expect((await wikipedia.lookup('相对论')).kind).toBe('article');
    expect((await wikipedia.lookup('相对论', 'search')).kind).toBe('choices');
    expect((await wikipedia.lookup('相对论')).kind).toBe('article');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('bounds the cache at 128 entries while retaining recently used queries', async () => {
    fetchMock.mockImplementation(async (input) =>
      article(new URL(String(input)).searchParams.get('titles')!),
    );
    const wikipedia = new Wikipedia();
    for (let index = 0; index < 128; index++) await wikipedia.lookup(`词${index}`);
    await wikipedia.lookup('词0');
    await wikipedia.lookup('词128');
    await wikipedia.lookup('词0');
    expect(fetchMock).toHaveBeenCalledTimes(129);
    await wikipedia.lookup('词1');
    expect(fetchMock).toHaveBeenCalledTimes(130);
  });

  it('does not let a caller mutate a later cached result', async () => {
    fetchMock.mockResolvedValueOnce(article());
    const wikipedia = new Wikipedia();
    const first = await wikipedia.lookup('相对论');
    if (first.kind !== 'article') throw new Error('expected an article');
    first.article.title = '修改过的标题';
    first.article.url = 'https://untrusted.example';
    await expect(wikipedia.lookup('相对论')).resolves.toMatchObject({
      article: {
        title: '相对论',
        url: 'https://zh.wikipedia.org/zh-hans/%E7%9B%B8%E5%AF%B9%E8%AE%BA',
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
