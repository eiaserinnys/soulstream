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
