import { useState, type InputHTMLAttributes } from "react";
import { useTranslation } from "react-i18next";
import { Checkbox } from "../../../../packages/soul-ui/src/components/ui/checkbox";
import { Switch } from "../../../../packages/soul-ui/src/components/ui/switch";
import { inputClassName, LabeledInput } from "../AgentAtomContextFields";
import { CatalogSelectionField } from "../CatalogSelectionField";
import type { FieldErrors } from "./model-catalog-document";

const fieldClassName = `${inputClassName} aria-invalid:border-destructive read-only:bg-muted read-only:text-muted-foreground`;
const labelClassName = "block text-xs font-medium";

export const fieldId = (fieldKey: string) => `model-catalog-${fieldKey}`;
const errorId = (fieldKey: string) => `${fieldId(fieldKey)}-error`;

export const fieldAria = (fieldKey: string, errors: FieldErrors) => errors.has(fieldKey)
  ? { "aria-invalid": true, "aria-describedby": errorId(fieldKey) }
  : {};

export function FieldError({ fieldKey, errors }: { fieldKey: string; errors: FieldErrors }) {
  const messages = errors.get(fieldKey);
  if (!messages) return null;
  return <p id={errorId(fieldKey)} data-v3-selectable-content="true" className="mt-1 text-sm text-destructive-foreground">{messages.join(" ")}</p>;
}

type TextFieldProps = {
  fieldKey: string;
  label: string;
  value: string;
  errors: FieldErrors;
  onChange(value: string): void;
} & Pick<InputHTMLAttributes<HTMLInputElement>, "readOnly" | "inputMode">;

export function TextField({ fieldKey, label, value, errors, onChange, ...input }: TextFieldProps) {
  return <div className="min-w-0">
    <LabeledInput id={fieldId(fieldKey)} label={label} value={value} onChange={onChange} className={fieldClassName} spellCheck={false} {...input} {...fieldAria(fieldKey, errors)} />
    <FieldError fieldKey={fieldKey} errors={errors} />
  </div>;
}

export function ParsedField<T>({ value, format, parse, onCommit, ...field }: Omit<TextFieldProps, "value" | "onChange"> & {
  value: T;
  format(value: T): string;
  parse(text: string): T;
  onCommit(value: T): void;
}) {
  const [typed, setTyped] = useState(() => format(value));
  const shown = JSON.stringify(parse(typed)) === JSON.stringify(value) ? typed : format(value);
  return <TextField {...field} value={shown} onChange={next => { setTyped(next); onCommit(parse(next)); }} />;
}

export const parseNumber = <T,>(empty: T) => (typed: string): number | string | T => {
  const trimmed = typed.trim();
  if (!trimmed) return empty;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : typed;
};

export function SelectField({ fieldKey, label, value, options, optional = false, errors, disabled, onChange }: {
  fieldKey: string;
  label: string;
  value: string;
  options: readonly string[];
  optional?: boolean;
  errors: FieldErrors;
  disabled: boolean;
  onChange(value: string | undefined): void;
}) {
  const { t } = useTranslation();
  const values = value && !options.includes(value) ? [value, ...options] : options;
  const emptyLabel = t(optional ? "admin.modelCatalog.unset" : "admin.modelCatalog.choose");
  return <div className="min-w-0">
    <label htmlFor={fieldId(fieldKey)} className={labelClassName}>{label}</label>
    <CatalogSelectionField
      triggerId={fieldId(fieldKey)}
      label={label}
      ariaLabel={label}
      className="mt-1 flex flex-col [&>[id$=-description]]:order-last"
      value={value}
      selectedLabel={value || emptyLabel}
      options={[...optional ? [{ value: "", label: emptyLabel }] : [], ...values.map(option => ({ value: option, label: option }))]}
      disabled={disabled}
      invalid={errors.has(fieldKey)}
      description={errors.has(fieldKey) ? <FieldError fieldKey={fieldKey} errors={errors} /> : undefined}
      onValueChange={next => onChange(next || undefined)}
    />
  </div>;
}

export function CheckGroupField({ fieldKey, label, options, selected, errors, disabled, onChange }: {
  fieldKey: string;
  label: string;
  options: readonly string[];
  selected: readonly string[];
  errors: FieldErrors;
  disabled: boolean;
  onChange(selected: string[]): void;
}) {
  const labelId = `${fieldId(fieldKey)}-label`;
  return <div className="min-w-0" role="group" aria-labelledby={labelId}>
    <span id={labelId} className={labelClassName}>{label}</span>
    <div className="mt-1 flex flex-wrap gap-x-4 gap-y-2">
      {options.map(option => <label key={option} className="inline-flex select-none items-center gap-2 text-sm">
        <Checkbox
          checked={selected.includes(option)}
          disabled={disabled}
          {...fieldAria(fieldKey, errors)}
          onCheckedChange={checked => onChange(options.filter(item => item === option ? checked : selected.includes(item)))}
        />
        {option}
      </label>)}
    </div>
    <FieldError fieldKey={fieldKey} errors={errors} />
  </div>;
}

export function ToggleField({ fieldKey, label, checked, kind, errors, disabled, onChange }: {
  fieldKey: string;
  label: string;
  checked: boolean;
  kind: "switch" | "checkbox";
  errors: FieldErrors;
  disabled: boolean;
  onChange(checked: boolean): void;
}) {
  const control = { id: fieldId(fieldKey), checked, disabled, onCheckedChange: onChange, ...fieldAria(fieldKey, errors) };
  return <div className="min-w-0">
    {kind === "switch"
      ? <label className="flex select-none items-center justify-between gap-4 text-sm"><span>{label}</span><Switch {...control} /></label>
      : <label className="inline-flex select-none items-center gap-2 text-sm"><Checkbox {...control} />{label}</label>}
    <FieldError fieldKey={fieldKey} errors={errors} />
  </div>;
}
