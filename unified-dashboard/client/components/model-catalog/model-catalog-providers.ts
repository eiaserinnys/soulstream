import { BACKEND_DEFAULT_PROVIDER_IDS } from "../../../../packages/model-catalog/src/provider";
import { asRecord } from "../../../../packages/wire-schema/src/json_record";
import { list, rowsOf, strings, unique, type CatalogDocument } from "../../../../packages/wire-schema/src/model_catalog_document";

export function providerOptions(catalog: CatalogDocument): string[] {
  const named = [
    ...list(catalog.providers).map(item => asRecord(item)?.id),
    ...rowsOf(catalog, "presets").map(row => row.provider),
    ...rowsOf(catalog, "models").map(row => row.provider),
    ...list(catalog.provider_model_prefixes).map(item => asRecord(item)?.provider),
  ];
  return unique([...BACKEND_DEFAULT_PROVIDER_IDS, ...strings(named)]);
}
