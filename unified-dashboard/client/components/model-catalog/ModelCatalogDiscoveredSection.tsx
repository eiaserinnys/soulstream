import { useTranslation } from "react-i18next";
import { FrameLoading } from "../../../../packages/soul-ui/src/components/FrameLoading";
import { Button } from "../../../../packages/soul-ui/src/components/ui/button";
import { SettingsDetailHeader, SettingsGroupBox } from "../config/SettingsListDetail";
import { SectionHeading } from "../AgentAtomContextFields";
import type { DiscoveredModel } from "./model-catalog-api";
import { rowsOf, type CatalogForm } from "./model-catalog-document";

export function ModelCatalogDiscoveredSection({ form, models, failed, disabled }: {
  form: CatalogForm; models: DiscoveredModel[] | null; failed: boolean; disabled: boolean;
}) {
  const { t } = useTranslation();
  const presets = rowsOf(form.document, "presets");
  const visible = models?.filter(model => !presets.some(preset => preset.id === model.id || (preset.backend === model.backend && preset.model === model.model))) ?? [];
  return <section data-catalog-section="discovered" aria-label={t("admin.modelCatalog.discovered")} className="min-w-0">
    <SectionHeading title={t("admin.modelCatalog.discovered")} />
    {failed ? <p role="status">{t("admin.modelCatalog.discoveredError")}</p> : !models ? <FrameLoading inline label={t("jobs.common.loading")} /> : visible.length === 0 ? <p>{t("admin.modelCatalog.discoveredEmpty")}</p> :
      <div className="space-y-2">{visible.map(({ nodes, ...model }) => <SettingsGroupBox key={model.id}>
        <SettingsDetailHeader title={model.label} subtitle={`${model.backend} · ${model.model} · ${nodes.join(", ")}`} inlineActions
          actions={<Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => form.addRow("presets", model)}>{t("admin.modelCatalog.addDiscovered")}</Button>} />
      </SettingsGroupBox>)}</div>}
  </section>;
}
