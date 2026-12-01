import { DEFAULT_READER_PREFERENCES, type ReaderPreferences } from '@cubereader/shared';
import { READER_FONTS, readerFont } from '../../reader/fonts/catalog';
import type { ReaderTypographyState } from '../../reader/engine/types';
import { Button } from '../../components/ui';

type NumberSetting =
  | 'fontSize'
  | 'lineHeight'
  | 'letterSpacing'
  | 'paragraphSpacing'
  | 'paragraphIndent'
  | 'pageMargin';
function NumberSelect({
  label,
  setting,
  preferences,
  choices,
  unit = '',
  disabled = false,
  update,
}: {
  label: string;
  setting: NumberSetting;
  preferences: ReaderPreferences;
  choices: number[];
  unit?: string;
  disabled?: boolean;
  update: (patch: Partial<ReaderPreferences>) => void;
}) {
  const values = Array.from(new Set([...choices, preferences[setting]])).sort((a, b) => a - b);
  return (
    <label className="reader-setting">
      {label === '首行缩进' ? '缩进' : label}
      <select
        className="input reader-setting-select"
        aria-label={label}
        value={preferences[setting]}
        disabled={disabled}
        onChange={(event) => update({ [setting]: Number(event.target.value) })}
      >
        {values.map((value) => (
          <option key={value} value={value}>
            {value}
            {unit ? ` ${unit}` : ''}
          </option>
        ))}
      </select>
    </label>
  );
}

export function ReaderSettings({
  preferences: p,
  typography,
  update,
}: {
  preferences: ReaderPreferences;
  typography: ReaderTypographyState | null;
  update: (patch: Partial<ReaderPreferences>) => void;
}) {
  const publisher = p.respectPublisherStyles;
  return (
    <div className="reader-settings">
      <fieldset className="reader-settings-section">
        <legend className="sr-only">阅读方式</legend>
        <div className="reader-settings-grid">
          <label className="reader-setting">
            翻页
            <select
              className="input reader-setting-select"
              aria-label="阅读方式"
              value={p.flow}
              onChange={(event) =>
                update({ flow: event.target.value as ReaderPreferences['flow'] })
              }
            >
              <option value="paginated">横向翻页</option>
              <option value="scrolled">纵向滚动</option>
            </select>
          </label>
          <label className="reader-setting">
            排版
            <select
              className="input reader-setting-select"
              aria-label="排版模式"
              value={publisher ? 'publisher' : 'comfortable'}
              onChange={(event) =>
                update({ respectPublisherStyles: event.target.value === 'publisher' })
              }
            >
              <option value="publisher">原书样式</option>
              <option value="comfortable">舒适阅读</option>
            </select>
          </label>
        </div>
      </fieldset>
      <fieldset className="reader-settings-section">
        <legend className="sr-only">文字排版</legend>
        <fieldset className="reader-font-picker">
          <legend>字体</legend>
          <div className="reader-font-options">
            {READER_FONTS.map((font) => (
              <button
                key={font.id}
                type="button"
                className="reader-font-option"
                aria-pressed={p.fontFamily === font.id}
                disabled={publisher}
                onClick={() => update({ fontFamily: font.id })}
              >
                {font.label}
              </button>
            ))}
          </div>
        </fieldset>
        <span role="status" className="sr-only" data-testid="reader-font-status">
          {typography?.status === 'ready'
            ? `已应用${readerFont(typography.appliedFont ?? 'system-serif').label}`
            : typography?.status === 'fallback'
              ? typography.reason
              : typography?.status === 'publisher' || publisher
                ? '使用原书样式'
                : '正在加载字体'}
        </span>
        {!publisher && typography?.status === 'fallback' && (
          <button
            className="reader-settings-retry"
            onClick={() => update({ fontFamily: p.fontFamily })}
          >
            字体未加载 · 重试
          </button>
        )}
        <div className="reader-settings-grid">
          <NumberSelect
            label="字号"
            setting="fontSize"
            preferences={p}
            choices={[12, 14, 16, 18, 20, 22, 24, 28, 32, 40, 48]}
            unit="px"
            update={update}
          />
          <NumberSelect
            label="行距"
            setting="lineHeight"
            preferences={p}
            choices={[1, 1.2, 1.4, 1.7, 2, 2.3, 2.6, 3]}
            disabled={publisher}
            update={update}
          />
          <NumberSelect
            label="字距"
            setting="letterSpacing"
            preferences={p}
            choices={[0, 0.25, 0.5, 0.75, 1]}
            unit="px"
            disabled={publisher}
            update={update}
          />
          <NumberSelect
            label="段间距"
            setting="paragraphSpacing"
            preferences={p}
            choices={[0, 0.5, 1, 1.5, 2, 3, 4]}
            unit="em"
            disabled={publisher}
            update={update}
          />
          <NumberSelect
            label="首行缩进"
            setting="paragraphIndent"
            preferences={p}
            choices={[0, 1, 2, 3, 4]}
            unit="字"
            disabled={publisher}
            update={update}
          />
          <label className="reader-setting">
            对齐
            <select
              className="input reader-setting-select"
              aria-label="对齐方式"
              disabled={publisher}
              value={p.textAlign}
              onChange={(event) =>
                update({ textAlign: event.target.value as ReaderPreferences['textAlign'] })
              }
            >
              <option value="publisher">跟随原书</option>
              <option value="left">左对齐</option>
              <option value="justify">两端对齐</option>
            </select>
          </label>
        </div>
      </fieldset>
      <fieldset className="reader-settings-section">
        <legend className="sr-only">页面布局</legend>
        <div className="reader-settings-grid">
          <NumberSelect
            label="页边距"
            setting="pageMargin"
            preferences={p}
            choices={[0, 12, 16, 24, 32, 48, 64, 96, 120]}
            unit="px"
            update={update}
          />
          <label className="reader-setting">
            分栏
            <select
              className="input reader-setting-select"
              aria-label="分栏"
              disabled={p.flow === 'scrolled'}
              value={p.spread}
              onChange={(event) =>
                update({ spread: event.target.value as ReaderPreferences['spread'] })
              }
            >
              <option value="auto">自动</option>
              <option value="single">单栏</option>
              <option value="double">双栏</option>
            </select>
          </label>
        </div>
      </fieldset>
      <div className="reader-settings-reset">
        <Button
          variant="secondary"
          onClick={() => update({ ...DEFAULT_READER_PREFERENCES, theme: p.theme })}
        >
          恢复默认排版
        </Button>
      </div>
    </div>
  );
}
