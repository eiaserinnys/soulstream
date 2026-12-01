import { useTranslation } from "react-i18next";
import type { ModelPresetAvailability } from "@seosoyoung/soul-ui/lib/model-preset-availability";
import {
  defaultEffortForPreset,
  effortOptionsForPreset,
  reasoningEffortLabel,
} from "@seosoyoung/soul-ui/lib/reasoning-effort";

import { CatalogSelectionField } from "./CatalogSelectionField";

/**
 * Reasoning effort of a persistent session's default model, beside the model choice.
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
  return <CatalogSelectionField
    className="v3-assignment-field"
    label={t("sessions.reasoningEffort")}
    ariaLabel={t("sessions.selectReasoningEffort")}
    value={effective}
    options={options}
    selectedLabel={options.find((option) => option.value === effective)?.label ?? ""}
    disabled={disabled}
    onValueChange={(next) => onChange(next || null)}
  />;
}
