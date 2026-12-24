import { DEFAULT_CONFIG, firstCallCacheEstimate, type FirstCallCacheBin } from "./persistent_decision_config.js";
import { generationCostThresholds, type GenerationCostProfile } from "./persistent_generation_cost.js";

export const MIN_CONVERSATION_HEADROOM_TOKENS = 80_000;

export type DecisionTrigger = "arrival" | "turn_end" | "limit_hit";
export type Provider = "claude" | "codex" | "antigravity";
export type DecisionAction =
  | "continue"
  | "new_generation"
  | "schedule_keepalive"
  | "let_cool"
  | "wait_until";

export interface AccountObservation {
  weekly_headroom: number | null;
  weekly_remaining_percent: number | null;
  short_remaining_percent: number | null;
  short_reset_at: string | null;
  observed_at: string | null;
}

export interface DecisionInput {
  tried_presets?: string[];
  tried_preset_resets?: Record<string, string>;
  available_presets?: string[];
  unavailable_non_limit_presets?: string[];
  preset_accounts?: Record<string, AccountObservation>;
  trigger: DecisionTrigger;
  now: string;
  context_tokens: number;
  context_estimated: boolean;
  last_call_ended_at: string;
  keepalive_count: number;
  current_preset: string;
  default_model: string;
  fallback_models: string[];
  preset_providers: Record<string, Provider>;
  checkpoint_tokens_by_preset: Record<string, number | undefined>;
  generation_cost_by_preset?: Record<string, GenerationCostProfile | undefined>;
  first_call_cache_fraction_by_preset?: Record<string, number | null>;
  first_call_cache_bins_by_preset?: Record<string, FirstCallCacheBin[] | undefined>;
  context_max_tokens?: number;
  accounts: Partial<Record<Provider, AccountObservation>>;
  non_pool_claude_presets?: string[];
  limit_reset_at?: string;
}

export interface PresetDecisionConfig {
  read_mult: number;
  write_mult: number;
  cache_policy: { kind: "fixed_ttl"; ttl_seconds: number } | { kind: "implicit"; profile_version: string };
  checkpoint_default_tokens: number;
}

export interface PersistentDecisionConfig {
  provider_defaults: Record<Provider, PresetDecisionConfig>;
  budget_tokens: number;
  cold_ratio: number;
  keepalive_margin_seconds: number;
  keepalive_short_floor: number;
  keepalive_weekly_floor: number;
  generation_short_floor: number;
  generation_weekly_floor: number;
  default_weekly_reserve: number;
  usage_stale_seconds: number;
  usage_refresh_seconds: number;
}

export interface DecisionResult {
  action: DecisionAction;
  target_preset?: string;
  wake_at?: string;
  rule: string;
  reason: string;
  inputs_snapshot: Record<string, unknown>;
}

type CheckpointSource = "measured" | "default";

interface DecisionContext {
  input: DecisionInput;
  config: PersistentDecisionConfig;
  presetConfig: PresetDecisionConfig;
  idleSeconds: number;
  checkpointTokens: number;
  effectiveBudgetTokens: number;
  checkpointSource: CheckpointSource;
}

interface PresetSelection {
  targetPreset: string;
  rule: string;
}

export function decidePersistentGeneration(
  input: DecisionInput,
  config: PersistentDecisionConfig = DEFAULT_CONFIG,
): DecisionResult {
  const context = createDecisionContext(input, config);

  if (input.trigger === "arrival") {
    const currentAccount = accountForPreset(input, input.current_preset);
    const currentShortExhausted = !isStaleForValue(
      input,
      currentAccount,
      currentAccount?.short_remaining_percent,
      config,
    ) && currentAccount!.short_remaining_percent! < config.generation_short_floor;
    const currentWeeklyExhausted = !isStaleForValue(
      input,
      currentAccount,
      currentAccount?.weekly_remaining_percent,
      config,
    ) && isWeeklyExhausted(currentAccount!.weekly_remaining_percent!, config);
    if (currentShortExhausted || currentWeeklyExhausted) {
      const eligibleCandidates = eligibleOtherProviderCandidates(input, config);
      if (eligibleCandidates.length > 0) {
        const selection = selectPreset(input, config, eligibleCandidates, 0);
        return createResult(
          context,
          "new_generation",
          "arrival.current_exhausted",
          "현재 모델의 계정 여유가 바닥나 순위상 다음으로 쓸 수 있는 모델로 새 세대를 엽니다.",
          { preset_rule: selection.rule },
          selection.targetPreset,
        );
      }
    }

    if (context.presetConfig.cache_policy.kind === "implicit") {
      const cache = firstCallCacheEstimate(input.first_call_cache_bins_by_preset?.[input.current_preset], context.idleSeconds);
      const fractions = input.first_call_cache_fraction_by_preset;
      const fraction = fractions && input.current_preset in fractions
        ? fractions[input.current_preset]! : cache.fraction;
      const profile = input.generation_cost_by_preset?.[input.current_preset];
      const max = input.context_max_tokens ?? 1_000_000;
      const thresholds = profile
        ? generationCostThresholds(profile, fraction, max, MIN_CONVERSATION_HEADROOM_TOKENS)
        : undefined;
      const threshold = thresholds?.arrivalTokens ?? max - MIN_CONVERSATION_HEADROOM_TOKENS;
      const snapshot = {
        generation_cost: profile ?? "unavailable",
        cache_policy: context.presetConfig.cache_policy,
        cache_sample: cache,
        cache_fraction: fraction,
        warm_threshold_tokens: thresholds?.warmTokens ?? threshold,
        arrival_threshold_tokens: threshold,
        cache_estimate: thresholds?.cacheEstimate ?? "unknown",
      };
      return input.context_tokens >= threshold
        ? newGenerationResult(context, "arrival.cost.over_threshold",
          "문맥이 추정 비용 기준을 넘어 새 세대를 엽니다.", config, snapshot)
        : createResult(context, "continue", "arrival.cost.within_threshold",
          "문맥이 추정 비용 기준 안에 있어 현재 세대를 이어갑니다.", snapshot);
    }

    if (context.idleSeconds > context.presetConfig.cache_policy.ttl_seconds) {
      const coldThreshold = config.cold_ratio * context.checkpointTokens;
      if (input.context_tokens > coldThreshold) {
        return newGenerationResult(
          context,
          "arrival.cold.over_ratio",
          "유휴 시간이 캐시 수명을 넘고 문맥이 체크포인트 비용 기준을 넘어 새 세대를 엽니다.",
          config,
          { cold_threshold_tokens: coldThreshold },
        );
      }
      return createResult(
        context,
        "continue",
        "arrival.cold.within_ratio",
        "캐시가 식었지만 문맥이 체크포인트 기준 안에 있어 현재 세대를 이어갑니다.",
      );
    }

    if (input.context_tokens > context.effectiveBudgetTokens) {
      return newGenerationResult(
        context,
        "arrival.warm.over_budget",
        `문맥이 예산 ${context.effectiveBudgetTokens} 토큰을 넘어 새 세대를 엽니다.`,
        config,
      );
    }
    return createResult(
      context,
      "continue",
      "arrival.warm.within_budget",
      `캐시가 따뜻하고 문맥이 예산 ${context.effectiveBudgetTokens} 토큰 안에 있어 현재 세대를 이어갑니다.`,
    );
  }

  if (input.trigger === "turn_end") {
    const profile = input.generation_cost_by_preset?.[input.current_preset];
    const implicit = context.presetConfig.cache_policy.kind === "implicit";
    const warm = implicit
      ? profile
        ? generationCostThresholds(profile, null, input.context_max_tokens ?? 1_000_000, MIN_CONVERSATION_HEADROOM_TOKENS).warmTokens
        : (input.context_max_tokens ?? 1_000_000) - MIN_CONVERSATION_HEADROOM_TOKENS
      : context.effectiveBudgetTokens;
    if (implicit ? input.context_tokens >= warm : input.context_tokens > warm) {
      return createResult(
        context,
        "let_cool",
        "turn_end.over_budget",
        `문맥이 예산 ${warm} 토큰을 넘었으므로 세대를 식히고 다음 입력에서 다시 판단합니다.`,
        implicit ? { warm_threshold_tokens: warm, generation_cost: profile ?? "unavailable" } : {},
      );
    }

    if (implicit) {
      return createResult(
        context,
        "let_cool",
        "turn_end.no_keepalive_provider",
        "이 계정은 캐시 유지 호출을 하지 않습니다.",
        { warm_threshold_tokens: warm, generation_cost: profile ?? "unavailable" },
      );
    }

    const currentAccount = accountForPreset(input, input.current_preset);
    if (!meetsShortFloorOrHasNoShortWindow(
      input,
      currentAccount,
      config.keepalive_short_floor,
      config,
    )) {
      return createResult(
        context,
        "let_cool",
        "turn_end.short_floor",
        "5시간 사용 여유가 낮거나 관측이 오래되어 캐시 유지 호출을 멈춥니다.",
      );
    }

    if (
      isStaleForValue(input, currentAccount, currentAccount?.weekly_headroom, config)
      || currentAccount!.weekly_headroom! < config.keepalive_weekly_floor
    ) {
      return createResult(
        context,
        "let_cool",
        "turn_end.weekly_floor",
        "7일 여유가 낮거나 유효한 관측값이 없어 캐시 유지 호출을 멈춥니다.",
      );
    }

    if (input.context_tokens <= 0) {
      return createResult(
        context,
        "let_cool",
        "turn_end.no_context",
        "문맥 토큰이 0 이하이므로 유지 호출 상한을 계산하지 않고 멈춥니다.",
      );
    }

    const cap = Math.floor(
      (context.presetConfig.write_mult * context.checkpointTokens)
      / (context.presetConfig.read_mult * input.context_tokens),
    ) - 1;
    if (input.keepalive_count >= cap) {
      return createResult(
        context,
        "let_cool",
        "turn_end.cap_reached",
        "캐시 유지 호출 상한에 도달해 더 이상 예약하지 않습니다.",
        { cap },
      );
    }

    const wakeAt = new Date(
      Date.parse(input.last_call_ended_at)
        + ((context.presetConfig.cache_policy as { kind: "fixed_ttl"; ttl_seconds: number }).ttl_seconds - config.keepalive_margin_seconds) * 1_000,
    ).toISOString();
    return createResult(
      context,
      "schedule_keepalive",
      "turn_end.keepalive",
      "계정 여유와 유지 횟수 상한 안에 있어 캐시 유지 호출을 예약합니다.",
      { cap },
      undefined,
      wakeAt,
    );
  }

  const eligibleCandidates = eligibleOtherProviderCandidates(input, config);

  if (eligibleCandidates.length > 0) {
    // Forced switching does not reserve the default model's weekly quota.
    const selection = selectPreset(input, config, eligibleCandidates, 0);
    return createResult(
      context,
      "new_generation",
      "limit_hit.switch",
      "현재 계정 한도에 도달해 여유가 있는 다른 계정으로 새 세대를 엽니다.",
      { preset_rule: selection.rule },
      selection.targetPreset,
    );
  }

  return createResult(
    context,
    "wait_until",
    "limit_hit.wait",
    "사용 가능한 대체 계정이 없어 기존 한도 대기 경로를 따릅니다.",
    {},
    undefined,
    input.limit_reset_at,
  );
}

function createDecisionContext(
  input: DecisionInput,
  config: PersistentDecisionConfig,
): DecisionContext {
  const presetConfig = presetConfigFor(input, config, input.current_preset);
  const measuredCheckpoint = input.checkpoint_tokens_by_preset[input.current_preset];
  const checkpointTokens = measuredCheckpoint ?? presetConfig.checkpoint_default_tokens;
  const effectiveBudgetTokens = Math.max(config.budget_tokens, checkpointTokens + MIN_CONVERSATION_HEADROOM_TOKENS);
  return {
    input,
    config,
    presetConfig,
    idleSeconds:
      (Date.parse(input.now) - Date.parse(input.last_call_ended_at)) / 1_000,
    checkpointTokens,
    effectiveBudgetTokens,
    checkpointSource: measuredCheckpoint === undefined ? "default" : "measured",
  };
}

function createResult(
  context: DecisionContext,
  action: DecisionAction,
  rule: string,
  reason: string,
  snapshotExtras: Record<string, unknown> = {},
  targetPreset?: string,
  wakeAt?: string,
): DecisionResult {
  return {
    action,
    ...(targetPreset !== undefined ? { target_preset: targetPreset } : {}),
    ...(wakeAt !== undefined ? { wake_at: wakeAt } : {}),
    rule,
    reason,
    inputs_snapshot: {
      ...copyInput(context.input),
      idle_seconds: context.idleSeconds,
      checkpoint_tokens: context.checkpointTokens,
      checkpoint_source: context.checkpointSource,
      cache_ttl_seconds: context.presetConfig.cache_policy.kind === "fixed_ttl" ? context.presetConfig.cache_policy.ttl_seconds : null,
      budget_tokens: context.effectiveBudgetTokens,
      ...snapshotExtras,
    },
  };
}

function newGenerationResult(
  context: DecisionContext,
  rule: string,
  reason: string,
  config: PersistentDecisionConfig,
  snapshotExtras: Record<string, unknown> = {},
): DecisionResult {
  const { input } = context;
  const selection = input.unavailable_non_limit_presets?.includes(input.current_preset)
    ? { targetPreset: input.current_preset, rule: "preset.keep_current" }
    : selectPreset(input, config);
  return createResult(
    context,
    "new_generation",
    rule,
    reason,
    { ...snapshotExtras, preset_rule: selection.rule },
    selection.targetPreset,
  );
}

function selectPreset(
  input: DecisionInput,
  config: PersistentDecisionConfig,
  candidatePresets: string[] = rankedCandidates(input),
  defaultWeeklyReserve: number = config.default_weekly_reserve,
): PresetSelection {
  const afterShortFloor = candidatePresets.filter((preset) => {
    const account = accountForPreset(input, preset);
    return isStaleForValue(input, account, account?.short_remaining_percent, config)
      || meetsShortFloorOrHasNoShortWindow(
        input,
        account,
        config.generation_short_floor,
        config,
      );
  });

  if (afterShortFloor.length === 0) {
    return { targetPreset: input.current_preset, rule: "preset.short_floor_all" };
  }

  if (
    afterShortFloor.length >= 2
    && afterShortFloor.some((preset) => {
      if (input.non_pool_claude_presets?.includes(preset)) return false;
      const account = accountForPreset(input, preset);
      return (
        !hasFreshObservationWithoutShortWindow(input, account, config)
        && isStaleForValue(input, account, account?.short_remaining_percent, config)
      )
        || isStaleForValue(input, account, account?.weekly_headroom, config);
    })
  ) {
    return { targetPreset: input.current_preset, rule: "preset.stale_keep_current" };
  }

  const afterWeeklyFloor = afterShortFloor.filter((preset) => {
    const account = accountForPreset(input, preset);
    if (isStaleForValue(input, account, account?.weekly_remaining_percent, config)) return true;
    const remaining = account!.weekly_remaining_percent!;
    return !isWeeklyExhausted(remaining, config)
      && (preset !== input.default_model || remaining >= defaultWeeklyReserve);
  });

  if (afterWeeklyFloor.length === 0) {
    return { targetPreset: input.current_preset, rule: "preset.weekly_floor_all" };
  }

  if (afterWeeklyFloor.length === 1) {
    return { targetPreset: afterWeeklyFloor[0]!, rule: "preset.single" };
  }

  const targetPreset = afterWeeklyFloor[0]!;
  return {
    targetPreset,
    rule: targetPreset === input.default_model ? "preset.default" : "preset.rank",
  };
}

function eligibleOtherProviderCandidates(
  input: DecisionInput,
  config: PersistentDecisionConfig,
): string[] {
  const currentProvider = input.preset_providers[input.current_preset];
  const candidates = rankedCandidates(input).filter((preset) => preset !== input.current_preset);
  const observed = candidates
    .filter((preset) =>
      input.preset_providers[preset] !== currentProvider,
    )
    .filter((preset) => {
      const account = accountForPreset(input, preset);
      return meetsShortFloorOrHasNoShortWindow(
        input,
        account,
        config.generation_short_floor,
        config,
      )
        && !isStaleForValue(input, account, account?.weekly_remaining_percent, config)
        && !isWeeklyExhausted(account!.weekly_remaining_percent!, config);
    });
  if (observed.length > 0) return observed;
  // The pool gives no availability information about custom Claude endpoints.
  return candidates.filter((preset) => input.non_pool_claude_presets?.includes(preset)).slice(0, 1);
}

function isWeeklyExhausted(remainingPercent: number, config: PersistentDecisionConfig): boolean {
  return remainingPercent < config.generation_weekly_floor;
}

function isStaleForValue(
  input: DecisionInput,
  account: AccountObservation | undefined,
  value: number | null | undefined,
  config: PersistentDecisionConfig,
): boolean {
  return account === undefined
    || account.observed_at === null
    || (Date.parse(input.now) - Date.parse(account.observed_at)) / 1_000
      > config.usage_stale_seconds
    || value === null
    || value === undefined;
}

function meetsShortFloorOrHasNoShortWindow(
  input: DecisionInput,
  account: AccountObservation | undefined,
  floor: number,
  config: PersistentDecisionConfig,
): boolean {
  return hasFreshObservationWithoutShortWindow(input, account, config)
    || (
      !isStaleForValue(input, account, account?.short_remaining_percent, config)
      && account!.short_remaining_percent! >= floor
    );
}

function hasFreshObservationWithoutShortWindow(
  input: DecisionInput,
  account: AccountObservation | undefined,
  config: PersistentDecisionConfig,
): boolean {
  return account?.short_remaining_percent === null
    && !isStaleForValue(input, account, 0, config);
}

function presetConfigFor(
  input: DecisionInput,
  config: PersistentDecisionConfig,
  preset: string,
): PresetDecisionConfig {
  return config.provider_defaults[input.preset_providers[preset]!];
}

function accountForPreset(
  input: DecisionInput,
  preset: string,
): AccountObservation | undefined {
  if (input.non_pool_claude_presets?.includes(preset)) return undefined;
  if (input.preset_accounts) return input.preset_accounts[preset];
  return input.accounts[input.preset_providers[preset]!];
}

function rankedCandidates(input: DecisionInput): string[] {
  return [...new Set([input.default_model, ...input.fallback_models])]
    .filter(id => !input.tried_presets?.includes(id) && (input.available_presets?.includes(id) ?? true));
}

function copyInput(input: DecisionInput): DecisionInput {
  return {
    ...input,
    preset_providers: { ...input.preset_providers },
    checkpoint_tokens_by_preset: { ...input.checkpoint_tokens_by_preset },
    accounts: Object.fromEntries(Object.entries(input.accounts).flatMap(([provider, account]) =>
      account ? [[provider, { ...account }]] : [],
    )) as DecisionInput["accounts"],
  };
}
