import { sampleModelCatalog } from "../helpers/model_catalog.js";

import { describe, expect, it } from "vitest";

import {
  priceInferenceUsage,
  priceInferenceUsageComponents,
  normalizePricedModelId,
} from "@soulstream/model-catalog/inference-pricing";

import {
  antigravityTurnCostUsd,
  claudeTurnCostUsd,
  codexTurnCostUsd,
} from "../../src/engine/list_price.js";

const catalog = sampleModelCatalog();

describe("list price turn cost", () => {
  it("exposes the supplied snapshot version", () => {
    const result = priceInferenceUsage(catalog, { provider: "claude", model: "claude-model-a", input_total: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0, cache_write_unknown: 0, output_total: 0 });
    expect(result.price_version).toBe("price-a");
  });
  it("prices only explicitly timed cache writes", () => {
    const unknown = { input_tokens: 4, cache_read_input_tokens: 100, cache_creation_input_tokens: 10, output_tokens: 20 };
    const timed = { ...unknown, cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 0 } };
    expect(claudeTurnCostUsd(catalog, unknown, "claude-model-a")).toBeUndefined();
    expect(claudeTurnCostUsd(catalog, timed, "claude-model-a")).toBe(0.000238);
  });
  it("calculates Codex input and cached input without adding reasoning tokens", () => {
    expect(codexTurnCostUsd(catalog, { input_tokens: 14_124, cached_input_tokens: 12_288, output_tokens: 5 }, "codex-model-c")).toBe(0.00799);
  });
  it("prices models and aliases using their own provider rates", () => {
    const usage = { input_tokens: 15, cache_read_input_tokens: 150, output_tokens: 53 };
    expect(claudeTurnCostUsd(catalog, usage, "deepseek-model-e")).toBe(0.000151);
    expect(claudeTurnCostUsd(catalog, usage, "deepseek-alias-e")).toBe(0.000151);
    expect(claudeTurnCostUsd(catalog, usage, "antigravity-model-d")).toBe(0.000575);
  });
  it("normalizes dated and bracketed suffixes and requires exact model matches", () => {
    expect(normalizePricedModelId("claude-model-a-20251001")).toBe("claude-model-a");
    expect(normalizePricedModelId("claude-model-a[1m]")).toBe("claude-model-a");
    expect(normalizePricedModelId("claude-model-a")).toBe("claude-model-a");
    expect(claudeTurnCostUsd(catalog, { input_tokens: 1, output_tokens: 0 }, "claude-model-a[1m]")).toBe(0.000002);
    expect(claudeTurnCostUsd(catalog, { input_tokens: 1, output_tokens: 0 }, "claude-model-unknown")).toBeUndefined();
  });
  it("prices 5-minute and 1-hour writes separately", () => {
    expect(claudeTurnCostUsd(catalog, { input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 2_000, cache_creation: { ephemeral_5m_input_tokens: 1_000, ephemeral_1h_input_tokens: 1_000 }, output_tokens: 0 }, "claude-model-a")).toBe(0.007);
  });
  it("omits prices for unknown models and non-record usage", () => {
    expect(codexTurnCostUsd(catalog, { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 }, "codex-unknown")).toBeUndefined();
    expect(claudeTurnCostUsd(catalog, null, "claude-model-a")).toBeUndefined();
  });
  it("prices Antigravity thinking tokens as output", () => {
    const usage = { input_tokens: 165, cached_input_tokens: 150, output_tokens: 30, reasoning_output_tokens: 23 };
    expect(antigravityTurnCostUsd(catalog, usage, "antigravity-model-d")).toBe(0.000575);
    expect(antigravityTurnCostUsd(catalog, usage, "antigravity-unknown")).toBeUndefined();
    expect(antigravityTurnCostUsd(catalog, null, "antigravity-model-d")).toBeUndefined();
  });
});

describe("fixed inference price reference", () => {
  const completeInput = {
    input_total: 1_000,
    cache_read: 100,
    cache_write_5m: 0,
    cache_write_1h: 0,
    cache_write_unknown: 0,
    output_total: 1_000,
  };

  it.each([
    ["claude", "claude-model-a", 0.0069],
    ["codex", "codex-model-c", 0.00295],
    ["antigravity", "antigravity-model-d", 0.01181],
    ["deepseek", "deepseek-model-e", 0.002475],
    ["deepseek", "deepseek-alias-e", 0.002475],
  ])("prices the fixed %s reference row", (provider, model, expectedCost) => {
    const result = priceInferenceUsage(catalog, { provider, model, ...completeInput });

    expect(result.known_cost_usd).toBe(expectedCost);
    expect(result.price_version).toBe("price-a");
    expect(result.as_of).toBe("2025-01-01");
    expect(result.priced_tokens).toBe(2_000);
    expect(result.unpriced_tokens).toBe(0);
    expect(result.pricing_complete).toBe(true);
  });

  it("uses exact aliases and leaves Kimi and fuzzy names unknown", () => {
    const alias = priceInferenceUsage(catalog, {
      provider: "deepseek",
      model: "deepseek-alias-e",
      ...completeInput,
    });
    const kimi = priceInferenceUsage(catalog, {
      provider: "kimi",
      model: "kimi-for-coding",
      ...completeInput,
    });
    const fuzzy = priceInferenceUsage(catalog, {
      provider: "deepseek",
      model: "vendor/deepseek-flash",
      ...completeInput,
    });

    expect(alias.known_cost_usd).toBe(0.002475);
    expect(alias.pricing_complete).toBe(true);
    expect(kimi.known_cost_usd).toBeNull();
    expect(kimi.priced_tokens).toBe(0);
    expect(kimi.unpriced_tokens).toBe(2_000);
    expect(kimi.pricing_complete).toBe(false);
    expect(fuzzy.known_cost_usd).toBeNull();
  });

  it("prices cache hits once as an input subset", () => {
    const result = priceInferenceUsage(catalog, {
      provider: "codex",
      model: "codex-model-c",
      input_total: 10_000,
      cache_read: 10_000,
      cache_write_5m: 0,
      cache_write_1h: 0,
      cache_write_unknown: 0,
      output_total: 0,
    });

    expect(result.known_cost_usd).toBe(0.005);
    expect(result.priced_tokens).toBe(10_000);
    expect(result.unpriced_tokens).toBe(0);
    expect(result.pricing_complete).toBe(true);
  });

  it("returns a known subtotal and counts unknown cache TTL tokens once", () => {
    const result = priceInferenceUsage(catalog, {
      provider: "claude",
      model: "claude-model-a",
      input_total: 1_000,
      cache_read: 100,
      cache_write_5m: 100,
      cache_write_1h: 0,
      cache_write_unknown: 800,
      output_total: 100,
    });

    expect(result.known_cost_usd).toBe(0.0009);
    expect(result.priced_tokens).toBe(300);
    expect(result.unpriced_tokens).toBe(800);
    expect(result.pricing_complete).toBe(false);
    expect(result.unpriced_reasons).toContain("cache_write_ttl_unknown");
  });

  it("does not infer base input when cache volume is unknown", () => {
    const result = priceInferenceUsage(catalog, {
      provider: "claude",
      model: "claude-model-a",
      input_total: 1_000,
      cache_read: null,
      cache_write_5m: 0,
      cache_write_1h: 0,
      cache_write_unknown: 0,
      output_total: 100,
    });

    expect(result.known_cost_usd).toBe(0.0005);
    expect(result.priced_tokens).toBe(100);
    expect(result.unpriced_tokens).toBe(1_000);
    expect(result.pricing_complete).toBe(false);
    expect(result.unpriced_reasons).toContain("input_components_unknown");
  });

  it("distinguishes known zero cost from unknown pricing and usage", () => {
    const zero = priceInferenceUsage(catalog, {
      provider: "claude",
      model: "claude-model-a",
      input_total: 0,
      cache_read: 0,
      cache_write_5m: 0,
      cache_write_1h: 0,
      cache_write_unknown: 0,
      output_total: 0,
    });
    const unknown = priceInferenceUsage(catalog, {
      provider: "claude",
      model: "kimi-for-coding",
      input_total: null,
      cache_read: null,
      cache_write_5m: null,
      cache_write_1h: null,
      cache_write_unknown: null,
      output_total: null,
    });

    expect(zero.known_cost_usd).toBe(0);
    expect(zero.pricing_complete).toBe(true);
    expect(unknown.known_cost_usd).toBeNull();
    expect(unknown.unpriced_tokens).toBeNull();
    expect(unknown.pricing_complete).toBe(false);
  });
});

describe("precise inference price components", () => {
  it("splits a complete codex-model-c vector into exact read and non-cache decimals", () => {
    const input = {
      provider: "codex",
      model: "codex-model-c",
      input_total: 100,
      cache_read: 60,
      cache_write_5m: 0,
      cache_write_1h: 0,
      cache_write_unknown: 0,
      output_total: 20,
    };
    const components = priceInferenceUsageComponents(catalog, input);

    expect(components.price_version).toBe("price-a");
    expect(components.cache_read).toEqual({ known_cost_usd_decimal: "0.00003", is_partial: false });
    expect(components.non_cache).toEqual({ known_cost_usd_decimal: "0.00008", is_partial: false });
    expect(priceInferenceUsage(catalog, input).known_cost_usd).toBe(0.00011);
  });

  it("keeps the non-cache side partial for unknown-TTL cache writes without touching read", () => {
    const input = {
      provider: "codex",
      model: "codex-model-c",
      input_total: 100,
      cache_read: 60,
      cache_write_5m: 0,
      cache_write_1h: 0,
      cache_write_unknown: 10,
      output_total: 20,
    };
    const components = priceInferenceUsageComponents(catalog, input);

    expect(components.cache_read).toEqual({ known_cost_usd_decimal: "0.00003", is_partial: false });
    expect(components.non_cache).toEqual({ known_cost_usd_decimal: "0.00007", is_partial: true });
    expect(priceInferenceUsage(catalog, input).known_cost_usd).toBe(0.0001);
  });

  it("leaves read unknown while pricing the known output remainder", () => {
    const components = priceInferenceUsageComponents(catalog, {
      provider: "codex",
      model: "codex-model-c",
      input_total: 100,
      cache_read: null,
      cache_write_5m: 0,
      cache_write_1h: 0,
      cache_write_unknown: 0,
      output_total: 20,
    });

    expect(components.cache_read).toEqual({ known_cost_usd_decimal: null, is_partial: true });
    expect(components.non_cache).toEqual({ known_cost_usd_decimal: "0.00004", is_partial: true });
  });

  it("keeps read complete when the input total is unknown", () => {
    const components = priceInferenceUsageComponents(catalog, {
      provider: "codex",
      model: "codex-model-c",
      input_total: null,
      cache_read: 60,
      cache_write_5m: 0,
      cache_write_1h: 0,
      cache_write_unknown: 0,
      output_total: 20,
    });

    expect(components.cache_read).toEqual({ known_cost_usd_decimal: "0.00003", is_partial: false });
    expect(components.non_cache).toEqual({ known_cost_usd_decimal: "0.00004", is_partial: true });
  });

  it("returns both sides unknown for an unpriced model", () => {
    const components = priceInferenceUsageComponents(catalog, {
      provider: "codex",
      model: "gpt-unknown",
      input_total: 100,
      cache_read: 60,
      cache_write_5m: 0,
      cache_write_1h: 0,
      cache_write_unknown: 0,
      output_total: 20,
    });

    expect(components.cache_read).toEqual({ known_cost_usd_decimal: null, is_partial: true });
    expect(components.non_cache).toEqual({ known_cost_usd_decimal: null, is_partial: true });
  });

  it("distinguishes a confirmed zero component from a missing one", () => {
    const components = priceInferenceUsageComponents(catalog, {
      provider: "claude",
      model: "claude-model-a",
      input_total: 0,
      cache_read: 0,
      cache_write_5m: 0,
      cache_write_1h: 0,
      cache_write_unknown: 0,
      output_total: 0,
    });

    expect(components.cache_read).toEqual({ known_cost_usd_decimal: "0", is_partial: false });
    expect(components.non_cache).toEqual({ known_cost_usd_decimal: "0", is_partial: false });
  });

  it("prices 5-minute and 1-hour cache writes into the non-cache side", () => {
    const components = priceInferenceUsageComponents(catalog, {
      provider: "claude",
      model: "claude-model-a",
      input_total: 2_000,
      cache_read: 0,
      cache_write_5m: 1_000,
      cache_write_1h: 1_000,
      cache_write_unknown: 0,
      output_total: 0,
    });

    expect(components.cache_read).toEqual({ known_cost_usd_decimal: "0", is_partial: false });
    expect(components.non_cache).toEqual({ known_cost_usd_decimal: "0.007", is_partial: false });
  });

  it("marks a known write amount with an unknown rate as an unpriced non-cache part", () => {
    const separate = { ...catalog, models: catalog.models.map(row => ({ ...row, cache_write_billing: undefined })) };
    const components = priceInferenceUsageComponents(separate, {
      provider: "deepseek",
      model: "deepseek-alias-e",
      input_total: 1_000,
      cache_read: 100,
      cache_write_5m: 50,
      cache_write_1h: 0,
      cache_write_unknown: 0,
      output_total: 100,
    });

    expect(components.cache_read).toEqual({ known_cost_usd_decimal: "0.000025", is_partial: false });
    expect(components.non_cache).toEqual({ known_cost_usd_decimal: "0.000625", is_partial: true });
  });
});
