import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ModelCatalogConfig } from "@soulstream/model-catalog";

type Price = ModelCatalogConfig["price_snapshot"];

export function determineCatalogPrice(previous: ModelCatalogConfig | null, next: ModelCatalogConfig): Price {
  const metadata = next.price_snapshot;
  if (!previous) return { ...metadata, price_version: randomUUID(), rate_compatible_price_versions: [] };
  const old = previous.price_snapshot;
  const changedMapping = old.currency !== metadata.currency || old.unit !== metadata.unit
    || !isDeepStrictEqual(previous.provider_model_prefixes, next.provider_model_prefixes);
  const oldRows = new Map(previous.models.map(row => [row.model, row]));
  const nextRows = new Map(next.models.map(row => [row.model, row]));
  const changedRates = changedMapping || previous.models.some(row => {
    const current = nextRows.get(row.model);
    return !current || row.provider !== current.provider || !isDeepStrictEqual(row.aliases, current.aliases)
      || !isDeepStrictEqual(row.rates, current.rates);
  });
  const added = next.models.some(row => !oldRows.has(row.model));
  const changedBilling = previous.models.some(row => {
    const current = nextRows.get(row.model);
    return current && (row.cache_write_billing ?? "separate") !== (current.cache_write_billing ?? "separate");
  });
  if (!changedRates && !added && !changedBilling) return { ...metadata, price_version: old.price_version,
    rate_compatible_price_versions: old.rate_compatible_price_versions };
  const known = new Set([old.price_version, ...(old.rate_compatible_price_versions ?? [])]);
  let version = randomUUID();
  while (known.has(version)) version = randomUUID();
  return { ...metadata, price_version: version,
    rate_compatible_price_versions: changedRates ? [] : [...known] };
}
