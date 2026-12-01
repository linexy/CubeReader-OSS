import { Check, Highlighter, Underline, Waves } from 'lucide-react';
import type { AnnotationKind } from '@cubereader/shared';

export const annotationKinds = [
  { value: 'highlight', label: '高亮', Icon: Highlighter },
  { value: 'underline', label: '直线', Icon: Underline },
  { value: 'wavy', label: '波浪线', Icon: Waves },
] as const;
export const annotationColors = [
  { value: '#d88b99', label: '蔷薇' },
  { value: '#b59aef', label: '浅紫' },
  { value: '#6c9ed8', label: '湖蓝' },
  { value: '#77b58b', label: '草绿' },
  { value: '#e5b756', label: '金黄' },
] as const;
export const DEFAULT_ANNOTATION_COLOR = '#e5b756';

export function AnnotationStylePicker({
  kind,
  color,
  disabled,
  onChange,
}: {
  kind: AnnotationKind;
  color: string;
  disabled?: boolean;
  onChange: (value: { kind?: AnnotationKind; color?: string }) => void;
}) {
  return (
    <div className="space-y-4">
      <fieldset disabled={disabled}>
        <legend className="field-label">划线样式</legend>
        <div className="grid grid-cols-3 gap-2">
          {annotationKinds.map(({ value, label, Icon }) => (
            <button
              key={value}
              type="button"
              aria-pressed={kind === value}
              onClick={() => onChange({ kind: value })}
              className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-lg text-sm disabled:opacity-50 ${kind === value ? 'bg-accent/10 text-accent' : 'bg-shelf text-muted'}`}
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset disabled={disabled}>
        <legend className="field-label">颜色</legend>
        <div className="flex flex-wrap gap-2">
          {annotationColors.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              aria-label={label}
              aria-pressed={color.toLowerCase() === value}
              onClick={() => onChange({ color: value })}
              className="flex size-11 items-center justify-center rounded-full bg-shelf disabled:opacity-50"
            >
              <span
                className="flex size-7 items-center justify-center rounded-full text-[#272b32]"
                style={{ backgroundColor: value }}
              >
                {color.toLowerCase() === value && <Check size={17} />}
              </span>
            </button>
          ))}
          {!annotationColors.some((entry) => entry.value === color.toLowerCase()) && (
            <span
              className="flex size-11 items-center justify-center rounded-full bg-shelf"
              aria-label="原有颜色"
            >
              <span
                className="size-7 rounded-full"
                style={{
                  backgroundColor: /^#[0-9a-f]{6}$/i.test(color) ? color : DEFAULT_ANNOTATION_COLOR,
                }}
              />
            </span>
          )}
        </div>
      </fieldset>
    </div>
  );
}
