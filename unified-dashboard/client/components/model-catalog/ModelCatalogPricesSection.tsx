import { Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { DashboardIconCap } from "../../../../packages/soul-ui/src/components/DashboardIconCap";
import { asRecord } from "../../../../packages/wire-schema/src/json_record";
import { SectionHeading } from "../AgentAtomContextFields";
import { SettingsDetailHeader, SettingsListDetailFrame } from "../config/SettingsListDetail";
import { childRecord, errorRows, isNewRow, RATE_KEYS, rowAt, rowsOf, setKey, strings, text, type CatalogForm } from "./model-catalog-document";
import { parseNumber, ParsedField, SelectField, TextField, ToggleField } from "./model-catalog-fields";
import { providerOptions } from "./model-catalog-providers";
import { ModelCatalogRowList } from "./ModelCatalogRowList";

const emptyRates = () => Object.fromEntries(RATE_KEYS.map(key => [key, null]));
const blankModel = () => ({ provider: "", model: "", aliases: [], rates: emptyRates() });
const rateLabels = {
  input: "admin.modelCatalog.rateInput",
  cache_read: "admin.modelCatalog.rateCacheRead",
  cache_write_5m: "admin.modelCatalog.rateCacheWrite5m",
  cache_write_1h: "admin.modelCatalog.rateCacheWrite1h",
  output: "admin.modelCatalog.rateOutput",
} as const;
const splitAliases = (typed: string) => typed.split(",").map(alias => alias.trim()).filter(Boolean);

export function ModelCatalogPricesSection({ form }: { form: CatalogForm }) {
  const { t } = useTranslation();
  const { document: catalog, errors, disabled } = form;
  const models = rowsOf(catalog, "models");
  const selected = Math.max(0, Math.min(form.view.model, models.length - 1));
  const row = models[selected];
  const invalid = errorRows(errors, "models");
  const rows = models.map((item, index) => ({
    index,
    title: text(item.display_name) || text(item.model) || t("admin.modelCatalog.newModel"),
    meta: [item.provider, item.model].map(text).filter(Boolean).join(" · "),
    invalid: invalid.includes(index),
  }));

  const key = (field: string) => `models.${selected}.${field}`;
  const set = (field: string, value: unknown) => form.change(draft => setKey(rowAt(draft, "models", selected), field, value));
  const textField = (name: string, label: string, options: { readOnly?: boolean; optional?: boolean } = {}) => <TextField key={name} fieldKey={key(name)} errors={errors} label={label} value={text(row?.[name])}
    readOnly={options.readOnly} onChange={value => set(name, options.optional && !value ? undefined : value)} />;

  return <section data-catalog-section="prices" aria-label={t("admin.modelCatalog.prices")} className="min-w-0">
    <SectionHeading title={t("admin.modelCatalog.prices")} actionLabel={t("admin.modelCatalog.addModel")} onAction={() => form.addRow("models", blankModel())} />
    <SettingsListDetailFrame testId="model-catalog-prices" list={<ModelCatalogRowList rows={rows} selected={selected} emptyText={t("admin.modelCatalog.noModels")} onSelect={index => form.setView({ model: index })} />}>
      {row ? <div key={selected} className="min-w-0 space-y-3">
        <div className="wrap-anywhere">
          <SettingsDetailHeader inlineActions selectableTitle title={text(row.display_name) || text(row.model) || t("admin.modelCatalog.newModel")}
            actions={<DashboardIconCap size="small" label={t("admin.modelCatalog.deleteModel")} disabled={disabled} onClick={() => form.removeRow("models", selected)}><Trash2 className="size-4" aria-hidden="true" /></DashboardIconCap>} />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {textField("model", t("admin.modelCatalog.model"), { readOnly: !isNewRow(selected, models.length, form.added.models) })}
          <SelectField fieldKey={key("provider")} errors={errors} disabled={disabled} label={t("admin.modelCatalog.provider")} value={text(row.provider)} options={providerOptions(catalog)} onChange={value => set("provider", value ?? "")} />
          {textField("display_name", t("admin.modelCatalog.displayName"), { optional: true })}
          <ParsedField fieldKey={key("aliases")} errors={errors} label={t("admin.modelCatalog.aliases")}
            value={strings(row.aliases)} format={aliases => aliases.join(", ")} parse={splitAliases}
            onCommit={aliases => set("aliases", aliases.length || "aliases" in row ? aliases : undefined)} />
        </div>
        <ToggleField fieldKey={key("rates")} errors={errors} disabled={disabled} kind="checkbox" label={t("admin.modelCatalog.unpriced")} checked={row.rates === null}
          onChange={unpriced => set("rates", unpriced ? null : emptyRates())} />
        {row.rates === null ? null : <div role="group" aria-label={t("admin.modelCatalog.rates")} className="grid grid-cols-2 items-end gap-3 sm:grid-cols-3">
          {RATE_KEYS.map(rate => <ParsedField key={rate} fieldKey={key(`rates.${rate}`)} errors={errors} label={t(rateLabels[rate])} inputMode="decimal"
            value={asRecord(row.rates)?.[rate] ?? null} format={text} parse={parseNumber<unknown>(null)}
            onCommit={value => form.change(draft => { childRecord(rowAt(draft, "models", selected), "rates")[rate] = value; })} />)}
        </div>}
        {textField("source", t("admin.modelCatalog.source"), { optional: true })}
      </div> : null}
    </SettingsListDetailFrame>
  </section>;
}
