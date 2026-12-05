import { useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { DashboardIconCap } from "../../../../packages/soul-ui/src/components/DashboardIconCap";
import { Button } from "../../../../packages/soul-ui/src/components/ui/button";
import { Input } from "../../../../packages/soul-ui/src/components/ui/input";
import { MODEL_BACKENDS, MODEL_REASONING_EFFORTS } from "../../../../packages/model-catalog/src/index";
import { SectionHeading } from "../AgentAtomContextFields";
import { SettingsDetailHeader, SettingsListDetailFrame } from "../config/SettingsListDetail";
import { errorRows, isNewRow, list, rowAt, rowsOf, setKey, strings, text, unique, type CatalogForm } from "./model-catalog-document";
import { CheckGroupField, parseNumber, ParsedField, SelectField, TextField, ToggleField } from "./model-catalog-fields";
import { ModelCatalogRowList } from "./ModelCatalogRowList";
import { providerOptions } from "./model-catalog-providers";

const blankPreset = () => ({ id: "", label: "", backend: "", model: "" });

export function ModelCatalogPresetsSection({ form }: { form: CatalogForm }) {
  const { t } = useTranslation();
  const { document: catalog, errors, disabled, view } = form;
  const presets = rowsOf(catalog, "presets");
  const selected = Math.max(0, Math.min(view.preset, presets.length - 1));
  const preset = presets[selected];
  const invalid = errorRows(errors, "presets");
  const query = view.query.trim().toLocaleLowerCase();
  const rows = presets
    .map((item, index) => ({ index, title: text(item.label) || text(item.id) || t("admin.modelCatalog.newPreset"), meta: text(item.id), invalid: invalid.includes(index), haystack: [item.id, item.label, item.model].map(text).join("\n") }))
    .filter(row => !query || row.haystack.toLocaleLowerCase().includes(query));

  const key = (field: string) => `presets.${selected}.${field}`;
  const set = (field: string, value: unknown) => form.change(draft => setKey(rowAt(draft, "presets", selected), field, value));
  const field = (name: string) => ({ fieldKey: key(name), errors, disabled });
  const textField = (name: string, label: string, readOnly = false) => <TextField key={name} fieldKey={key(name)} errors={errors} label={label} value={text(preset?.[name])} readOnly={readOnly} onChange={value => set(name, value)} />;
  const efforts = strings(preset?.supported_efforts);

  const picker = <>
    <Input type="search" className="mb-2" aria-label={t("admin.modelCatalog.search")} placeholder={t("admin.modelCatalog.search")} value={view.query}
      onChange={event => form.setView({ query: event.target.value })}
      onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} />
    <ModelCatalogRowList rows={rows} selected={selected} emptyText={t(presets.length ? "admin.modelCatalog.noMatch" : "admin.modelCatalog.noPresets")} onSelect={index => form.setView({ preset: index })} />
  </>;

  return <section data-catalog-section="presets" aria-label={t("admin.modelCatalog.presets")} className="min-w-0">
    <SectionHeading title={t("admin.modelCatalog.presets")} actionLabel={t("admin.modelCatalog.addPreset")} onAction={() => form.addRow("presets", blankPreset())} />
    <div className="space-y-3">
      <SettingsListDetailFrame testId="model-catalog-presets" list={picker}>
        {preset ? <div key={selected} className="min-w-0 space-y-3">
          <div className="wrap-anywhere">
            <SettingsDetailHeader inlineActions selectableTitle title={text(preset.label) || text(preset.id) || t("admin.modelCatalog.newPreset")}
              actions={<DashboardIconCap size="small" label={t("admin.modelCatalog.deletePreset")} disabled={disabled} onClick={() => form.removeRow("presets", selected)}><Trash2 className="size-4" aria-hidden="true" /></DashboardIconCap>} />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {textField("id", t("admin.modelCatalog.id"), !isNewRow(selected, presets.length, form.added.presets))}
            {textField("label", t("admin.modelCatalog.label"))}
            <SelectField {...field("backend")} label={t("admin.modelCatalog.backend")} value={text(preset.backend)} options={MODEL_BACKENDS} onChange={value => set("backend", value ?? "")} />
            {textField("model", t("admin.modelCatalog.model"))}
            <SelectField {...field("provider")} optional label={t("admin.modelCatalog.provider")} value={text(preset.provider)} options={providerOptions(catalog)} onChange={value => set("provider", value)} />
            <SelectField {...field("group")} optional label={t("admin.modelCatalog.group")} value={text(preset.group)} options={unique(strings(catalog.groups))} onChange={value => set("group", value)} />
          </div>
          <CheckGroupField {...field("supported_efforts")} label={t("admin.modelCatalog.efforts")} options={unique([...MODEL_REASONING_EFFORTS, ...efforts])} selected={efforts}
            onChange={next => set("supported_efforts", next.length ? next : undefined)} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <SelectField {...field("default_effort")} optional label={t("admin.modelCatalog.defaultEffort")} value={text(preset.default_effort)} options={efforts.length ? efforts : MODEL_REASONING_EFFORTS} onChange={value => set("default_effort", value)} />
            <ParsedField fieldKey={key("context_window")} errors={errors} label={t("admin.modelCatalog.contextWindow")} inputMode="numeric"
              value={preset.context_window} format={text} parse={parseNumber<unknown>(undefined)} onCommit={value => set("context_window", value)} />
          </div>
          <ToggleField {...field("trusted_execution")} kind="switch" label={t("admin.modelCatalog.trusted")} checked={preset.trusted_execution === true} onChange={checked => set("trusted_execution", checked || undefined)} />
        </div> : null}
      </SettingsListDetailFrame>
      <GroupAdder form={form} />
    </div>
  </section>;
}

function GroupAdder({ form }: { form: CatalogForm }) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const groups = strings(form.document.groups);
  const next = name.trim();
  const addable = Boolean(next) && !groups.includes(next);
  function add() {
    if (!addable) return;
    form.change(draft => { draft.groups = [...list(draft.groups), next]; });
    setName("");
    input.current?.focus();
  }
  return <div className="min-w-0 text-sm">
    <label htmlFor="model-catalog-new-group" className="block text-xs font-medium">{t("admin.modelCatalog.groups")}</label>
    {groups.length ? <p data-v3-selectable-content="true">{groups.join(", ")}</p> : null}
    <div className="mt-1 flex items-center gap-2">
      <Input ref={input} id="model-catalog-new-group" className="min-w-0 max-w-xs" placeholder={t("admin.modelCatalog.newGroup")} value={name}
        onChange={event => setName(event.target.value)}
        onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); add(); } }} />
      <Button type="button" size="sm" variant="outline" className="shrink-0" disabled={!addable} onClick={add}>{t("admin.modelCatalog.addGroup")}</Button>
    </div>
  </div>;
}
