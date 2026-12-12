import type { UsageStatsOptions } from "../../../../packages/wire-schema/src/session_statistics";

const PALETTE_SIZE = 5;

/** Colors follow the server's provider order, so any listed id gets a defined one. */
export function usageStatsProviderColor(provider: string, providers: UsageStatsOptions["providers"]): string {
  const index = providers.findIndex(item => item.provider === provider);
  if (provider === "unknown" || index < 0) return "var(--v3-text-tertiary)";
  return `var(--usage-stats-provider-${(index % PALETTE_SIZE) + 1})`;
}
