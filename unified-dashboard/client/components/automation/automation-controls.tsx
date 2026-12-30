import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "@seosoyoung/soul-ui";

export type Choice = { value: string; label: string };

export function ChoiceSelect({
  label,
  value,
  options,
  onChange,
  disabled,
  className,
  fieldPath,
}: {
  label: string;
  value: string;
  options: readonly Choice[];
  onChange(value: string): void;
  disabled?: boolean;
  className?: string;
  fieldPath?: string;
}) {
  return (
    <Select items={options} value={value} onValueChange={(next) => { if (typeof next === "string") onChange(next); }} disabled={disabled}>
      <SelectTrigger aria-label={label} className={className} data-field-path={fieldPath}>
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        {options.map(option => (
          <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export type SegmentOption<T extends string> = { value: T; label: string };

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  testId,
}: {
  label: string;
  value: T;
  options: readonly SegmentOption<T>[];
  onChange(value: T): void;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <div className="automation-segment" role="group" aria-label={label} data-testid={testId}>
      {options.map(option => (
        <button
          key={option.value}
          type="button"
          className="automation-segment-button"
          aria-pressed={value === option.value}
          data-value={option.value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function formatDateTime(value: string | null | undefined, language: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(date);
  } catch {
    return value;
  }
}
