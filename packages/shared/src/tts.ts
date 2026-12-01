import { z } from 'zod';
import { EntityIdSchema, Sha256Schema, codePointLength } from './schemas';

export const TTS_VOICES = [
  { id: 'mimo_default', name: 'MiMo 默认', language: 'auto', group: '自动' },
  { id: '冰糖', name: '冰糖', language: 'zh-CN', group: '中文' },
  { id: '茉莉', name: '茉莉', language: 'zh-CN', group: '中文' },
  { id: '苏打', name: '苏打', language: 'zh-CN', group: '中文' },
  { id: '白桦', name: '白桦', language: 'zh-CN', group: '中文' },
  { id: 'Mia', name: 'Mia', language: 'en', group: '英文' },
  { id: 'Chloe', name: 'Chloe', language: 'en', group: '英文' },
  { id: 'Milo', name: 'Milo', language: 'en', group: '英文' },
  { id: 'Dean', name: 'Dean', language: 'en', group: '英文' },
] as const;

export type TtsVoice = (typeof TTS_VOICES)[number]['id'];

export const TTS_VOICE_IDS = TTS_VOICES.map(({ id }) => id) as [TtsVoice, ...TtsVoice[]];

export interface TtsVoiceInfo {
  id: TtsVoice;
  name: string;
  language: string;
}

export interface TtsStatus {
  enabled: boolean;
  ready: boolean;
  voices: TtsVoiceInfo[];
}

export const TtsSpeechRequestSchema = z.strictObject({
  bookId: EntityIdSchema,
  bookSha256: Sha256Schema,
  text: z
    .string()
    .max(400)
    .refine((value) => value.trim().length > 0 && codePointLength(value) <= 200)
    .refine((value) =>
      Array.from(value).every((character) => {
        const point = character.codePointAt(0)!;
        return (
          [9, 10, 13].includes(point) ||
          (point >= 32 && (point < 0x7f || point > 0x9f) && (point < 0xd800 || point > 0xdfff))
        );
      }),
    ),
  voice: z.enum(TTS_VOICE_IDS),
});

export type TtsSpeechRequest = z.infer<typeof TtsSpeechRequestSchema>;
