import { useTranslation } from "react-i18next";
import { useId, useState, type MouseEvent, type ReactNode } from "react";
import { cn, Input } from "@seosoyoung/soul-ui";
import { Eye, EyeOff, RotateCcw } from "lucide-react";

export interface SettingField {
  key: string;
  field_name: string;
  label: string;
  description: string;
  value: string | number | boolean | null;
  value_type: "str" | "int" | "float" | "bool" | "csv";
  sensitive: boolean;
  hot_reloadable: boolean;
  read_only: boolean;
  read_only_display?: boolean;
}

function BoolToggle({
  value,
  label,
  onChange,
  disabled,
  interactionBlocked,
}: {
  value: boolean;
  label: string;
  onChange: (v: boolean) => void;
  disabled: boolean;
  interactionBlocked: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={value}
      aria-disabled={disabled || interactionBlocked || undefined}
      disabled={disabled}
      onClick={() => { if (!disabled && !interactionBlocked) onChange(!value); }}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors",
        value ? "bg-primary" : "bg-input",
        (disabled || interactionBlocked) && "opacity-50 cursor-not-allowed",
        "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
      )}
    >
      <span
        className={cn(
          "pointer-events-none inline-block h-4 w-4 rounded-full bg-background shadow-sm transition-transform",
          value ? "translate-x-4" : "translate-x-0 dark:bg-muted-foreground",
        )}
      />
    </button>
  );
}

function SensitiveInput({
  value,
  label,
  onChange,
  disabled,
}: {
  value: string;
  label: string;
  onChange: (v: string) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);

  return (
    <div className="flex items-center gap-1">
      <Input
        type={visible ? "text" : "password"}
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        nativeInput className="flex-1 min-w-0"
      />
      <button
        type="button"
        onClick={() => setVisible(!visible)}
        className="p-1 text-muted-foreground hover:text-foreground transition-colors"
        title={visible ? t("admin.config.hide") : t("admin.config.show")}
      >
        {visible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
      </button>
    </div>
  );
}

function FieldInput({
  field,
  value,
  onChange,
  interactionBlocked,
}: {
  field: SettingField;
  value: string;
  onChange: (v: string) => void;
  interactionBlocked: boolean;
}) {
  const disabled = field.read_only;

  if (field.read_only && field.read_only_display && !field.sensitive && field.value_type !== "bool") {
    return <div data-testid="config-field-value" className="persistent-settings-read-only-value" data-v3-selectable-content="true">{value}</div>;
  }

  if (field.value_type === "bool") {
    const boolVal = value === "true" || value === "True" || value === "1";
    return (
      <BoolToggle
        value={boolVal}
        label={field.label}
        onChange={(v) => onChange(v ? "true" : "false")}
        disabled={disabled}
        interactionBlocked={interactionBlocked}
      />
    );
  }

  if (field.sensitive) {
    return (
      <SensitiveInput value={value} label={field.label} onChange={onChange} disabled={disabled} />
    );
  }

  const inputType =
    field.value_type === "int" || field.value_type === "float"
      ? "number"
      : "text";

  return (
    <Input
      type={inputType}
      aria-label={field.label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      disabled={disabled}
      step={field.value_type === "float" ? "0.1" : undefined}
      nativeInput
    />
  );
}

const focusControl = (controlId: string) => (event: MouseEvent) => {
  event.preventDefault();
  document.getElementById(controlId)?.focus();
};

export function SettingFieldWidget({
  field,
  value,
  onChange,
  className,
  interactionBlocked = false,
  saving,
  controlSlot,
  controlId,
  statusSlot,
}: {
  field: SettingField;
  value: string;
  onChange: (v: string) => void;
  className?: string;
  interactionBlocked?: boolean;
  /** PAS callers pass false while idle to keep the status slot and row geometry stable. */
  saving?: boolean;
  controlSlot?: ReactNode;
  controlId?: string;
  statusSlot?: ReactNode;
}) {
  const { t } = useTranslation();
  const LabelElement = controlId ? "label" : "span";
  const switchRow = field.value_type === "bool" && controlSlot === undefined;
  const input = <FieldInput field={field} value={value} onChange={onChange} interactionBlocked={interactionBlocked} />;
  return (
    <div
      data-testid="config-field-row"
      className={cn(
        "grid gap-2 items-start px-1 py-1.5 rounded-floor",
        switchRow ? "grid-cols-[minmax(0,1fr)_auto]" : "grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(16rem,1.2fr)]",
        className,
      )}
    >
      <div className={cn("min-w-0", field.read_only && "opacity-60")}>
        <div className={cn("flex items-center gap-1", switchRow && "min-h-5")}>
          <LabelElement htmlFor={controlId} onClick={controlId ? focusControl(controlId) : undefined} className={cn("text-xs font-medium text-foreground", switchRow ? "min-w-0 [overflow-wrap:anywhere] [word-break:var(--locale-word-break,keep-all)]" : "truncate")}>
            {field.label}
          </LabelElement>
          {!field.hot_reloadable && !field.read_only && (
            <span
              title={t("admin.config.restart")}
              className="shrink-0 text-muted-foreground"
            >
              <RotateCcw className="h-3 w-3" />
            </span>
          )}
        </div>
        <p className="text-xs text-muted-foreground mt-0.5">
          {field.description}
        </p>
      </div>
      {controlSlot ?? (saving === undefined ? input : <div className={cn("relative min-w-0", switchRow && "shrink-0")}>
        {input}
        {saving ? <span role="status" className={cn("pointer-events-none absolute inset-y-0 flex items-center text-xs text-muted-foreground", switchRow ? "right-full mr-2 whitespace-nowrap" : "right-0")}>{t("admin.config.saving")}</span> : null}
      </div>)}
      {statusSlot ? <div className={switchRow ? "col-span-2" : "col-start-1 sm:col-start-2"}>{statusSlot}</div> : null}
    </div>
  );
}

export function SettingSelectRow({ label, children }: { label: string; children(controlId: string): ReactNode }) {
  const controlId = useId();
  const field: SettingField = { key: controlId, field_name: controlId, label, description: "", value: "", value_type: "str", sensitive: false, hot_reloadable: true, read_only: false };
  return <SettingFieldWidget field={field} value="" onChange={() => undefined} controlId={controlId} controlSlot={<div className="min-w-0">{children(controlId)}</div>} />;
}
