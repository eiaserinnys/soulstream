import type { Translate } from "../../../i18n/src/languages";
import { asRecord } from "../../../wire-schema/src/json_record";

export const TURN_USAGE_SEPARATOR = " · ";

export function turnCompleteLabel(t: Translate): string {
  return t("jobs.monitoring.turnComplete");
}

const decimalOptions = { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false };

export function formatTurnCompleteStats(input: {
  usage?: unknown;
  turnCostUsd?: unknown;
  sessionCostUsd?: unknown;
  sessionCostPartial?: unknown;
}, locale = "en-US", t: Translate): string | undefined {
  const parts: string[] = [];
  const usage = asRecord(input.usage);
  if (usage) {
    const inputTokens = asFiniteNumber(usage.input_tokens);
    const outputTokens = asFiniteNumber(usage.output_tokens);
    if (inputTokens !== undefined && outputTokens !== undefined) {
      const claudeCacheTokens =
        (asFiniteNumber(usage.cache_read_input_tokens) ?? 0)
        + (asFiniteNumber(usage.cache_creation_input_tokens) ?? 0);
      const codexCachedTokens = asFiniteNumber(usage.cached_input_tokens) ?? 0;
      const cacheTokens = claudeCacheTokens || codexCachedTokens || 0;
      const totalInputTokens = inputTokens + claudeCacheTokens;
      const tokens = totalInputTokens.toLocaleString(locale);
      parts.push(cacheTokens > 0
        ? t("shared.turnUsage.inputWithCache", { tokens, cache: cacheTokens.toLocaleString(locale) })
        : t("shared.turnUsage.input", { tokens }));
      parts.push(t("shared.turnUsage.output", { tokens: outputTokens.toLocaleString(locale) }));
    }
  }

  const turnCostUsd = asFiniteNumber(input.turnCostUsd);
  if (turnCostUsd !== undefined) {
    const sessionCostUsd = asFiniteNumber(input.sessionCostUsd);
    const price = formatPrice(turnCostUsd, locale);
    parts.push(sessionCostUsd === undefined
      ? t("shared.turnUsage.listPrice", { price })
      : t("shared.turnUsage.listPriceWithSession", {
        price,
        session: `${formatPrice(sessionCostUsd, locale)}${input.sessionCostPartial === true ? "+" : ""}`,
      }));
  }

  return parts.length > 0 ? parts.join(TURN_USAGE_SEPARATOR) : undefined;
}

export function formatContextUsageText(input: {
  usedTokens?: unknown;
  maxTokens?: unknown;
  percent?: unknown;
  estimated?: unknown;
}, locale = "en-US", t: Translate): string | undefined {
  const usedTokens = asFiniteNumber(input.usedTokens);
  const maxTokens = asFiniteNumber(input.maxTokens);
  if (usedTokens === undefined || maxTokens === undefined) return undefined;

  const usage = t(input.estimated === true ? "shared.turnUsage.contextEstimated" : "shared.turnUsage.context", {
    used: usedTokens.toLocaleString(locale),
    max: maxTokens.toLocaleString(locale),
  });
  const percent = asFiniteNumber(input.percent);
  return percent === undefined ? usage : `${usage} (${percent.toLocaleString(locale, decimalOptions)}%)`;
}

export function formatTurnUsageCaptionTitle(input: {
  percent?: unknown;
  estimated?: unknown;
  usage?: unknown;
  turnCostUsd?: unknown;
}, locale = "en-US", t: Translate): string | undefined {
  const parts: string[] = [];
  const percent = asFiniteNumber(input.percent);
  if (percent !== undefined) {
    parts.push(t(input.estimated === true ? "shared.turnUsage.contextPercentEstimated" : "shared.turnUsage.contextPercent", {
      percent: percent.toLocaleString(locale, decimalOptions),
    }));
  }

  const turnCostUsd = asFiniteNumber(input.turnCostUsd);
  if (turnCostUsd !== undefined) {
    parts.push(t("shared.turnUsage.listPrice", { price: formatPrice(turnCostUsd, locale) }));
  }

  if (parts.length > 0) return parts.join(TURN_USAGE_SEPARATOR);
  return formatTurnCompleteStats({ usage: input.usage }, locale, t);
}

function formatPrice(value: number, locale: string): string {
  const fixed = value.toFixed(2);
  if (value > 0 && fixed === "0.00") return "<$0.01";

  const decimalIndex = fixed.indexOf(".");
  const whole = fixed.slice(0, decimalIndex);
  const fraction = fixed.slice(decimalIndex + 1);
  return `$${Number(whole).toLocaleString(locale)}.${fraction}`;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
