import { BACKEND_DEFAULT_PROVIDER_IDS, UNKNOWN_MODEL_PROVIDER, type ModelCatalogConfig } from "@soulstream/model-catalog";
import { USAGE_STATS_UNKNOWN_PROVIDER_LABEL, type UsageStatsOptions } from "@soulstream/wire-schema/session-statistics";

/**
 * Selectable providers in a stable order: backend defaults, catalogue entries,
 * other ids seen in the data, then `unknown`. Dashboard colors follow this order.
 */
export function sessionStatisticsProviderRoster(
  catalog: ModelCatalogConfig | undefined,
  dataProviders: readonly string[],
): UsageStatsOptions["providers"] {
  const labels = new Map(catalog?.providers?.map((provider) => [provider.id, provider.label]));
  const ids = new Set([...BACKEND_DEFAULT_PROVIDER_IDS, ...labels.keys(), ...[...dataProviders].sort()]);
  ids.delete(UNKNOWN_MODEL_PROVIDER);
  return [
    ...[...ids].map((provider) => ({ provider, label: labels.get(provider) ?? provider })),
    { provider: UNKNOWN_MODEL_PROVIDER, label: USAGE_STATS_UNKNOWN_PROVIDER_LABEL },
  ];
}
