import { ApiErrorSchema } from '@cubereader/shared';
import { z } from 'zod';
import { ApiError } from '../../api/client';
import {
  TTS_VOICE_IDS,
  type ListeningIdentity,
  type TtsAudio,
  type TtsAvailability,
  type TtsVoice,
} from './types';

const StatusSchema = z.object({
  data: z.object({
    enabled: z.boolean(),
    ready: z.boolean(),
    voices: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        language: z.string(),
      }),
    ),
  }),
});
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;

/** Read the real PCM sample count, including WAVs with non-audio RIFF chunks. */
export function wavDuration(bytes: ArrayBuffer): number {
  const view = new DataView(bytes);
  const tag = (offset: number) => String.fromCharCode(...new Uint8Array(bytes, offset, 4));
  if (
    bytes.byteLength < 44 ||
    bytes.byteLength > MAX_AUDIO_BYTES ||
    tag(0) !== 'RIFF' ||
    tag(8) !== 'WAVE' ||
    view.getUint32(4, true) + 8 !== bytes.byteLength
  )
    throw new Error('听书音频格式无效，请重试。');
  let format = false,
    samples = 0;
  for (let offset = 12; offset + 8 <= bytes.byteLength;) {
    const size = view.getUint32(offset + 4, true);
    const end = offset + 8 + size;
    if (end > bytes.byteLength) throw new Error('听书音频不完整，请重试。');
    if (tag(offset) === 'fmt ') {
      if (
        size < 16 ||
        view.getUint16(offset + 8, true) !== 1 ||
        view.getUint16(offset + 10, true) !== 1 ||
        view.getUint32(offset + 12, true) !== 24_000 ||
        view.getUint32(offset + 16, true) !== 48_000 ||
        view.getUint16(offset + 20, true) !== 2 ||
        view.getUint16(offset + 22, true) !== 16
      )
        throw new Error('听书音频格式无效，请重试。');
      format = true;
    }
    if (tag(offset) === 'data') {
      if (size % 2) throw new Error('听书音频不完整，请重试。');
      samples += size / 2;
    }
    offset = end + (size % 2);
  }
  if (!format || samples === 0) throw new Error('听书音频为空，请重试。');
  return samples / 24_000;
}

export interface TtsClient {
  status(signal: AbortSignal): Promise<TtsAvailability>;
  speech(text: string, voice: TtsVoice, signal: AbortSignal): Promise<TtsAudio>;
}
export class HttpTtsClient implements TtsClient {
  constructor(private readonly identity: ListeningIdentity) {}
  private async request(path: string, signal: AbortSignal, body?: unknown): Promise<Response> {
    const deadline = AbortSignal.timeout(body ? 65_000 : 10_000);
    let response: Response;
    try {
      response = await fetch('/api/v1/tts/' + path, {
        method: body ? 'POST' : 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          'X-Sync-Epoch': this.identity.syncEpoch,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.any([signal, deadline]),
      });
    } catch (error) {
      if (signal.aborted) throw error;
      throw new Error(
        deadline.aborted
          ? '语音准备超时，请重试。'
          : '暂时无法连接听书服务，连接恢复后点播放继续。',
        { cause: error },
      );
    }
    if (!response.ok) {
      const parsed = ApiErrorSchema.safeParse(await response.json().catch(() => null));
      if (parsed.success)
        throw new ApiError(
          parsed.data.error.message,
          parsed.data.error.code,
          response.status,
          parsed.data.error.details,
          response.headers.get('x-sync-epoch'),
        );
      throw new Error('听书服务暂不可用，请稍后重试。');
    }
    if (response.headers.get('x-sync-epoch') !== this.identity.syncEpoch)
      throw new ApiError(
        '书库历史已变化，请重新打开这本书。',
        'SYNC_EPOCH_MISMATCH',
        409,
        null,
        null,
      );
    return response;
  }
  async status(signal: AbortSignal): Promise<TtsAvailability> {
    const response = await this.request('status', signal);
    const parsed = StatusSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new Error('听书服务暂不可用，请稍后重试。');
    const knownVoices = new Set<string>(TTS_VOICE_IDS);
    return {
      ...parsed.data.data,
      voices: parsed.data.data.voices.filter(
        (voice): voice is { id: TtsVoice; name: string; language: string } =>
          knownVoices.has(voice.id),
      ),
    };
  }
  async speech(text: string, voice: TtsVoice, signal: AbortSignal): Promise<TtsAudio> {
    const response = await this.request('speech', signal, {
      bookId: this.identity.bookId,
      bookSha256: this.identity.bookSha256,
      text,
      voice,
    });
    if (!response.headers.get('content-type')?.toLowerCase().startsWith('audio/wav'))
      throw new Error('听书服务返回了无效音频，请重试。');
    const reader = response.body?.getReader();
    if (!reader) throw new Error('听书音频为空，请重试。');
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        signal.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_AUDIO_BYTES) throw new Error('听书音频过长，请重试。');
        chunks.push(value);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
    signal.throwIfAborted();
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return {
      blob: new Blob([bytes.buffer], { type: 'audio/wav' }),
      duration: wavDuration(bytes.buffer),
    };
  }
}
