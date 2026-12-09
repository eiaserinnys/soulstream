import { isRecord } from "../../../../packages/wire-schema/src/json_record";
import { createKeptDraft } from "../config/json-document-draft";

const kept = createKeptDraft();
export const { read: readKeptDraft, keep: keepDraft } = kept;

export type AddedRows = { presets: number; models: number; preset_aliases: number };

let addedRows: AddedRows = { presets: 0, models: 0, preset_aliases: 0 };
export const readAddedRows = () => addedRows;
export const keepAddedRows = (next: AddedRows) => { addedRows = next; };

const heldRates = new Map<string, unknown>();
export const readHeldRates = (row: string) => heldRates.get(row);
export const holdRates = (row: string, rates: unknown) => { heldRates.set(row, rates); };

export function clearKeptDraft() {
  kept.clear();
  heldRates.clear();
  addedRows = { presets: 0, models: 0, preset_aliases: 0 };
}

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
