import {
  ApiErrorSchema,
  ReadingTimeResponseSchema,
  DictionaryLookupSchema,
  WikipediaLookupSchema,
  type WikipediaMode,
  type ReadingTimeRequest,
  AuthStatusSchema,
  BookSchema,
  BootstrapResponseSchema,
  SyncResponseSchema,
  type SyncRequest,
  type Book,
  type UpdateBookRequest,
} from '@cubereader/shared';
import { z, type ZodType } from 'zod';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly details: unknown,
    readonly epoch: string | null,
  ) {
    super(message);
  }
}
export class ConnectionError extends Error {
  constructor() {
    super('暂时无法连接服务器，已保存的书架仍可查看');
  }
}
interface ApiResult<T> {
  data: T;
  epoch: string | null;
  status: number;
}
function decode<T>(
  status: number,
  json: unknown,
  epoch: string | null,
  schema: ZodType<T>,
): ApiResult<T> {
  if (status < 200 || status >= 300) {
    const parsed = ApiErrorSchema.safeParse(json);
    if (parsed.success)
      throw new ApiError(
        parsed.data.error.message,
        parsed.data.error.code,
        status,
        parsed.data.error.details,
        epoch,
      );
    throw new ApiError('服务器返回了无法识别的响应', 'INTERNAL_ERROR', status, null, epoch);
  }
  const parsed = z.strictObject({ data: schema }).safeParse(json);
  if (!parsed.success)
    throw new ApiError('服务器返回了无法识别的响应', 'INTERNAL_ERROR', status, null, epoch);
  return { data: parsed.data.data, epoch, status };
}
async function request<T>(
  url: string,
  schema: ZodType<T>,
  options: RequestInit = {},
): Promise<ApiResult<T>> {
  let response: Response;
  const deadline = AbortSignal.timeout(20_000);
  try {
    response = await fetch(`/api/v1${url}`, {
      ...options,
      credentials: 'same-origin',
      signal: options.signal ? AbortSignal.any([options.signal, deadline]) : deadline,
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new ConnectionError();
  }
  const json: unknown =
    response.status === 204
      ? { data: null }
      : await response.json().catch((error) => {
          if (error instanceof SyntaxError) return null;
          if (options.signal?.aborted) throw error;
          throw new ConnectionError();
        });
  return decode(response.status, json, response.headers.get('x-sync-epoch'), schema);
}
const jsonOptions = (method: string, body: unknown, epoch?: string): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json', ...(epoch ? { 'X-Sync-Epoch': epoch } : {}) },
  body: JSON.stringify(body),
});

export const api = {
  auth: {
    status: () => request('/auth/status', AuthStatusSchema),
    login: (password: string) =>
      request('/auth/login', AuthStatusSchema, jsonOptions('POST', { password })),
    logout: () =>
      request('/auth/logout', z.strictObject({ loggedOut: z.literal(true) }), { method: 'POST' }),
  },
  bootstrap: () => request('/bootstrap', BootstrapResponseSchema),
  sync: (input: SyncRequest, signal?: AbortSignal) =>
    request('/sync', SyncResponseSchema, {
      ...jsonOptions('POST', input),
      ...(signal ? { signal } : {}),
    }),

  readingTime: (input: ReadingTimeRequest, signal: AbortSignal) =>
    request('/reading-time/sync', ReadingTimeResponseSchema, {
      ...jsonOptions('POST', input),
      signal,
    }),
  dictionary: (query: string, signal: AbortSignal) =>
    request('/dictionary?q=' + encodeURIComponent(query), DictionaryLookupSchema, { signal }),
  wikipedia: (query: string, mode: WikipediaMode, signal: AbortSignal) =>
    request('/wikipedia?' + new URLSearchParams({ q: query, mode }), WikipediaLookupSchema, {
      signal,
    }),
  books: {
    update: (id: string, value: UpdateBookRequest, epoch: string) =>
      request(`/books/${encodeURIComponent(id)}`, BookSchema, jsonOptions('PATCH', value, epoch)),
    delete: (id: string, baseRevision: number, epoch: string) =>
      request(
        `/books/${encodeURIComponent(id)}`,
        z.null(),
        jsonOptions('DELETE', { baseRevision }, epoch),
      ),
    upload(
      file: File,
      epoch: string,
      onProgress: (percent: number) => void,
      signal: AbortSignal,
    ): Promise<ApiResult<Book>> {
      return new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/v1/books');
        xhr.withCredentials = true;
        xhr.setRequestHeader('X-Sync-Epoch', epoch);
        xhr.responseType = 'json';
        xhr.timeout = 660_000;
        const abort = () => xhr.abort();
        const clean = () => signal.removeEventListener('abort', abort);
        signal.addEventListener('abort', abort, { once: true });
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable)
            onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
        };
        xhr.onload = () => {
          clean();
          try {
            resolve(
              decode(xhr.status, xhr.response, xhr.getResponseHeader('X-Sync-Epoch'), BookSchema),
            );
          } catch (error) {
            reject(error);
          }
        };
        xhr.onerror = xhr.ontimeout = () => {
          clean();
          reject(new ConnectionError());
        };
        xhr.onabort = () => {
          clean();
          reject(new DOMException('上传已取消', 'AbortError'));
        };
        const form = new FormData();
        form.set('file', file);
        xhr.send(form);
      });
    },
  },
};
