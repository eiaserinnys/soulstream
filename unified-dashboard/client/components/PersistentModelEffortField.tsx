import { useTranslation } from "react-i18next";
import type { ModelPresetAvailability } from "@seosoyoung/soul-ui/lib/model-preset-availability";
import {
  defaultEffortForPreset,
  effortOptionsForPreset,
  reasoningEffortLabel,
} from "@seosoyoung/soul-ui/lib/reasoning-effort";

import { CatalogSelectionField } from "./CatalogSelectionField";
import { SettingSelectRow } from "./config/SettingFieldWidget";

/**
 * `value` null follows the preset default, which the server stores for a newly chosen model.
 * Presets without efforts show nothing, as in the new-session window.
 */
export function PersistentModelEffortField({ preset, value, disabled, onChange }: {
  preset: ModelPresetAvailability | null;
  value: string | null;
  disabled?: boolean;
  onChange(value: string | null): void;
}) {
  const { t } = useTranslation();
  const efforts = effortOptionsForPreset(preset);
  if (efforts.length === 0) return null;
  const effective = value ?? defaultEffortForPreset(preset) ?? "";
  const options = [
    // A recorded effort the preset no longer advertises stays visible instead of silently changing.
    ...(value && !efforts.includes(value) ? [{ value, label: reasoningEffortLabel(value) }] : []),
    ...(effective === "" ? [{ value: "", label: t("sessions.default") }] : []),
    ...efforts.map((effort) => ({ value: effort, label: reasoningEffortLabel(effort) })),
  ];
  const label = t("sessions.reasoningEffort");
  return <SettingSelectRow label={label}>{(triggerId) => <CatalogSelectionField
    triggerId={triggerId}
    label={label}
    ariaLabel={label}
    value={effective}
    options={options}
    selectedLabel={options.find((option) => option.value === effective)?.label ?? ""}
    disabled={disabled}
    onValueChange={(next) => onChange(next || null)}
  />}</SettingSelectRow>;
}
