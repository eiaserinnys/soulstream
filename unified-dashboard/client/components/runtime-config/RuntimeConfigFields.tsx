import { inputControlClassName, inputFieldClassName } from "@seosoyoung/soul-ui/components/ui/input";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SettingFieldWidget, SettingSelectRow, type SettingField } from "../config/SettingFieldWidget";
import { SettingsMultilineField } from "../config/SettingsListDetail";
import type { FieldDraft, RuntimeField } from "./runtimeConfigModel";

function baseSettingField(field: RuntimeField, label: string, disabled: boolean): SettingField {
  return {
    key: field.key,
    field_name: field.key,
    label,
    description: "",
    value: null,
    value_type: field.kind === "bool" ? "bool" : field.kind === "int" || field.kind === "nullableInt" ? "int" : "str",
    sensitive: false,
    hot_reloadable: true,
    read_only: disabled,
  };
}

function RuntimeConfigField({
  field,
  draft,
  disabled,
  onValueChange,
  onSecretChange,
  onSecretRemove,
}: {
  field: RuntimeField;
  draft: FieldDraft;
  disabled: boolean;
  onValueChange(field: RuntimeField, value: string): void;
  onSecretChange(field: RuntimeField, value: string): void;
  onSecretRemove(field: RuntimeField, remove: boolean): void;
}) {
  const { t } = useTranslation();
  const label = t(field.labelKey);

  if (field.secret) {
    const secret = draft.secrets[field.key] ?? { value: "", remove: false, configured: false };
    const settingField: SettingField = {
      ...baseSettingField(field, label, disabled || secret.remove),
      sensitive: true,
    };
    return (
      <SettingFieldWidget
        field={settingField}
        value={secret.value}
        onChange={value => onSecretChange(field, value)}
        statusSlot={
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-foreground">
            <span data-v3-selectable-content="true">
              {t(secret.configured ? "admin.runtimeConfig.status.configured" : "admin.runtimeConfig.status.unconfigured")}
            </span>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={secret.remove}
                disabled={disabled || !secret.configured}
                onChange={event => onSecretRemove(field, event.target.checked)}
              />
              {t("admin.runtimeConfig.removeSecret")}
            </label>
          </div>
        }
      />
    );
  }

  const value = draft.values[field.key] ?? "";

  if (field.kind === "enum") {
    return (
      <SettingSelectRow label={label}>
        {controlId => (
          <span className={inputControlClassName}>
            <select
              id={controlId}
              value={value}
              disabled={disabled}
              onChange={event => onValueChange(field, event.target.value)}
              className={`${inputFieldClassName} h-8.5 bg-transparent sm:h-7.5 disabled:opacity-60`}
            >
              {(field.options ?? []).map(option => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </span>
        )}
      </SettingSelectRow>
    );
  }

  if (field.kind === "lines" || field.kind === "sharedAccounts") {
    return (
      <SettingFieldWidget
        field={baseSettingField(field, label, disabled)}
        value=""
        onChange={() => undefined}
        controlSlot={
          <div className="min-w-0">
            <SettingsMultilineField
              label={label}
              labelHidden
              rows={3}
              value={value}
              disabled={disabled}
              onChange={next => onValueChange(field, next)}
            />
          </div>
        }
      />
    );
  }

  return (
    <SettingFieldWidget
      field={baseSettingField(field, label, disabled)}
      value={value}
      onChange={next => onValueChange(field, next)}
      interactionBlocked={disabled}
    />
  );
}

export function RuntimeConfigFieldList({
  fields,
  draft,
  disabled,
  onValueChange,
  onSecretChange,
  onSecretRemove,
  leading,
}: {
  fields: readonly RuntimeField[];
  draft: FieldDraft;
  disabled: boolean;
  onValueChange(field: RuntimeField, value: string): void;
  onSecretChange(field: RuntimeField, value: string): void;
  onSecretRemove(field: RuntimeField, remove: boolean): void;
  leading?: ReactNode;
}) {
  return (
    <div className="config-box-rows">
      {leading}
      {fields.map(field => (
        <RuntimeConfigField
          key={field.key}
          field={field}
          draft={draft}
          disabled={disabled}
          onValueChange={onValueChange}
          onSecretChange={onSecretChange}
          onSecretRemove={onSecretRemove}
        />
      ))}
    </div>
  );
}
