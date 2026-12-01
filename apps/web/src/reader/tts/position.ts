import { z } from 'zod';
import {
  TTS_RATES,
  TTS_VOICE_IDS,
  type ListeningIdentity,
  type ListeningPosition,
  type TtsVoice,
} from './types';

const PositionSchema = z.strictObject({
  version: z.literal(3),
  chapterIndex: z.number().int().nonnegative(),
  cfi: z.string().min(1).max(4096),
  seconds: z.number().finite().min(0).max(300),
  voice: z.enum(TTS_VOICE_IDS),
  rate: z.number().refine((value) => TTS_RATES.some((rate) => rate === value)),
  updatedAt: z.number().finite().nonnegative(),
});

const StoredPositionSchema = PositionSchema.extend({
  version: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  voice: z.enum([...TTS_VOICE_IDS, 'zf_036', 'zm_037', 'zf_001', 'zm_010']),
});

function migratedVoice(voice: z.infer<typeof StoredPositionSchema>['voice']): TtsVoice {
  if (voice === 'zf_001' || voice === 'zf_036') return '冰糖';
  if (voice === 'zm_010' || voice === 'zm_037') return '白桦';
  return voice;
}

/** Small, synchronous records can be saved before pagehide or a PWA update. No sync outbox. */
export class ListeningPositionStore {
  private readonly key: string;
  constructor(
    identity: ListeningIdentity,
    private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null,
  ) {
    this.key =
      'cubereader:tts:v1:' +
      JSON.stringify([identity.syncEpoch, identity.bookId, identity.bookSha256]);
  }
  load(): ListeningPosition | null {
    try {
      const value = this.storage?.getItem(this.key);
      if (!value) return null;
      const parsed = StoredPositionSchema.safeParse(JSON.parse(value));
      if (!parsed.success) return null;
      const record = parsed.data;
      // Provider and voice changes alter timing. Keep the sentence/CFI and rate, but replay the
      // sentence rather than seeking into an unrelated waveform.
      const voice = migratedVoice(record.voice);
      if (record.version !== 3 || voice !== record.voice)
        return {
          ...record,
          version: 3,
          voice,
          seconds: 0,
        } as ListeningPosition;
      return record as ListeningPosition;
    } catch {
      return null;
    }
  }
  save(position: ListeningPosition): boolean {
    try {
      if (!this.storage) return false;
      this.storage.setItem(this.key, JSON.stringify(PositionSchema.parse(position)));
      return true;
    } catch {
      return false;
    }
  }
}

export function listeningStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}
