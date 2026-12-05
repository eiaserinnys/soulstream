import { useTranslation } from "react-i18next";
import { asRecord } from "../../../../packages/wire-schema/src/json_record";
import { SectionHeading } from "../AgentAtomContextFields";
import { childRecord, rowsOf, setKey, SNAPSHOT_KEYS, strings, TASK_KEYS, text, unique, type CatalogForm } from "./model-catalog-document";
import { SelectField, TextField } from "./model-catalog-fields";

const taskLabels = {
  turn_summary: "admin.modelCatalog.turnSummary",
  turn_story: "admin.modelCatalog.turnStory",
  instruction_extraction: "admin.modelCatalog.instructionExtraction",
} as const;
const snapshotLabels = {
  currency: "admin.modelCatalog.currency",
  unit: "admin.modelCatalog.unit",
  as_of: "admin.modelCatalog.asOf",
  checked_at: "admin.modelCatalog.checkedAt",
  model_mapping_version: "admin.modelCatalog.mappingVersion",
} as const;

export function ModelCatalogDefaultsSection({ form }: { form: CatalogForm }) {
  const { t } = useTranslation();
  const { document: catalog, errors, disabled } = form;
  const presetIds = unique(strings(rowsOf(catalog, "presets").map(row => row.id)));
  const snapshot = asRecord(catalog.price_snapshot);

  return <section data-catalog-section="defaults" aria-label={t("admin.modelCatalog.defaults")} className="min-w-0">
    <SectionHeading title={t("admin.modelCatalog.defaults")} />
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <SelectField fieldKey="persistent_defaults.model_preset" errors={errors} disabled={disabled} optional label={t("admin.modelCatalog.persistentPreset")}
        value={text(asRecord(catalog.persistent_defaults)?.model_preset)} options={presetIds}
        onChange={value => form.change(draft => setKey(childRecord(draft, "persistent_defaults"), "model_preset", value))} />
      {TASK_KEYS.map(task => <SelectField key={task} fieldKey={`task_defaults.${task}.model_preset`} errors={errors} disabled={disabled} optional label={t(taskLabels[task])}
        value={text(asRecord(asRecord(catalog.task_defaults)?.[task])?.model_preset)} options={presetIds}
        onChange={value => form.change(draft => setKey(childRecord(childRecord(draft, "task_defaults"), task), "model_preset", value))} />)}
      {SNAPSHOT_KEYS.map(name => <TextField key={name} fieldKey={`price_snapshot.${name}`} errors={errors} label={t(snapshotLabels[name])} value={text(snapshot?.[name])}
        onChange={value => form.change(draft => { childRecord(draft, "price_snapshot")[name] = value; })} />)}
    </div>
  </section>;
}
