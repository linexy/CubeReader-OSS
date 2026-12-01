import type { ReaderPreferences } from '@cubereader/shared';
import { Moon } from 'lucide-react';

const themes = [
  { id: 'light', label: '白色' },
  { id: 'sepia', label: '护眼' },
  { id: 'dark', label: '夜间' },
] as const;

export function ReaderAppearance({
  preferences,
  update,
}: {
  preferences: ReaderPreferences;
  update: (patch: Partial<ReaderPreferences>) => void;
}) {
  return (
    <div className="reader-appearance">
      <fieldset className="reader-theme-picker">
        <legend>颜色</legend>
        <div className="reader-theme-options">
          {themes.map((theme) => (
            <button
              key={theme.id}
              type="button"
              className="reader-theme-option"
              data-theme={theme.id}
              aria-label={theme.label}
              aria-pressed={preferences.theme === theme.id}
              autoFocus={preferences.theme === theme.id}
              onClick={() => update({ theme: theme.id })}
            >
              {theme.id === 'dark' ? (
                <Moon size={22} fill="currentColor" strokeWidth={0} aria-hidden="true" />
              ) : (
                theme.label
              )}
            </button>
          ))}
        </div>
      </fieldset>
    </div>
  );
}
