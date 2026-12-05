import { findModelRow, type ModelCatalogConfig } from "@soulstream/model-catalog";
import { sessionStatisticsSourceKey } from "./session_statistics_aggregate.js";
import { SESSION_STATISTICS_SUBAGENT_PART } from "./session_statistics_costs.js";
import type { SessionStatisticsReadResult } from "./session_statistics_types.js";
import { priceNormalizedUsage } from "./session_statistics_usage_candidates.js";

export function withSessionStatisticsSubagentRows(
  read: SessionStatisticsReadResult,
  catalog: ModelCatalogConfig,
): SessionStatisticsReadResult {
  if (!read.subagentUsage?.size) return read;
  const rows = [...read.rows];
  const costDecimals = new Map(read.costDecimals);
  const seen = new Set<string>();
  for (const row of read.rows) {
    const fact = row.fact;
    if (row.row_kind !== "usage" || row.state !== "owned" || row.representation !== "aggregate"
      || fact?.fact_kind !== "usage") continue;
    const eventId = Number(fact.event_id);
    const eventKey = JSON.stringify([row.session_id, eventId]);
    if (seen.has(eventKey)) continue;
    seen.add(eventKey);
    const rollup = read.subagentUsage.get(row.session_id)?.rollups.get(eventId);
    if (!rollup) continue;
    for (const model of rollup.subagent_models) {
      const usage = {
        input_total: model.input_tokens,
        cache_read: model.cached_input_tokens,
        cache_write: model.cache_write_tokens,
        output_total: model.output_tokens,
        total_tokens: model.input_tokens + model.output_tokens,
        reasoning_output: null,
      };
      const partKey = `${SESSION_STATISTICS_SUBAGENT_PART}${model.model}`;
      const price = priceNormalizedUsage(catalog, usage,
        findModelRow(catalog, model.model)?.provider ?? fact.provider, model.model);
      const subagentFact = { ...fact, ...usage, ...price, part_key: partKey,
        model: model.model, representation: "model_breakdown" as const, raw_numeric: null };
      rows.push({ ...row, fact: subagentFact, representation: "model_breakdown" });
      if (price.known_cost_usd !== null) {
        costDecimals.set(sessionStatisticsSourceKey(row.session_id, fact.event_id, partKey),
          price.known_cost_usd.toFixed(12));
      }
    }
  }
  return { ...read, rows, costDecimals, subagentUsage: undefined };
}
