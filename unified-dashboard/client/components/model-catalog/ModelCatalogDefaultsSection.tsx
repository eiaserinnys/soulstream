import { useTranslation } from "react-i18next";
import { asRecord } from "../../../../packages/wire-schema/src/json_record";
import { SectionHeading } from "../AgentAtomContextFields";
import { rowsOf, strings, TASK_KEYS, text, unique } from "../../../../packages/wire-schema/src/model_catalog_document";
import { isRetiredPresetId } from "../../../../packages/model-catalog/src/preset_aliases";
import { childRecord, setKey, type CatalogForm } from "./model-catalog-document";
import { SelectField } from "./model-catalog-fields";

const taskLabels = {
  turn_summary: "admin.modelCatalog.turnSummary",
  turn_story: "admin.modelCatalog.turnStory",
  instruction_extraction: "admin.modelCatalog.instructionExtraction",
} as const;

export function ModelCatalogDefaultsSection({ form }: { form: CatalogForm }) {
  const { t } = useTranslation();
  const { document: catalog, errors, disabled } = form;
  const aliases = rowsOf(catalog, "preset_aliases");
  const aliasChoices = strings(aliases.map(row => row.id)).filter(id => !isRetiredPresetId(aliases, id));
  const choices = unique([...aliasChoices, ...strings(rowsOf(catalog, "presets").map(row => row.id))]);

  return <section data-catalog-section="defaults" aria-label={t("admin.modelCatalog.defaults")} className="min-w-0">
    <SectionHeading title={t("admin.modelCatalog.defaults")} />
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <SelectField fieldKey="persistent_defaults.model_preset" errors={errors} disabled={disabled} optional label={t("admin.modelCatalog.persistentPreset")}
        value={text(asRecord(catalog.persistent_defaults)?.model_preset)} options={choices}
        onChange={value => form.change("persistent_defaults.model_preset", draft => setKey(childRecord(draft, "persistent_defaults"), "model_preset", value))} />
      {TASK_KEYS.map(task => <SelectField key={task} fieldKey={`task_defaults.${task}.model_preset`} errors={errors} disabled={disabled} optional label={t(taskLabels[task])}
        value={text(asRecord(asRecord(catalog.task_defaults)?.[task])?.model_preset)} options={choices}
        onChange={value => form.change(`task_defaults.${task}.model_preset`, draft => setKey(childRecord(childRecord(draft, "task_defaults"), task), "model_preset", value))} />)}
    </div>
  </section>;
}
