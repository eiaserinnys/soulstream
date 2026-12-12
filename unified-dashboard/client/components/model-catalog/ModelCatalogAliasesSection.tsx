import { Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { DashboardIconCap } from "../../../../packages/soul-ui/src/components/DashboardIconCap";
import { SectionHeading } from "../AgentAtomContextFields";
import { SettingsDetailHeader, SettingsListDetailFrame } from "../config/SettingsListDetail";
import { rowsOf, strings, text, unique } from "../../../../packages/wire-schema/src/model_catalog_document";
import { errorRows, isNewRow, rowAt, setKey, type CatalogForm } from "./model-catalog-document";
import { SelectField, TextField } from "./model-catalog-fields";
import { ModelCatalogRowList } from "./ModelCatalogRowList";

const blankAlias = () => ({ id: "", target: "", label: "" });

export function ModelCatalogAliasesSection({ form }: { form: CatalogForm }) {
  const { t } = useTranslation();
  const { document: catalog, errors, disabled, view } = form;
  const aliases = rowsOf(catalog, "preset_aliases");
  const selected = Math.max(0, Math.min(view.alias, aliases.length - 1));
  const alias = aliases[selected];
  const invalid = errorRows(errors, "preset_aliases");
  const rows = aliases.map((item, index) => ({ index, title: text(item.label) || text(item.id) || t("admin.modelCatalog.newAlias"), meta: text(item.id), invalid: invalid.includes(index) }));

  const key = (field: string) => `preset_aliases.${selected}.${field}`;
  const set = (field: string, value: unknown) => form.change(key(field), draft => setKey(rowAt(draft, "preset_aliases", selected), field, value));
  const textField = (name: string, label: string, readOnly = false) => <TextField key={name} fieldKey={key(name)} errors={errors} label={label} value={text(alias?.[name])} readOnly={readOnly} onChange={value => set(name, value)} />;

  return <section data-catalog-section="aliases" aria-label={t("admin.modelCatalog.familyNames")} className="min-w-0">
    <SectionHeading title={t("admin.modelCatalog.familyNames")} actionLabel={t("admin.modelCatalog.addAlias")} onAction={() => form.addRow("preset_aliases", blankAlias())} />
    <SettingsListDetailFrame testId="model-catalog-aliases"
      list={<ModelCatalogRowList rows={rows} selected={selected} emptyText={t("admin.modelCatalog.noAliases")} onSelect={index => form.setView({ alias: index })} />}>
      {alias ? <div key={selected} className="min-w-0 space-y-3">
        <div className="wrap-anywhere">
          <SettingsDetailHeader inlineActions selectableTitle title={text(alias.label) || text(alias.id) || t("admin.modelCatalog.newAlias")}
            actions={<DashboardIconCap size="small" label={t("admin.modelCatalog.deleteAlias")} disabled={disabled} onClick={() => form.removeRow("preset_aliases", selected)}><Trash2 className="size-4" aria-hidden="true" /></DashboardIconCap>} />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {textField("id", t("admin.modelCatalog.id"), !isNewRow(selected, aliases.length, form.added.preset_aliases))}
          {textField("label", t("admin.modelCatalog.label"))}
          <SelectField fieldKey={key("target")} errors={errors} disabled={disabled} label={t("admin.modelCatalog.aliasTarget")} value={text(alias.target)}
            options={unique(strings(rowsOf(catalog, "presets").map(row => row.id)))} onChange={value => set("target", value ?? "")} />
        </div>
      </div> : null}
    </SettingsListDetailFrame>
  </section>;
}
