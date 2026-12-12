import { Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { DashboardIconCap } from "../../../../packages/soul-ui/src/components/DashboardIconCap";
import { asRecord } from "../../../../packages/wire-schema/src/json_record";
import { SectionHeading } from "../AgentAtomContextFields";
import { SettingsDetailHeader, SettingsListDetailFrame } from "../config/SettingsListDetail";
import { RATE_KEYS, rowsOf, SNAPSHOT_KEYS, strings, text } from "../../../../packages/wire-schema/src/model_catalog_document";
import { childRecord, errorRows, isNewRow, rowAt, setKey, type CatalogForm } from "./model-catalog-document";
import { holdRates, readHeldRates } from "./model-catalog-draft";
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
const snapshotLabels = {
  currency: "admin.modelCatalog.currency",
  unit: "admin.modelCatalog.unit",
  as_of: "admin.modelCatalog.asOf",
  checked_at: "admin.modelCatalog.checkedAt",
  model_mapping_version: "admin.modelCatalog.mappingVersion",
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
  const set = (field: string, value: unknown) => form.change(key(field), draft => setKey(rowAt(draft, "models", selected), field, value));
  const identity = JSON.stringify([row?.provider, row?.model]);
  function setUnpriced(unpriced: boolean) {
    if (unpriced) holdRates(identity, row?.rates);
    set("rates", unpriced ? null : readHeldRates(identity) ?? emptyRates());
  }
  const textField = (name: string, label: string, options: { readOnly?: boolean; optional?: boolean } = {}) => <TextField key={name} fieldKey={key(name)} errors={errors} label={label} value={text(row?.[name])}
    readOnly={options.readOnly} onChange={value => set(name, options.optional && !value ? undefined : value)} />;

  return <section data-catalog-section="prices" aria-label={t("admin.modelCatalog.prices")} className="min-w-0">
    <SectionHeading title={t("admin.modelCatalog.prices")} actionLabel={t("admin.modelCatalog.addModel")} onAction={() => form.addRow("models", blankModel())} />
    <div className="space-y-3">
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
            onChange={setUnpriced} />
          {row.rates === null ? null : <div role="group" aria-label={t("admin.modelCatalog.rates")} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {RATE_KEYS.map(rate => <ParsedField key={rate} fieldKey={key(`rates.${rate}`)} errors={errors} label={t(rateLabels[rate])} inputMode="decimal"
              value={asRecord(row.rates)?.[rate] ?? null} format={text} parse={parseNumber<unknown>(null)}
              onCommit={value => form.change(key(`rates.${rate}`), draft => { childRecord(rowAt(draft, "models", selected), "rates")[rate] = value; })} />)}
          </div>}
          {textField("source", t("admin.modelCatalog.source"), { optional: true })}
        </div> : null}
      </SettingsListDetailFrame>
      <PriceBasis form={form} />
    </div>
  </section>;
}

function PriceBasis({ form }: { form: CatalogForm }) {
  const { t } = useTranslation();
  const snapshot = asRecord(form.document.price_snapshot);
  return <div role="group" aria-labelledby="model-catalog-price-basis" className="min-w-0">
    <h4 id="model-catalog-price-basis" className="mb-2 text-sm font-medium">{t("admin.modelCatalog.priceBasis")}</h4>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {SNAPSHOT_KEYS.map(name => <TextField key={name} fieldKey={`price_snapshot.${name}`} errors={form.errors} label={t(snapshotLabels[name])} value={text(snapshot?.[name])}
        onChange={value => form.change(`price_snapshot.${name}`, draft => { childRecord(draft, "price_snapshot")[name] = value; })} />)}
    </div>
  </div>;
}
