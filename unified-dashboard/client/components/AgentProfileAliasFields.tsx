import { useTranslation } from "react-i18next";
import { LabeledInput, RowDeleteButton, SectionHeading, useRowFocus } from "./AgentAtomContextFields";
import { ModelPresetPicker } from "./agent-settings/ModelPresetPicker";
import type { ModelPresetUnion } from "./agent-settings/model-preset-union";
import type { AgentProfileAlias } from "../../../packages/wire-schema/src/agent_profile";

export function AgentProfileAliasFields({ value, union, onChange }: {
  value: AgentProfileAlias[];
  union: ModelPresetUnion;
  onChange(next: AgentProfileAlias[]): void;
}) {
  const { t } = useTranslation();
  const { rows, add, focusRow } = useRowFocus(value.length);

  const update = (index: number, next: AgentProfileAlias) => onChange(value.map((current, row) => row === index ? next : current));

  return (
    <section>
      <div ref={add}>
        <SectionHeading
          title={t("agents.profile.aliases")}
          actionLabel={t("agents.profile.addAlias")}
          onAction={() => { focusRow(value.length); onChange([...value, { id: "", default_preset: "" }]); }}
        />
      </div>
      <div ref={rows} className="space-y-2">
        {value.map((alias, index) => (
          <div key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2">
            <LabeledInput label={t("agents.profile.aliasId")} value={alias.id} data-row-focus="" onChange={(id) => update(index, { ...alias, id })} />
            <div className="min-w-0 text-xs font-medium">
              <span className="mb-1 block">{t("agents.profile.aliasPreset")}</span>
              <ModelPresetPicker label={t("agents.profile.aliasPreset")} value={alias.default_preset} emptyLabel={t("agents.profile.inheritPreset")}
                union={union} onChange={(default_preset) => update(index, { ...alias, default_preset })} />
            </div>
            <RowDeleteButton label={t("agents.profile.removeAlias", { number: index + 1 })} onClick={() => {
              focusRow(index);
              onChange(value.filter((_, row) => row !== index));
            }} />
          </div>
        ))}
      </div>
    </section>
  );
}
