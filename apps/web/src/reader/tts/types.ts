import { TTS_VOICES, TTS_VOICE_IDS, type TtsStatus, type TtsVoice } from '@cubereader/shared';
import type { ReaderTtsChapterInfo, ReaderTtsSentence } from '../engine/types';

export { TTS_VOICES, TTS_VOICE_IDS, type TtsVoice };
export const TTS_RATES = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;
export type TtsRate = (typeof TTS_RATES)[number];
export type TtsState = 'idle' | 'loading' | 'playing' | 'paused' | 'buffering' | 'error' | 'ended';
export type SleepTimer =
  | { kind: 'off' }
  | { kind: 'deadline'; deadline: number }
  | { kind: 'chapter'; chapterIndex: number };
export interface ListeningIdentity {
  syncEpoch: string;
  bookId: string;
  bookSha256: string;
}
export interface ListeningPosition {
  version: 3;
  chapterIndex: number;
  cfi: string;
  seconds: number;
  voice: TtsVoice;
  rate: TtsRate;
  updatedAt: number;
}
export type TtsAvailability = TtsStatus;
export interface TtsAudio {
  blob: Blob;
  duration: number;
}
export interface TtsSnapshot {
  state: TtsState;
  chapters: readonly ReaderTtsChapterInfo[];
  chapterIndex: number | null;
  sentence: ReaderTtsSentence | null;
  seconds: number;
  duration: number | null;
  /** Chapter text position; it does not pretend that text length is audio duration. */
  progress: number;
  chapterElapsed: number | null;
  chapterDuration: number | null;
  voice: TtsVoice;
  rate: TtsRate;
  timer: SleepTimer;
  timerRemaining: number | null;
  previewVoice: TtsVoice | null;
  message: string | null;
  storageWarning: boolean;
  /** A saved listening cursor differs from the reading cursor captured when listening opened. */
  readingPositionMismatch: boolean;
  enabled: boolean | null;
  canPreviousChapter: boolean;
  canNextChapter: boolean;
}
