import { loadAdvertisedPresets, type ModelPresetLookup } from "../mcp/tools/model_preset_preflight.js";
import type { Logger } from "pino";

import { readStoredPersistentSettings } from "@soulstream/wire-schema/persistent-session-settings";

import {
  readProviderUsageObservation,
  type DecisionProvider,
} from "../auth/provider_usage_observation.js";
import type { ProviderLimits } from "../auth/provider_limits.js";
import type { ProviderUsageCommandHandler } from "../auth/provider_usage.js";
import { DEFAULT_CONFIG, firstCallCacheEstimate, type FirstCallCacheBin } from "./persistent_decision_config.js";
import { findModelRow, resolvePresetProvider, UnknownModelPresetError } from "@soulstream/model-catalog";
import { extractPersistentGeneration } from "./task_metadata.js";
import type { GenerationCostProfile } from "./persistent_generation_cost.js";
import type {
  AccountObservation,
  DecisionInput,
  DecisionTrigger,
} from "./persistent_decision.js";
import type { ModelCatalog } from "../model_catalog.js";
import type { SessionDB } from "../db/session_db.js";
import type { SessionEventRow } from "@soulstream/mcp-contract";
import { asRecord } from "@soulstream/wire-schema/json-record";
import type { SSEEventPayload } from "../engine/protocol.js";
import type { Task } from "./task_models.js";
import { isClaudeAccountPoolTarget } from "./usage_provider.js";
import { isCacheKeepaliveInput } from "./persistent_keepalive_marker.js";

const DECISION_EVENT_WINDOW = 200;
/** 판정은 프리셋별 최신 first_call 하나만 쓰므로 최신 세대 기록 이만큼이면 충분하다. */
const GENERATION_METADATA_READ_LIMIT = 50;
const HUMAN_SOURCES = new Set(["browser", "soul-app", "slack"]);
const INPUT_EVENT_TYPES = new Set(["user_message", "intervention_sent"]);

interface GenerationMetadataCacheEntry {
  /** 이만큼의 이벤트까지 세대 기록을 합쳐 두었다. */
  upToEventId: number;
  events: SessionEventRow[];
}

/**
 * Task 인스턴스는 여러 턴과 세대 동안 메모리에 남는다. 판정마다 afterId = 0에서 세대 기록을
 * 다시 읽으면 원격 읽기가 5초 시한에 걸리므로, 마지막으로 합친 지점 이후만 읽어 재사용한다.
 */
const generationMetadataCache = new WeakMap<Task, GenerationMetadataCacheEntry>();

export interface PersistentDecisionInputDependencies {
  db: Pick<SessionDB, "readEvents">;
  modelCatalog: Pick<ModelCatalog, "resolve" | "snapshot">;
  lookup?: ModelPresetLookup;
  providerUsage: ProviderUsageCommandHandler;
  logger: Pick<Logger, "warn">;
}

export interface BuildPersistentDecisionInputOptions {
  task: Task;
  trigger: DecisionTrigger;
  now: Date;
  lastCallEndedAt?: string;
  limitResetAt?: string;
}

export async function buildPersistentDecisionInput(
  options: BuildPersistentDecisionInputOptions,
  deps: PersistentDecisionInputDependencies,
): Promise<DecisionInput> {
  const { task, trigger, now } = options;
  const events = await deps.db.readEvents(
    task.agentSessionId,
    Math.max(0, task.lastEventId - DECISION_EVENT_WINDOW),
    DECISION_EVENT_WINDOW,
  );
  const orderedEvents = [...events].sort((left, right) => left.id - right.id);
  const generationMetadataEvents = await readGenerationMetadataEvents(task, orderedEvents, deps);
  const contextUsage = latestContextUsage(orderedEvents);
  const catalog = deps.modelCatalog.snapshot();
  const settings = readStoredPersistentSettings(
    task.metadata,
    catalog.persistent_defaults.fallback_models,
  );
  const currentPreset = task.modelPreset!;
  const defaultModel = settings?.default_model?.model_preset ?? currentPreset;
  const fallbackModels = (settings?.fallback_models ?? catalog.persistent_defaults.fallback_models)
    .map((selection) => selection.model_preset);
  const presetProviders: Record<string, DecisionProvider> = {};
  const nonPoolClaudePresets = new Set<string>();
  presetProviders[currentPreset] = providerForPreset(currentPreset, deps.modelCatalog, catalog, nonPoolClaudePresets);
  presetProviders[defaultModel] = providerForPreset(defaultModel, deps.modelCatalog, catalog, nonPoolClaudePresets);
  const supportedFallbackModels: string[] = [];
  for (const preset of fallbackModels) {
    let resolved: { backend: string; provider: DecisionProvider | undefined };
    try {
      resolved = resolveProvider(preset, deps.modelCatalog, catalog, nonPoolClaudePresets);
    } catch (error) {
      if (!(error instanceof UnknownModelPresetError)) throw error;
      deps.logger.warn(
        { sessionId: task.agentSessionId, preset, backend: "unknown" },
        "persistent decision skipped unsupported fallback preset",
      );
      continue;
    }
    if (resolved.provider === undefined) {
      deps.logger.warn(
        { sessionId: task.agentSessionId, preset, backend: resolved.backend },
        "persistent decision skipped unsupported fallback preset",
      );
      continue;
    }
    presetProviders[preset] = resolved.provider;
    supportedFallbackModels.push(preset);
  }
  const checkpointTokens = collectCheckpointTokensByPreset(
    task,
    [...generationMetadataEvents].sort((left, right) => left.id - right.id),
  );
  const lastComplete = [...orderedEvents].reverse().find((event) => event.event_type === "complete");
  const lastCallEndedAt = options.lastCallEndedAt
    ?? lastComplete?.created_at.toISOString()
    ?? task.completedAt?.toISOString()
    ?? now.toISOString();
  const scoped = deps.lookup ? await scopedUsage(deps.lookup, task.agentSessionId, trigger,
    presetProviders, nonPoolClaudePresets, now) : undefined;
  const accounts = scoped?.accounts ?? await collectAccounts(
    task.agentSessionId,
    now,
    trigger === "limit_hit",
    [...new Set(Object.values(presetProviders))],
    deps.providerUsage,
    deps.logger,
  );
  const history = trigger === "turn_end" ? undefined : await previousAttempts(orderedEvents, task, deps);
  const triedPresets: string[] = [];
  const triedPresetResets: Record<string, string> = {};
  for (const preset of history?.tried ?? []) {
    const resetAt = history?.presetResets && Object.hasOwn(history.presetResets, preset)
      ? history.presetResets[preset] : undefined;
    if (typeof resetAt === "string" && Date.parse(resetAt) <= now.getTime()) continue;
    triedPresets.push(preset);
    const knownReset = resetAt ?? scoped?.resetsByPreset.get(preset);
    if (typeof knownReset === "string") triedPresetResets[preset] = knownReset;
  }
  if (trigger === "limit_hit") {
    const ownReset = options.limitResetAt ?? scoped?.resetsByPreset.get(currentPreset);
    if (ownReset && Number.isFinite(Date.parse(ownReset))) {
      triedPresetResets[currentPreset] = ownReset;
    } else {
      delete triedPresetResets[currentPreset];
    }
  }
  const reset = [
    options.limitResetAt, history?.reset, ...Object.values(triedPresetResets),
    ...(scoped?.resetsByPreset.values() ?? []),
  ]
    .filter((value): value is string => !!value && Date.parse(value) > now.getTime())
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? options.limitResetAt;
  const generationCosts: Record<string, GenerationCostProfile | undefined> = {};
  const cacheFractions: Record<string, number | null> = {};
  const cacheBins: Record<string, FirstCallCacheBin[] | undefined> = {};
  const idle = (now.getTime() - Date.parse(lastCallEndedAt)) / 1000;
  for (const [preset, provider] of Object.entries(presetProviders)) {
    if (provider !== "antigravity") continue;
    const decision = catalog.presets.find((entry) => entry.id === preset)?.persistent_decision;
    cacheBins[preset] = decision?.first_call_cache_bins;
    const model = deps.modelCatalog.resolve(preset).model;
    const row = findModelRow(catalog, model);
    const rates = row?.rates;
    if (!rates?.input || rates.cache_read === null || rates.output === null) continue;
    const read = rates.cache_read / rates.input;
    const out = rates.output / rates.input;
    const seed = decision?.generation_cost_seed;
    const states = [...generationMetadataEvents].sort((a, b) => b.id - a.id)
      .map(event => extractPersistentGeneration([{ type: "persistent_generation", value: event.payload.value }]));
    if (task.persistentGeneration) states.unshift(task.persistentGeneration);
    const measured = states.map(state => state?.bootstrap).find(b =>
      b?.status === "complete" && !b.contextReset && b.modelPreset === preset && b.model === model
      && b.firstTurnContextTokens !== null && b.firstTurnContextTokens > 0 && b.initInputTokens !== null && b.initInputTokens > 0
      && b.initCachedTokens !== null && b.initCachedTokens <= b.initInputTokens
      && b.initOutputTokens !== null && b.initReasoningTokens !== null);
    const growthEntry = task.metadata?.find(entry => entry.type === "persistent_generation_growth");
    const growthValue = asRecord(growthEntry?.value);
    const growthPreset = asRecord(asRecord(growthValue?.presets)?.[preset]);
    const growthTokens = growthPreset?.tokens;
    const growthSamples = growthPreset?.samples;
    const bootstraps = new Map<number, NonNullable<NonNullable<typeof states[number]>["bootstrap"]>>();
    for (const state of states) {
      const b = state?.bootstrap;
      if (b?.status === "complete" && !b.contextReset && b.modelPreset === preset && b.model === model
        && b.growthTokens !== null && b.growthSamples !== null && b.growthSamples > 0
        && !bootstraps.has(b.generation)) bootstraps.set(b.generation, b);
    }
    const bootstrapTotals = [...bootstraps.values()].reduce(
      (sum, b) => ({ tokens: sum.tokens + b.growthTokens!, samples: sum.samples + b.growthSamples! }),
      { tokens: 0, samples: 0 },
    );
    const growth = growthPreset?.model === model && typeof growthTokens === "number" && Number.isFinite(growthTokens)
      && growthTokens >= 0 && typeof growthSamples === "number" && Number.isFinite(growthSamples) && growthSamples > 0
      ? growthTokens / growthSamples
      : bootstrapTotals.samples > 0 ? bootstrapTotals.tokens / bootstrapTotals.samples
      : seed?.growthTokensPerCall;
    if (measured) {
      if (growth !== undefined) generationCosts[preset] = {
        baselineTokens: measured.firstTurnContextTokens!,
        initEquivalentInputTokens: measured.initInputTokens! - (1 - read) * measured.initCachedTokens!
          + out * (measured.initOutputTokens! + measured.initReasoningTokens!),
        growthTokensPerCall: growth, readMultiplier: read,
        source: "session-bootstrap", sampleCount: typeof growthSamples === "number" ? growthSamples : 0,
        priceVersion: catalog.price_snapshot.price_version,
      };
    } else if (seed) {
      generationCosts[preset] = {
        baselineTokens: seed.baselineTokens,
        initEquivalentInputTokens: seed.input - (1 - read) * seed.cached + out * (seed.output + seed.reasoning),
        growthTokensPerCall: growth ?? seed.growthTokensPerCall, readMultiplier: read,
        source: seed.source, sampleCount: seed.sampleCount, priceVersion: catalog.price_snapshot.price_version,
      };
    }
    cacheFractions[preset] = firstCallCacheEstimate(decision?.first_call_cache_bins, idle).fraction;
  }

  return {
    trigger,
    now: now.toISOString(),
    context_tokens: task.claudeContextUsage?.usedTokens ?? contextUsage?.usedTokens ?? 0,
    context_estimated: contextUsage?.estimated ?? false,
    last_call_ended_at: lastCallEndedAt,
    keepalive_count: countKeepalivesSinceHumanInput(orderedEvents),
    current_preset: currentPreset,
    default_model: defaultModel,
    fallback_models: supportedFallbackModels,
    preset_providers: presetProviders,
    checkpoint_tokens_by_preset: checkpointTokens,
    generation_cost_by_preset: generationCosts,
    first_call_cache_fraction_by_preset: cacheFractions,
    first_call_cache_bins_by_preset: cacheBins,
    context_max_tokens: task.claudeContextUsage?.maxTokens ?? contextUsage?.maxTokens ?? 1_000_000,
    accounts,
    ...(scoped ? {
      available_presets: scoped.available,
      unavailable_non_limit_presets: scoped.unavailableNonLimit,
      preset_accounts: scoped.byPreset,
    } : {}),
    tried_presets: triedPresets,
    ...(Object.keys(triedPresetResets).length ? { tried_preset_resets: triedPresetResets } : {}),
    ...(nonPoolClaudePresets.size > 0 && (scoped || readProviderUsageObservation("claude")?.result.mode === "pool")
      ? { non_pool_claude_presets: [...nonPoolClaudePresets] }
      : {}),
    ...(reset && (trigger === "limit_hit" || history?.reset) ? { limit_reset_at: reset } : {}),
  };
}

/**
 * 최신 순 50건 세대 기록을 돌려준다. 직전 판정에서 합친 지점(cached.upToEventId) 이후만 읽고,
 * 최근 창 읽기가 그 구간을 이미 덮으면 원격 읽기를 아예 하지 않는다.
 */
async function readGenerationMetadataEvents(
  task: Task,
  orderedEvents: readonly SessionEventRow[],
  deps: PersistentDecisionInputDependencies,
): Promise<SessionEventRow[]> {
  if (task.lastEventId <= 0) return [];
  const cached = generationMetadataCache.get(task);
  if (cached === undefined || cached.upToEventId > task.lastEventId) {
    const rows = await readGenerationMetadataPage(task, 0, deps);
    const merged = mergeGenerationMetadata(rows, orderedEvents);
    generationMetadataCache.set(task, { upToEventId: task.lastEventId, events: merged });
    return merged;
  }
  const windowAfterId = Math.max(0, task.lastEventId - DECISION_EVENT_WINDOW);
  if (cached.upToEventId >= windowAfterId) {
    // 최근 창 읽기가 캐시 지점 이후를 모두 덮는다.
    const merged = mergeGenerationMetadata(cached.events, orderedEvents);
    generationMetadataCache.set(task, { upToEventId: task.lastEventId, events: merged });
    return merged;
  }
  const delta = await readGenerationMetadataPage(task, cached.upToEventId, deps);
  const merged = mergeGenerationMetadata(cached.events, delta, orderedEvents);
  generationMetadataCache.set(task, { upToEventId: task.lastEventId, events: merged });
  return merged;
}

function readGenerationMetadataPage(
  task: Task,
  afterId: number,
  deps: PersistentDecisionInputDependencies,
): Promise<SessionEventRow[]> {
  return deps.db.readEvents(
    task.agentSessionId,
    afterId,
    GENERATION_METADATA_READ_LIMIT,
    ["metadata"],
    undefined,
    ["persistent_generation"],
    "desc",
  );
}

function mergeGenerationMetadata(
  ...groups: ReadonlyArray<readonly SessionEventRow[]>
): SessionEventRow[] {
  const byId = new Map<number, SessionEventRow>();
  for (const group of groups) {
    for (const event of group) {
      if (event.event_type !== "metadata") continue;
      if (event.payload.metadata_type !== "persistent_generation") continue;
      byId.set(event.id, event);
    }
  }
  return [...byId.values()]
    .sort((left, right) => right.id - left.id)
    .slice(0, GENERATION_METADATA_READ_LIMIT);
}

export function countKeepalivesSinceHumanInput(
  events: readonly { event_type: string; payload: Record<string, unknown> }[],
): number {
  let count = 0;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (!INPUT_EVENT_TYPES.has(event.event_type)) continue;
    const callerInfo = asRecord(event.payload.caller_info);
    if (typeof callerInfo?.source === "string" && HUMAN_SOURCES.has(callerInfo.source)) break;
    if (isCacheKeepaliveInput(event.payload)) count += 1;
  }
  return count;
}

function latestContextUsage(
  events: readonly { event_type: string; payload: Record<string, unknown> }[],
): { usedTokens: number; maxTokens?: number; estimated: boolean } | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.event_type !== "context_usage") continue;
    const usedTokens = event.payload.used_tokens;
    if (typeof usedTokens !== "number") continue;
    return {
      usedTokens,
      ...(typeof event.payload.max_tokens === "number" ? { maxTokens: event.payload.max_tokens } : {}),
      estimated: event.payload.estimated === true,
    };
  }
  return undefined;
}

function collectCheckpointTokensByPreset(
  task: Task,
  events: readonly { id: number; event_type: string; payload: Record<string, unknown> }[],
): Record<string, number | undefined> {
  const checkpoints: Record<string, number | undefined> = {};
  const measuredGenerations = new Set<number>();
  for (const event of events) {
    if (event.event_type !== "metadata" || event.payload.metadata_type !== "persistent_generation") {
      continue;
    }
    const value = asRecord(event.payload.value);
    const firstCall = asRecord(value?.first_call);
    const preset = firstCall?.model_preset;
    const inputTokens = firstCall?.input_tokens;
    if (
      firstCall?.context_reset !== true
      && typeof preset === "string"
      && typeof inputTokens === "number"
    ) {
      checkpoints[preset] = inputTokens;
      if (typeof firstCall?.generation === "number") {
        measuredGenerations.add(firstCall.generation);
      }
    }
  }
  const currentFirstCall = task.persistentGeneration?.firstCall;
  if (
    currentFirstCall
    && currentFirstCall.contextReset !== true
    && !measuredGenerations.has(currentFirstCall.generation)
  ) {
    checkpoints[currentFirstCall.modelPreset] = currentFirstCall.inputTokens;
  }
  return checkpoints;
}

// Each decision carries the preceding attempts, including across generation boundaries.
async function previousAttempts(events: SessionEventRow[], task: Task, deps: PersistentDecisionInputDependencies) {
  const latest = (rows: SessionEventRow[]) => [...rows].reverse().find(row => row.payload.kind === "persistent_decision");
  let previous = latest(events);
  if (deps.lookup && !previous && task.lastEventId > DECISION_EVENT_WINDOW) {
    const debug = await deps.db.readEvents(task.agentSessionId, 0, DECISION_EVENT_WINDOW, ["debug"], undefined, undefined, "desc");
    previous = debug.find(row => row.payload.kind === "persistent_decision");
  }
  if (!previous || previous.payload.trigger === "turn_end") return undefined;
  const snapshot = asRecord(previous.payload.inputs_snapshot);
  const tried = new Set<string>(Array.isArray(snapshot?.tried_presets)
    ? snapshot.tried_presets.filter((id): id is string => typeof id === "string") : []);
  if (previous.payload.trigger === "limit_hit" && typeof snapshot?.current_preset === "string") {
    tried.add(snapshot.current_preset);
  }
  return {
    tried: [...tried],
    // The session wake time may belong to another preset. Only use per-preset resets for expiry.
    presetResets: asRecord(snapshot?.tried_preset_resets),
    reset: typeof snapshot?.limit_reset_at === "string" ? snapshot.limit_reset_at : undefined,
  };
}

async function scopedUsage(lookup: ModelPresetLookup, sessionId: string, trigger: DecisionTrigger,
  providers: Record<string, DecisionProvider>, custom: Set<string>, now: Date) {
  const rows = await loadAdvertisedPresets({ ...lookup, sessionId, refresh: trigger === "limit_hit" });
  const available: string[] = [];
  const unavailableNonLimit: string[] = [];
  const resetsByPreset = new Map<string, string>();
  const byPreset: Record<string, AccountObservation> = {};
  const accounts: DecisionInput["accounts"] = {};
  for (const raw of rows ?? []) {
    const row = asRecord(raw);
    if (!row || typeof row.id !== "string" || !Object.hasOwn(providers, row.id)) continue;
    const provider = providers[row.id]!;
    const limited = row.reason === "quota_exhausted" || row.reason === "limit_rejected";
    if (!limited && row.available !== true) {
      unavailableNonLimit.push(row.id);
      continue;
    }
    if (!limited) available.push(row.id);
    if (limited && typeof row.resets_at === "string") {
      resetsByPreset.set(row.id, row.resets_at);
    }
    if (custom.has(row.id)) continue;
    const weekly = asRecord(row.weekly_headroom);
    const observation = {
      weekly_headroom: typeof weekly?.headroom === "number" ? weekly.headroom : null,
      weekly_remaining_percent: limited ? 0 : typeof weekly?.remaining_percent === "number" ? weekly.remaining_percent : null,
      short_remaining_percent: limited ? 0 : typeof row.short_remaining_percent === "number" ? row.short_remaining_percent : null,
      short_reset_at: typeof row.resets_at === "string" ? row.resets_at
        : typeof row.short_reset_at === "string" ? row.short_reset_at : null,
      observed_at: limited ? now.toISOString() : typeof weekly?.observed_at === "string" ? weekly.observed_at : null,
    };
    byPreset[row.id] = observation;
    accounts[provider] ??= observation;
  }
  return { available, unavailableNonLimit, accounts, byPreset, resetsByPreset };
}

async function collectAccounts(
  sessionId: string,
  now: Date,
  forceRefresh: boolean,
  providers: DecisionProvider[],
  providerUsage: ProviderUsageCommandHandler,
  logger: Pick<Logger, "warn">,
): Promise<DecisionInput["accounts"]> {
  const stale = providers.some((provider) => {
    const observation = readProviderUsageObservation(provider);
    return !isFreshObservation(observation?.observed_at ?? null, now)
      || (observation !== undefined && isExpiredPoolBlockObservation(observation.result, now));
  });
  if (forceRefresh || stale) {
    await Promise.all(providers.map(async (provider) => {
      try {
        const response = await providerUsage.fetchUsage(
          `persistent-decision:${sessionId}`,
          "provider_usage_get",
          provider,
        );
        if (!response.success) {
          logger.warn(
            { sessionId, failureKind: "provider_usage_refresh" },
            "persistent decision using the last provider usage observation",
          );
        }
      } catch {
        logger.warn(
          { sessionId, failureKind: "provider_usage_refresh" },
          "persistent decision using the last provider usage observation",
        );
      }
    }));
  }
  return Object.fromEntries(providers.flatMap((provider) => {
    const observation = readProviderUsageObservation(provider);
    return observation
      ? [[provider, toAccountObservation(observation.result, observation.result.observedAt ?? null, now)]]
      : [];
  }));
}

function isFreshObservation(observedAt: string | null, now: Date): boolean {
  return observedAt !== null
    && (now.getTime() - Date.parse(observedAt)) / 1_000 < DEFAULT_CONFIG.usage_refresh_seconds;
}

function toAccountObservation(
  result: Pick<ProviderLimits,
    | "weeklyUsedPercent"
    | "weeklyResetAt"
    | "shortUsedPercent"
    | "shortResetAt"
    | "mode"
    | "pool"
    | "unavailable"
  >,
  observedAt: string | null,
  now: Date,
): AccountObservation {
  if (result.unavailable || isExhaustedClaudePool(result, now)) {
    return {
      weekly_headroom: -100,
      weekly_remaining_percent: 0,
      short_remaining_percent: 0,
      short_reset_at: result.pool?.earliest_available_at ?? null,
      observed_at: observedAt ?? now.toISOString(),
    };
  }
  const weeklyHeadroom = result.weeklyUsedPercent === null || result.weeklyResetAt === null
    ? null
    : 100 - result.weeklyUsedPercent
      - ((result.weeklyResetAt - now.getTime() / 1_000) / (7 * 24 * 60 * 60)) * 100;
  return {
    weekly_headroom: weeklyHeadroom,
    weekly_remaining_percent: result.weeklyUsedPercent === null
      ? null
      : 100 - result.weeklyUsedPercent,
    short_remaining_percent: result.shortUsedPercent === null
      ? null
      : 100 - result.shortUsedPercent,
    short_reset_at: result.shortResetAt === null
      ? null
      : new Date(result.shortResetAt * 1_000).toISOString(),
    observed_at: observedAt,
  };
}

function isExhaustedClaudePool(
  result: Pick<ProviderLimits, "mode" | "pool">,
  now: Date,
): boolean {
  return result.mode === "pool"
    && result.pool !== undefined
    && result.pool.available_count === 0
    && (result.pool.earliest_available_at === null
      || Date.parse(result.pool.earliest_available_at) > now.getTime());
}

function isExpiredPoolBlockObservation(
  result: Pick<ProviderLimits, "mode" | "pool">,
  now: Date,
): boolean {
  return result.mode === "pool"
    && result.pool !== undefined
    && result.pool.available_count === 0
    && result.pool.earliest_available_at !== null
    && Date.parse(result.pool.earliest_available_at) <= now.getTime();
}

function providerForPreset(
  preset: string,
  modelCatalog: Pick<ModelCatalog, "resolve">,
  catalog: ReturnType<ModelCatalog["snapshot"]>,
  nonPoolClaudePresets: Set<string>,
): DecisionProvider {
  const { backend, provider } = resolveProvider(preset, modelCatalog, catalog, nonPoolClaudePresets);
  if (provider === undefined) {
    throw new Error(`Persistent decision does not support preset backend: ${backend}`);
  }
  return provider;
}

function resolveProvider(
  preset: string,
  modelCatalog: Pick<ModelCatalog, "resolve">,
  catalog: ReturnType<ModelCatalog["snapshot"]>,
  nonPoolClaudePresets: Set<string>,
): { backend: string; provider: DecisionProvider | undefined } {
  const resolved = modelCatalog.resolve(preset);
  const { backend } = resolved;
  if (backend === "claude") {
    const provider = resolvePresetProvider(resolved, catalog);
    if (!isClaudeAccountPoolTarget(backend, provider, resolved.env)) nonPoolClaudePresets.add(preset);
    return { backend, provider: "claude" };
  }
  return { backend, provider: backend === "codex" || backend === "antigravity" ? backend : undefined };
}

export function completeEventEndedAt(event: SSEEventPayload): string | undefined {
  const timestamp = (event as { timestamp?: unknown }).timestamp;
  return typeof timestamp === "number" && Number.isFinite(timestamp)
    ? new Date(timestamp * 1_000).toISOString()
    : undefined;
}
