import {
  DEFAULT_READER_PREFERENCES,
  ReaderPreferencesSchema,
  type ReaderPreferences,
} from '@cubereader/shared';
import { readerFont } from './fonts/catalog';

/** Restore valid fields independently; a removed font or one corrupt field does not reset the rest. */
export function restorePreferences(input: unknown): ReaderPreferences {
  const value = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const restored: Record<string, unknown> = { ...DEFAULT_READER_PREFERENCES };
  for (const [key, schema] of Object.entries(ReaderPreferencesSchema.shape)) {
    const parsed = schema.safeParse(value[key]);
    if (parsed.success) restored[key] = parsed.data;
  }
  const preferences = ReaderPreferencesSchema.parse(restored);
  preferences.fontFamily = readerFont(preferences.fontFamily).id;
  preferences.letterSpacing = Math.max(0, preferences.letterSpacing);
  return preferences;
}
