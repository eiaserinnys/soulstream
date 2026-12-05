import { useTranslation } from "react-i18next";
import { FrameLoading } from "../../../../packages/soul-ui/src/components/FrameLoading";
import { Button } from "../../../../packages/soul-ui/src/components/ui/button";
import { SettingsAlert, SettingsGroupBox } from "../config/SettingsListDetail";
import { SectionHeading } from "../AgentAtomContextFields";
import type { DiscoveredModel } from "./model-catalog-api";
import { rowsOf, type CatalogForm } from "./model-catalog-document";

export function ModelCatalogDiscoveredSection({ form, models, failed, disabled, retry }: {
  form: CatalogForm; models: DiscoveredModel[] | null; failed: boolean; disabled: boolean; retry(): void;
}) {
  const { t } = useTranslation();
  const presets = rowsOf(form.document, "presets");
  const visible = models?.filter(model => !presets.some(preset => preset.id === model.id || (preset.backend === model.backend && preset.model === model.model))) ?? [];
  return <section data-catalog-section="discovered" aria-label={t("admin.modelCatalog.discovered")} className="min-w-0">
    <SectionHeading title={t("admin.modelCatalog.discovered")} />
    {failed ? <div className="space-y-2"><SettingsAlert><span data-v3-selectable-content="true">{t("admin.modelCatalog.discoveredError")}</span></SettingsAlert>
      <Button type="button" size="sm" variant="outline" onClick={retry}>{t("jobs.common.retry")}</Button></div> : !models ? <FrameLoading inline label={t("jobs.common.loading")} /> : visible.length === 0 ? <p className="text-sm">{t("admin.modelCatalog.discoveredEmpty")}</p> :
      <div className="space-y-2">{visible.map(({ nodes, ...model }) => <SettingsGroupBox key={model.id}>
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 basis-64 flex-1">
            <p data-discovered-title data-v3-selectable-content="true" className="text-sm font-medium">{model.label}</p>
            <p data-discovered-subtitle data-v3-selectable-content="true" className="text-xs text-muted-foreground">{model.backend} · {model.model} · {nodes.join(", ")}</p>
          </div>
          <div className="ml-auto"><Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => form.addRow("presets", model)}>{t("admin.modelCatalog.addDiscovered")}</Button></div>
        </div>
      </SettingsGroupBox>)}</div>}
  </section>;
}
