import { isRecord } from "../../../../packages/wire-schema/src/json_record";

export const catalogText = (value: unknown) => JSON.stringify(value, null, 2);

export const emptyCatalog = () => ({
  schema_version: 1,
  groups: [],
  presets: [],
  models: [],
  price_snapshot: {
    as_of: "",
    checked_at: "",
    currency: "",
    unit: "",
    model_mapping_version: "",
    refreshed_model_rows: {},
    sources: {},
    assumptions: [],
  },
  persistent_defaults: { model_preset: "", fallback_models: [] },
  task_defaults: {
    turn_summary: { model_preset: "" },
    turn_story: { model_preset: "" },
    instruction_extraction: { model_preset: "" },
  },
  provider_model_prefixes: [],
});

export function withoutServerPriceFields(value: unknown): unknown {
  if (!isRecord(value) || !isRecord(value.price_snapshot)) return value;
  const { price_version: _version, rate_compatible_price_versions: _compatible, ...price_snapshot } = value.price_snapshot;
  return { ...value, price_snapshot };
}

export function issueLines(issues: readonly unknown[]): string[] {
  return issues.flatMap(issue => {
    if (!isRecord(issue) || typeof issue.message !== "string") return [];
    const path = Array.isArray(issue.path) ? issue.path.join(".") : "";
    return [path ? `${path}: ${issue.message}` : issue.message];
  });
}
