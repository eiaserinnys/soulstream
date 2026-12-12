import { resolvePresetProvider, type ModelCatalogConfig } from "@soulstream/model-catalog";
import { resolveStages, type TurnSummaryConfig, type TurnSummaryStage } from "./turn_summary_config.js";

export function makePersistentSummaryConfig(config: TurnSummaryConfig, sessionPresetId: string | null | undefined, catalog: ModelCatalogConfig): TurnSummaryConfig {
  if (config.turnEnabled && config.sessionEnabled) return config;
  const preset = catalog.presets.find((item) => item.id === sessionPresetId);
  const provider = preset === undefined ? undefined : resolvePresetProvider(preset, catalog);
  const handoff = provider === undefined || provider === "unknown" ? undefined : catalog.task_defaults.persistent_handoff_summary?.[provider];
  const first = handoff === undefined ? [] : resolveStages(catalog, [handoff]);
  const stages = (configured: readonly TurnSummaryStage[]): TurnSummaryStage[] => {
    const unique: TurnSummaryStage[] = [];
    for (const stage of [...first, ...configured]) {
      if (!unique.some((item) => item.backend === stage.backend && item.model === stage.model)) unique.push(stage);
    }
    return unique;
  };
  return {
    ...config,
    provider: "codex",
    fallbackOnAnyError: [
      ...(!config.turnEnabled ? ["turn" as const] : []),
      ...(!config.sessionEnabled ? ["session" as const] : []),
    ],
    turnEnabled: true,
    sessionEnabled: true,
    turnStages: config.turnEnabled ? config.turnStages : stages(config.turnStages),
    sessionStages: config.sessionEnabled ? config.sessionStages : stages(config.sessionStages),
  };
}
