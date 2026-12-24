import { describe, expect, it } from "vitest";
import { sampleModelCatalog } from "../helpers/model_catalog.js";

import {
  decidePersistentGeneration,
  type DecisionInput,
  type DecisionResult,
} from "../../src/task/persistent_decision.js";

const NOW = "2026-10-06T12:00:00.000Z";

interface DecisionCase {
  name: string;
  input: Partial<DecisionInput>;
  expected: Partial<DecisionResult>;
  expectedSnapshot?: Record<string, unknown>;
}

function makeInput(overrides: Partial<DecisionInput> = {}): DecisionInput {
  const defaults: DecisionInput = {
    trigger: "arrival",
    now: NOW,
    context_tokens: 100_000,
    context_estimated: false,
    last_call_ended_at: "2026-10-06T11:30:00.000Z",
    keepalive_count: 0,
    current_preset: "claude-sigma",
    default_model: "claude-sigma",
    fallback_models: ["codex-6.1-quebec"],
    preset_providers: {
      "claude-sigma": "claude",
      "codex-6.1-quebec": "codex",
      "gemini-4-argon": "antigravity",
      "claude-tango": "claude",
    },
    checkpoint_tokens_by_preset: {},
    accounts: {
      claude: {
        weekly_headroom: 0,
        weekly_remaining_percent: 50,
        short_remaining_percent: 60,
        short_reset_at: "2026-10-06T13:00:00.000Z",
        observed_at: NOW,
      },
      codex: {
        weekly_headroom: 0,
        weekly_remaining_percent: 50,
        short_remaining_percent: 60,
        short_reset_at: "2026-10-06T13:00:00.000Z",
        observed_at: NOW,
      },
      antigravity: {
        weekly_headroom: 0,
        weekly_remaining_percent: 50,
        short_remaining_percent: 60,
        short_reset_at: "2026-10-06T13:00:00.000Z",
        observed_at: NOW,
      },
    },
  };
  return {
    ...defaults,
    ...overrides,
    preset_providers: {
      ...defaults.preset_providers,
      ...overrides.preset_providers,
    },
    checkpoint_tokens_by_preset: {
      ...defaults.checkpoint_tokens_by_preset,
      ...overrides.checkpoint_tokens_by_preset,
    },
    accounts: {
      ...defaults.accounts,
      ...overrides.accounts,
    },
  };
}

const decisionCases: DecisionCase[] = [
  ...(["arrival", "turn_end"] as const).flatMap((trigger) => [
    {
      name: `${trigger} respects headroom above a large measured checkpoint`,
      input: { trigger, context_tokens: 180_000, checkpoint_tokens_by_preset: { "claude-sigma": 140_000 } },
      expected: trigger === "arrival"
        ? { action: "continue" as const, rule: "arrival.warm.within_budget" }
        : { action: "schedule_keepalive" as const, rule: "turn_end.keepalive" },
      expectedSnapshot: { budget_tokens: 220_000 },
    },
    {
      name: `${trigger} exceeds the effective budget`,
      input: { trigger, context_tokens: 220_001, checkpoint_tokens_by_preset: { "claude-sigma": 140_000 } },
      expected: trigger === "arrival"
        ? { action: "new_generation" as const, rule: "arrival.warm.over_budget" }
        : { action: "let_cool" as const, rule: "turn_end.over_budget" },
      expectedSnapshot: { budget_tokens: 220_000 },
    },
  ]),
  {
    name: "arrival.cold.over_ratio",
    input: {
      trigger: "arrival",
      context_tokens: 42_000,
      last_call_ended_at: "2026-10-06T10:59:59.000Z",
    },
    expected: {
      action: "new_generation",
      rule: "arrival.cold.over_ratio",
      target_preset: "claude-sigma",
    },
    expectedSnapshot: { preset_rule: "preset.default" },
  },
  {
    name: "arrival.cold.within_ratio",
    input: {
      trigger: "arrival",
      context_tokens: 41_250,
      last_call_ended_at: "2026-10-06T10:59:59.000Z",
    },
    expected: { action: "continue", rule: "arrival.cold.within_ratio" },
    expectedSnapshot: {
      idle_seconds: 3601,
      checkpoint_tokens: 33_000,
      checkpoint_source: "default",
    },
  },
  {
    name: "arrival.warm.over_budget",
    input: { trigger: "arrival", context_tokens: 120_001 },
    expected: {
      action: "new_generation",
      rule: "arrival.warm.over_budget",
      target_preset: "claude-sigma",
    },
    expectedSnapshot: { preset_rule: "preset.default" },
  },
  {
    name: "arrival.warm.within_budget",
    input: { trigger: "arrival", context_tokens: 120_000 },
    expected: { action: "continue", rule: "arrival.warm.within_budget" },
  },
  {
    name: "turn_end.over_budget",
    input: { trigger: "turn_end", context_tokens: 120_001 },
    expected: { action: "let_cool", rule: "turn_end.over_budget" },
  },
  {
    name: "turn_end.short_floor for fresh low usage",
    input: {
      trigger: "turn_end",
      context_tokens: 100_000,
      accounts: { claude: { weekly_headroom: 0, weekly_remaining_percent: 50, short_remaining_percent: 19, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW } },
    },
    expected: { action: "let_cool", rule: "turn_end.short_floor" },
  },
  {
    name: "turn_end.short_floor for stale observation",
    input: {
      trigger: "turn_end",
      accounts: { claude: { weekly_headroom: 0, weekly_remaining_percent: 50, short_remaining_percent: 60, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: "2026-10-06T11:39:59.000Z" } },
    },
    expected: { action: "let_cool", rule: "turn_end.short_floor" },
  },
  {
    name: "turn_end.weekly_floor",
    input: {
      trigger: "turn_end",
      accounts: { claude: { weekly_headroom: -41, weekly_remaining_percent: 50, short_remaining_percent: 60, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW } },
    },
    expected: { action: "let_cool", rule: "turn_end.weekly_floor" },
  },
  {
    name: "turn_end.weekly_floor when its value is missing",
    input: {
      trigger: "turn_end",
      accounts: { claude: { weekly_headroom: null, weekly_remaining_percent: 50, short_remaining_percent: 60, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW } },
    },
    expected: { action: "let_cool", rule: "turn_end.weekly_floor" },
  },
  {
    name: "turn_end.no_context",
    input: { trigger: "turn_end", context_tokens: 0 },
    expected: { action: "let_cool", rule: "turn_end.no_context" },
  },
  {
    name: "turn_end.cap_reached",
    input: {
      trigger: "turn_end",
      context_tokens: 100_000,
      keepalive_count: 12,
      checkpoint_tokens_by_preset: { "claude-sigma": 33_000 },
    },
    expected: { action: "let_cool", rule: "turn_end.cap_reached" },
    expectedSnapshot: { cap: 12, checkpoint_source: "measured" },
  },
  {
    name: "turn_end.keepalive and wake_at calculation",
    input: {
      trigger: "turn_end",
      context_tokens: 100_000,
      keepalive_count: 11,
      checkpoint_tokens_by_preset: { "claude-sigma": 33_000 },
      last_call_ended_at: "2026-10-06T11:00:00.000Z",
    },
    expected: {
      action: "schedule_keepalive",
      rule: "turn_end.keepalive",
      wake_at: "2026-10-06T11:50:00.000Z",
    },
    expectedSnapshot: { cap: 12, checkpoint_source: "measured" },
  },
  {
    name: "limit_hit.switch",
    input: {
      trigger: "limit_hit",
      current_preset: "claude-sigma",
      default_model: "claude-sigma",
      fallback_models: ["codex-6.1-quebec"],
      accounts: { codex: { weekly_headroom: 0, weekly_remaining_percent: 20, short_remaining_percent: 10, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW } },
    },
    expected: {
      action: "new_generation",
      rule: "limit_hit.switch",
      target_preset: "codex-6.1-quebec",
    },
    expectedSnapshot: { preset_rule: "preset.single" },
  },
  {
    name: "arrival chooses fresh Codex when its short window is absent",
    input: {
      trigger: "arrival",
      now: "2026-10-07T22:01:38.718Z",
      context_tokens: 55_175,
      context_estimated: false,
      last_call_ended_at: "2026-10-06T15:25:53.805Z",
      keepalive_count: 0,
      current_preset: "claude-tango",
      default_model: "claude-tango",
      fallback_models: ["codex-6.1-quebec"],
      preset_providers: { "claude-tango": "claude", "codex-6.1-quebec": "codex" },
      checkpoint_tokens_by_preset: {},
      accounts: {
        codex: {
          observed_at: "2026-10-07T21:59:35.421Z",
          weekly_headroom: -14.9742529762012,
          weekly_remaining_percent: 74,
          short_remaining_percent: null,
          short_reset_at: null,
        },
        claude: {
          observed_at: "2026-10-07T21:59:35.305Z",
          weekly_headroom: -57.12653472223295,
          weekly_remaining_percent: 0,
          short_remaining_percent: 100,
          short_reset_at: null,
        },
      },
    },
    expected: {
      action: "new_generation",
      rule: "arrival.current_exhausted",
      target_preset: "codex-6.1-quebec",
    },
    expectedSnapshot: { preset_rule: "preset.single" },
  },
  {
    name: "arrival.warm.over_budget skips a fresh weekly-exhausted fallback (PAS E9377)",
    input: {
      trigger: "arrival",
      current_preset: "codex-6.1-quebec",
      default_model: "codex-6.1-quebec",
      fallback_models: ["claude-tango"],
      context_tokens: 159_263,
      last_call_ended_at: NOW,
      preset_providers: { "codex-6.1-quebec": "codex", "claude-tango": "claude" },
      accounts: {
        codex: {
          observed_at: NOW,
          weekly_headroom: -65.7858,
          weekly_remaining_percent: 14,
          short_remaining_percent: null,
          short_reset_at: null,
        },
        claude: {
          observed_at: NOW,
          weekly_headroom: -37.9381,
          weekly_remaining_percent: 0,
          short_remaining_percent: 100,
          short_reset_at: null,
        },
      },
    },
    expected: {
      action: "new_generation",
      rule: "arrival.warm.over_budget",
      target_preset: "codex-6.1-quebec",
    },
    expectedSnapshot: { preset_rule: "preset.single" },
  },
  {
    name: "arrival.cold.over_ratio skips a fresh weekly-exhausted fallback",
    input: {
      trigger: "arrival",
      current_preset: "codex-6.1-quebec",
      default_model: "codex-6.1-quebec",
      fallback_models: ["claude-tango"],
      context_tokens: 55_175,
      last_call_ended_at: "2026-10-06T10:59:59.000Z",
      preset_providers: { "codex-6.1-quebec": "codex", "claude-tango": "claude" },
      accounts: {
        codex: {
          observed_at: NOW,
          weekly_headroom: -65.7858,
          weekly_remaining_percent: 14,
          short_remaining_percent: null,
          short_reset_at: null,
        },
        claude: {
          observed_at: NOW,
          weekly_headroom: -37.9381,
          weekly_remaining_percent: 0,
          short_remaining_percent: 100,
          short_reset_at: null,
        },
      },
    },
    expected: {
      action: "new_generation",
      rule: "arrival.cold.over_ratio",
      target_preset: "codex-6.1-quebec",
    },
    expectedSnapshot: { preset_rule: "preset.single" },
  },
  {
    name: "arrival uses positive fallback quota when the default is below its weekly reserve",
    input: {
      trigger: "arrival",
      current_preset: "codex-6.1-quebec",
      default_model: "codex-6.1-quebec",
      fallback_models: ["claude-tango"],
      context_tokens: 159_263,
      last_call_ended_at: NOW,
      preset_providers: { "codex-6.1-quebec": "codex", "claude-tango": "claude" },
      accounts: {
        codex: {
          observed_at: NOW,
          weekly_headroom: -65.7858,
          weekly_remaining_percent: 4,
          short_remaining_percent: null,
          short_reset_at: null,
        },
        claude: {
          observed_at: NOW,
          weekly_headroom: -37.9381,
          weekly_remaining_percent: 1,
          short_remaining_percent: 100,
          short_reset_at: null,
        },
      },
    },
    expected: {
      action: "new_generation",
      rule: "arrival.warm.over_budget",
      target_preset: "claude-tango",
    },
    expectedSnapshot: { preset_rule: "preset.single" },
  },
  {
    name: "arrival keeps the current preset when all fresh weekly observations are exhausted",
    input: {
      trigger: "arrival",
      current_preset: "codex-6.1-quebec",
      default_model: "codex-6.1-quebec",
      fallback_models: ["claude-tango"],
      context_tokens: 159_263,
      last_call_ended_at: NOW,
      preset_providers: { "codex-6.1-quebec": "codex", "claude-tango": "claude" },
      accounts: {
        codex: {
          observed_at: NOW,
          weekly_headroom: -65.7858,
          weekly_remaining_percent: 0,
          short_remaining_percent: null,
          short_reset_at: null,
        },
        claude: {
          observed_at: NOW,
          weekly_headroom: -37.9381,
          weekly_remaining_percent: 0,
          short_remaining_percent: 100,
          short_reset_at: null,
        },
      },
    },
    expected: {
      action: "new_generation",
      rule: "arrival.warm.over_budget",
      target_preset: "codex-6.1-quebec",
    },
    expectedSnapshot: { preset_rule: "preset.weekly_floor_all" },
  },
  {
    name: "limit_hit switches to fresh Codex when its short window is absent",
    input: {
      trigger: "limit_hit",
      now: "2026-10-07T22:01:42.309Z",
      limit_reset_at: "2026-10-11T22:00:00.000Z",
      context_tokens: 55_175,
      context_estimated: false,
      last_call_ended_at: "2026-10-06T15:25:53.805Z",
      keepalive_count: 0,
      current_preset: "claude-tango",
      default_model: "claude-tango",
      fallback_models: ["codex-6.1-quebec"],
      preset_providers: { "claude-tango": "claude", "codex-6.1-quebec": "codex" },
      checkpoint_tokens_by_preset: {},
      accounts: {
        codex: {
          observed_at: "2026-10-07T22:01:42.803Z",
          weekly_headroom: -14.973659226187948,
          weekly_remaining_percent: 74,
          short_remaining_percent: null,
          short_reset_at: null,
        },
        claude: {
          observed_at: "2026-10-07T22:01:42.594Z",
          weekly_headroom: -57.1259409722197,
          weekly_remaining_percent: 0,
          short_remaining_percent: 100,
          short_reset_at: null,
        },
      },
    },
    expected: {
      action: "new_generation",
      rule: "limit_hit.switch",
      target_preset: "codex-6.1-quebec",
    },
  },
  {
    name: "arrival still treats stale Codex without a short window as stale",
    input: {
      trigger: "arrival",
      now: "2026-10-07T22:01:38.718Z",
      context_tokens: 55_175,
      context_estimated: false,
      last_call_ended_at: "2026-10-06T15:25:53.805Z",
      keepalive_count: 0,
      current_preset: "claude-tango",
      default_model: "claude-tango",
      fallback_models: ["codex-6.1-quebec"],
      preset_providers: { "claude-tango": "claude", "codex-6.1-quebec": "codex" },
      checkpoint_tokens_by_preset: {},
      accounts: {
        codex: {
          observed_at: "2026-10-07T21:41:37.718Z",
          weekly_headroom: -14.9742529762012,
          weekly_remaining_percent: 74,
          short_remaining_percent: null,
          short_reset_at: null,
        },
        claude: {
          observed_at: "2026-10-07T21:59:35.305Z",
          weekly_headroom: -57.12653472223295,
          weekly_remaining_percent: 0,
          short_remaining_percent: 100,
          short_reset_at: null,
        },
      },
    },
    expected: {
      action: "new_generation",
      rule: "arrival.cold.over_ratio",
      target_preset: "claude-tango",
    },
    expectedSnapshot: { preset_rule: "preset.stale_keep_current" },
  },
  {
    name: "limit_hit waits when Codex without a short window is stale",
    input: {
      trigger: "limit_hit",
      now: "2026-10-07T22:01:42.309Z",
      limit_reset_at: "2026-10-11T22:00:00.000Z",
      context_tokens: 55_175,
      context_estimated: false,
      last_call_ended_at: "2026-10-06T15:25:53.805Z",
      keepalive_count: 0,
      current_preset: "claude-tango",
      default_model: "claude-tango",
      fallback_models: ["codex-6.1-quebec"],
      preset_providers: { "claude-tango": "claude", "codex-6.1-quebec": "codex" },
      checkpoint_tokens_by_preset: {},
      accounts: {
        codex: {
          observed_at: "2026-10-07T21:41:41.308Z",
          weekly_headroom: -14.973659226187948,
          weekly_remaining_percent: 74,
          short_remaining_percent: null,
          short_reset_at: null,
        },
        claude: {
          observed_at: "2026-10-07T22:01:42.594Z",
          weekly_headroom: -57.1259409722197,
          weekly_remaining_percent: 0,
          short_remaining_percent: 100,
          short_reset_at: null,
        },
      },
    },
    expected: {
      action: "wait_until",
      rule: "limit_hit.wait",
      wake_at: "2026-10-11T22:00:00.000Z",
    },
  },
  {
    name: "turn_end keeps Codex when its fresh short window is absent",
    input: {
      trigger: "turn_end",
      now: "2026-10-07T22:01:42.309Z",
      context_tokens: 100_000,
      context_estimated: false,
      last_call_ended_at: "2026-10-07T22:01:42.309Z",
      keepalive_count: 0,
      current_preset: "codex-6.1-quebec",
      default_model: "codex-6.1-quebec",
      fallback_models: ["claude-tango"],
      preset_providers: { "codex-6.1-quebec": "codex", "claude-tango": "claude" },
      checkpoint_tokens_by_preset: {},
      accounts: {
        codex: {
          observed_at: "2026-10-07T22:01:42.803Z",
          weekly_headroom: -14.973659226187948,
          weekly_remaining_percent: 74,
          short_remaining_percent: null,
          short_reset_at: null,
        },
      },
    },
    expected: {
      action: "schedule_keepalive",
      rule: "turn_end.keepalive",
    },
  },
  {
    name: "limit_hit.switch requires a fresh observation",
    input: {
      trigger: "limit_hit",
      current_preset: "claude-sigma",
      default_model: "claude-sigma",
      fallback_models: ["codex-6.1-quebec"],
      limit_reset_at: "2026-10-06T13:00:00.000Z",
      accounts: { codex: { weekly_headroom: 0, weekly_remaining_percent: 20, short_remaining_percent: 50, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: "2026-10-06T11:39:59.000Z" } },
    },
    expected: { action: "wait_until", rule: "limit_hit.wait", wake_at: "2026-10-06T13:00:00.000Z" },
  },
  {
    name: "limit_hit.switch requires the short-window floor",
    input: {
      trigger: "limit_hit",
      current_preset: "claude-sigma",
      default_model: "claude-sigma",
      fallback_models: ["codex-6.1-quebec"],
      limit_reset_at: "2026-10-06T13:00:00.000Z",
      accounts: { codex: { weekly_headroom: 0, weekly_remaining_percent: 20, short_remaining_percent: 9, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW } },
    },
    expected: { action: "wait_until", rule: "limit_hit.wait", wake_at: "2026-10-06T13:00:00.000Z" },
  },
  {
    name: "limit_hit.switch requires positive weekly remaining",
    input: {
      trigger: "limit_hit",
      current_preset: "claude-sigma",
      default_model: "claude-sigma",
      fallback_models: ["codex-6.1-quebec"],
      limit_reset_at: "2026-10-06T13:00:00.000Z",
      accounts: { codex: { weekly_headroom: 0, weekly_remaining_percent: 0, short_remaining_percent: 50, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW } },
    },
    expected: { action: "wait_until", rule: "limit_hit.wait", wake_at: "2026-10-06T13:00:00.000Z" },
  },
  {
    name: "limit_hit.switch treats a missing weekly value as stale",
    input: {
      trigger: "limit_hit",
      current_preset: "claude-sigma",
      default_model: "claude-sigma",
      fallback_models: ["codex-6.1-quebec"],
      limit_reset_at: "2026-10-06T13:00:00.000Z",
      accounts: { codex: { weekly_headroom: 0, weekly_remaining_percent: null, short_remaining_percent: 50, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW } },
    },
    expected: { action: "wait_until", rule: "limit_hit.wait", wake_at: "2026-10-06T13:00:00.000Z" },
  },
  {
    name: "limit_hit.wait",
    input: {
      trigger: "limit_hit",
      current_preset: "claude-sigma",
      default_model: "claude-sigma",
      fallback_models: ["codex-6.1-quebec"],
      limit_reset_at: "2026-10-06T13:00:00.000Z",
      accounts: { codex: { weekly_headroom: 0, weekly_remaining_percent: 50, short_remaining_percent: 9, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW } },
    },
    expected: {
      action: "wait_until",
      rule: "limit_hit.wait",
      wake_at: "2026-10-06T13:00:00.000Z",
    },
  },
  {
    name: "preset.short_floor_all",
    input: {
      trigger: "arrival",
      context_tokens: 120_001,
      accounts: {
        claude: { weekly_headroom: 0, weekly_remaining_percent: 50, short_remaining_percent: 9, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW },
        codex: { weekly_headroom: 0, weekly_remaining_percent: 50, short_remaining_percent: 9, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW },
      },
    },
    expected: { action: "new_generation", rule: "arrival.warm.over_budget", target_preset: "claude-sigma" },
    expectedSnapshot: { preset_rule: "preset.short_floor_all" },
  },
  {
    name: "preset.stale_keep_current",
    input: {
      trigger: "arrival",
      current_preset: "claude-tango",
      context_tokens: 120_001,
      accounts: { codex: { weekly_headroom: 0, weekly_remaining_percent: 50, short_remaining_percent: 60, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: "2026-10-06T11:39:59.000Z" } },
    },
    expected: { action: "new_generation", rule: "arrival.warm.over_budget", target_preset: "claude-tango" },
    expectedSnapshot: { preset_rule: "preset.stale_keep_current" },
  },
  {
    name: "preset.single",
    input: {
      trigger: "arrival",
      context_tokens: 120_001,
      fallback_models: ["claude-sigma"],
    },
    expected: { action: "new_generation", rule: "arrival.warm.over_budget", target_preset: "claude-sigma" },
    expectedSnapshot: { preset_rule: "preset.single" },
  },
  {
    name: "keeps the default when fallback weekly headroom is larger",
    input: {
      trigger: "arrival",
      current_preset: "claude-tango",
      context_tokens: 120_001,
      accounts: {
        claude: { weekly_headroom: 0, weekly_remaining_percent: 50, short_remaining_percent: 60, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW },
        codex: { weekly_headroom: 25, weekly_remaining_percent: 50, short_remaining_percent: 60, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW },
      },
    },
    expected: { action: "new_generation", rule: "arrival.warm.over_budget", target_preset: "claude-sigma" },
    expectedSnapshot: { preset_rule: "preset.default" },
  },
  {
    name: "returns to the default when it remains eligible after running on the fallback",
    input: {
      trigger: "arrival",
      current_preset: "codex-6.1-quebec",
      default_model: "claude-tango",
      fallback_models: ["codex-6.1-quebec"],
      context_tokens: 120_001,
      last_call_ended_at: NOW,
      preset_providers: { "claude-tango": "claude", "codex-6.1-quebec": "codex" },
      accounts: {
        claude: { weekly_headroom: 0, weekly_remaining_percent: 50, short_remaining_percent: 60, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW },
        codex: { weekly_headroom: 30, weekly_remaining_percent: 90, short_remaining_percent: 60, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW },
      },
    },
    expected: { action: "new_generation", rule: "arrival.warm.over_budget", target_preset: "claude-tango" },
    expectedSnapshot: { preset_rule: "preset.default" },
  },
  {
    name: "moves to the fallback below the weekly reserve threshold",
    input: {
      trigger: "arrival",
      current_preset: "claude-tango",
      default_model: "claude-tango",
      fallback_models: ["codex-6.1-quebec"],
      context_tokens: 120_001,
      accounts: {
        claude: { weekly_headroom: 0, weekly_remaining_percent: 9, short_remaining_percent: 60, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW },
        codex: { weekly_headroom: 0, weekly_remaining_percent: 50, short_remaining_percent: 60, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW },
      },
    },
    expected: { action: "new_generation", rule: "arrival.warm.over_budget", target_preset: "codex-6.1-quebec" },
    expectedSnapshot: { preset_rule: "preset.single" },
  },
  {
    name: "keeps the default at the weekly reserve threshold",
    input: {
      trigger: "arrival",
      current_preset: "claude-tango",
      default_model: "claude-tango",
      fallback_models: ["codex-6.1-quebec"],
      context_tokens: 120_001,
      accounts: {
        claude: { weekly_headroom: 0, weekly_remaining_percent: 10, short_remaining_percent: 60, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW },
        codex: { weekly_headroom: 0, weekly_remaining_percent: 50, short_remaining_percent: 60, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW },
      },
    },
    expected: { action: "new_generation", rule: "arrival.warm.over_budget", target_preset: "claude-tango" },
    expectedSnapshot: { preset_rule: "preset.default" },
  },
  {
    name: "limit_hit ignores the default weekly reserve when switching",
    input: {
      trigger: "limit_hit",
      current_preset: "codex-6.1-quebec",
      default_model: "claude-tango",
      fallback_models: ["codex-6.1-quebec"],
      limit_reset_at: "2026-10-06T13:00:00.000Z",
      accounts: {
        claude: { weekly_headroom: 0, weekly_remaining_percent: 5, short_remaining_percent: 60, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW },
        codex: { weekly_headroom: 0, weekly_remaining_percent: 50, short_remaining_percent: 0, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW },
      },
    },
    expected: { action: "new_generation", rule: "limit_hit.switch", target_preset: "claude-tango" },
    expectedSnapshot: { preset_rule: "preset.single" },
  },
  {
    name: "arrival uses positive fallback quota when both presets are below the default reserve",
    input: {
      trigger: "arrival",
      current_preset: "claude-tango",
      default_model: "claude-tango",
      fallback_models: ["codex-6.1-quebec"],
      context_tokens: 120_001,
      accounts: {
        claude: { weekly_headroom: 0, weekly_remaining_percent: 9, short_remaining_percent: 60, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW },
        codex: { weekly_headroom: 0, weekly_remaining_percent: 9, short_remaining_percent: 60, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW },
      },
    },
    expected: { action: "new_generation", rule: "arrival.warm.over_budget", target_preset: "codex-6.1-quebec" },
    expectedSnapshot: { preset_rule: "preset.single" },
  },
  {
    name: "arrival keeps using the default when positive fallback quota is exhausted",
    input: {
      trigger: "arrival",
      current_preset: "claude-tango",
      default_model: "claude-tango",
      fallback_models: ["codex-6.1-quebec"],
      context_tokens: 120_001,
      accounts: {
        claude: { weekly_headroom: 0, weekly_remaining_percent: 9, short_remaining_percent: 60, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW },
        codex: { weekly_headroom: 0, weekly_remaining_percent: 0, short_remaining_percent: 60, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW },
      },
    },
    expected: { action: "new_generation", rule: "arrival.warm.over_budget", target_preset: "claude-tango" },
    expectedSnapshot: { preset_rule: "preset.weekly_floor_all" },
  },
  {
    name: "uses the fallback when Claude is below the short-window reserve",
    input: {
      trigger: "arrival",
      current_preset: "claude-tango",
      default_model: "claude-tango",
      fallback_models: ["codex-6.1-quebec"],
      context_tokens: 120_001,
      accounts: {
        claude: { weekly_headroom: 0, weekly_remaining_percent: 80, short_remaining_percent: 9, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW },
        codex: { weekly_headroom: 0, weekly_remaining_percent: 50, short_remaining_percent: 60, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW },
      },
    },
    expected: { action: "new_generation", rule: "arrival.current_exhausted", target_preset: "codex-6.1-quebec" },
    expectedSnapshot: { preset_rule: "preset.single" },
  },
  {
    name: "limit_hit switches after Claude reaches its short-window limit",
    input: {
      trigger: "limit_hit",
      current_preset: "claude-tango",
      default_model: "claude-tango",
      fallback_models: ["codex-6.1-quebec"],
      limit_reset_at: "2026-10-06T13:00:00.000Z",
      accounts: {
        claude: { weekly_headroom: 0, weekly_remaining_percent: 80, short_remaining_percent: 0, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW },
        codex: { weekly_headroom: 0, weekly_remaining_percent: 50, short_remaining_percent: 60, short_reset_at: "2026-10-06T13:00:00.000Z", observed_at: NOW },
      },
    },
    expected: { action: "new_generation", rule: "limit_hit.switch", target_preset: "codex-6.1-quebec" },
  },
  {
    name: "checkpoint falls back to the current preset default",
    input: {
      trigger: "arrival",
      current_preset: "claude-tango",
      context_tokens: 40_000,
      last_call_ended_at: "2026-10-06T10:59:59.000Z",
    },
    expected: { action: "continue", rule: "arrival.cold.within_ratio" },
    expectedSnapshot: { checkpoint_tokens: 33_000, checkpoint_source: "default" },
  },
  {
    name: "an unconfigured preset uses its provider defaults",
    input: {
      trigger: "arrival",
      current_preset: "claude-tango",
      context_tokens: 50_000,
      last_call_ended_at: "2026-10-06T11:26:40.000Z",
    },
    expected: { action: "continue", rule: "arrival.warm.within_budget" },
    expectedSnapshot: { cache_ttl_seconds: 3_300, checkpoint_tokens: 33_000 },
  },
];

describe("decidePersistentGeneration", () => {
  it.each(decisionCases)("$name", ({ input, expected, expectedSnapshot }) => {
    const result = decidePersistentGeneration(makeInput(input));

    expect(result).toMatchObject(expected);
    if (expectedSnapshot) {
      expect(result.inputs_snapshot).toMatchObject(expectedSnapshot);
    }
    expect(result.inputs_snapshot).toMatchObject(input);
    expect(result.reason).toMatch(/^.+[。.]$/u);
  });
});

describe("ranked persistent fallback models", () => {
  const healthyAccount = {
    weekly_headroom: 0,
    weekly_remaining_percent: 50,
    short_remaining_percent: 60,
    short_reset_at: "2026-10-06T13:00:00.000Z",
    observed_at: NOW,
  };

  it("selects the first healthy ranked fallback on limit_hit", () => {
    const result = decidePersistentGeneration(makeInput({
      trigger: "limit_hit",
      fallback_models: ["gemini-4-argon", "codex-6.1-quebec"],
      preset_providers: { "gemini-4-argon": "antigravity" },
      accounts: { antigravity: healthyAccount, codex: healthyAccount },
    }));

    expect(result).toMatchObject({
      action: "new_generation",
      rule: "limit_hit.switch",
      target_preset: "gemini-4-argon",
    });
  });

  it.each([
    ["short-window floor", { ...healthyAccount, short_remaining_percent: 5 }],
    ["weekly quota", { ...healthyAccount, weekly_remaining_percent: 0 }],
  ])("skips Antigravity when its %s is exhausted", (_cause, antigravityAccount) => {
    const result = decidePersistentGeneration(makeInput({
      trigger: "limit_hit",
      fallback_models: ["gemini-4-argon", "codex-6.1-quebec"],
      preset_providers: { "gemini-4-argon": "antigravity" },
      accounts: { antigravity: antigravityAccount, codex: healthyAccount },
    }));

    expect(result).toMatchObject({
      action: "new_generation",
      rule: "limit_hit.switch",
      target_preset: "codex-6.1-quebec",
    });
  });

  it.each([
    { candidates: ["claude-tango"], target: "claude-tango" },
    { candidates: ["claude-tango", "codex-6.1-quebec"], target: "codex-6.1-quebec" },
  ])("selects an available fallback without applying pool quota to non-pool Claude", ({ candidates, target }) => {
    const input = makeInput({
      fallback_models: candidates,
      non_pool_claude_presets: ["claude-tango"],
      accounts: { claude: { ...healthyAccount, short_remaining_percent: 0 } },
    });

    expect(decidePersistentGeneration(input)).toMatchObject({
      action: "new_generation",
      rule: "arrival.current_exhausted",
      target_preset: target,
    });
  });

  it.each([
    {
      scenario: "a healthy pooled default",
      defaultModel: "claude-sigma",
      claudeAccount: healthyAccount,
      target: "claude-sigma",
      rule: "preset.default",
    },
    {
      scenario: "a non-pool default",
      defaultModel: "claude-tango",
      claudeAccount: undefined,
      target: "claude-tango",
      rule: "preset.default",
    },
    {
      scenario: "a stale pooled default",
      defaultModel: "claude-sigma",
      claudeAccount: { ...healthyAccount, observed_at: "2026-10-06T00:00:00.000Z" },
      target: "codex-6.1-quebec",
      rule: "preset.stale_keep_current",
    },
  ])("selects the rollover preset with a non-pool entry and $scenario", ({
    defaultModel, claudeAccount, target, rule,
  }) => {
    const input = makeInput({
      current_preset: "codex-6.1-quebec",
      default_model: defaultModel,
      fallback_models: ["codex-6.1-quebec", "claude-tango"],
      non_pool_claude_presets: ["claude-tango"],
      context_tokens: 120_001,
      last_call_ended_at: NOW,
      accounts: { claude: claudeAccount, codex: healthyAccount },
    });

    expect(decidePersistentGeneration(input)).toMatchObject({
      action: "new_generation",
      rule: "arrival.warm.over_budget",
      target_preset: target,
      inputs_snapshot: { preset_rule: rule },
    });
  });

  it("moves on from an exhausted current Claude account during arrival", () => {
    const result = decidePersistentGeneration(makeInput({
      trigger: "arrival",
      fallback_models: ["gemini-4-argon", "codex-6.1-quebec"],
      preset_providers: { "gemini-4-argon": "antigravity" },
      accounts: {
        claude: { ...healthyAccount, short_remaining_percent: 5 },
        antigravity: healthyAccount,
        codex: healthyAccount,
      },
    }));

    expect(result).toMatchObject({
      action: "new_generation",
      rule: "arrival.current_exhausted",
      target_preset: "gemini-4-argon",
      reason: "현재 모델의 계정 여유가 바닥나 순위상 다음으로 쓸 수 있는 모델로 새 세대를 엽니다.",
    });
  });

  it("moves from an Antigravity weekly balance below the floor to the default Claude preset", () => {
    const result = decidePersistentGeneration(makeInput({
      trigger: "arrival",
      current_preset: "gemini-4-argon",
      default_model: "claude-sigma",
      last_call_ended_at: NOW,
      fallback_models: ["gemini-4-argon", "codex-6.1-quebec"],
      accounts: {
        antigravity: {
          weekly_headroom: 0,
          weekly_remaining_percent: 0.063,
          short_remaining_percent: 95.8,
          short_reset_at: "2026-10-06T13:00:00.000Z",
          observed_at: NOW,
        },
        claude: {
          weekly_headroom: 0,
          weekly_remaining_percent: 97,
          short_remaining_percent: 98,
          short_reset_at: "2026-10-06T13:00:00.000Z",
          observed_at: NOW,
        },
        codex: {
          weekly_headroom: 0,
          weekly_remaining_percent: 92,
          short_remaining_percent: null,
          short_reset_at: null,
          observed_at: NOW,
        },
      },
    }));

    expect(result).toMatchObject({
      action: "new_generation",
      rule: "arrival.current_exhausted",
      target_preset: "claude-sigma",
    });
  });

  it("does not schedule a keepalive for an Antigravity current model", () => {
    const result = decidePersistentGeneration(makeInput({
      trigger: "turn_end",
      current_preset: "gemini-4-argon",
      fallback_models: ["gemini-4-argon", "codex-6.1-quebec"],
      preset_providers: { "gemini-4-argon": "antigravity" },
      accounts: { antigravity: healthyAccount },
    }));

    expect(result).toMatchObject({
      action: "let_cool",
      rule: "turn_end.no_keepalive_provider",
      reason: "이 계정은 캐시 유지 호출을 하지 않습니다.",
    });
  });

  it("keeps a 297-sized context after a complete miss and switches at the cost boundary", () => {
    const profile = {
      baselineTokens: 130418, initEquivalentInputTokens: 233769.25,
      growthTokensPerCall: 9446 / 3, readMultiplier: 0.05,
      source: "test", sampleCount: 3, priceVersion: "test",
    };
    const input = makeInput({
      current_preset: "gemini-4-november",
      preset_providers: { "gemini-4-november": "antigravity" },
      generation_cost_by_preset: { "gemini-4-november": profile },
      first_call_cache_fraction_by_preset: { "gemini-4-november": null },
      context_max_tokens: 1000000, context_tokens: 146765,
      accounts: { antigravity: healthyAccount },
    });
    expect(decidePersistentGeneration(input)).toMatchObject({
      action: "continue", inputs_snapshot: { arrival_threshold_tokens: 162548, cache_ttl_seconds: null },
    });
    expect(decidePersistentGeneration({ ...input, context_tokens: 162548 }).action).toBe("new_generation");
    expect(decidePersistentGeneration({ ...input, trigger: "turn_end" })).toMatchObject({
      action: "let_cool", rule: "turn_end.no_keepalive_provider",
      inputs_snapshot: { warm_threshold_tokens: 302007 },
    });
  });

  it.each([
    ["2026-10-06T11:59:00.000Z", "continue", "arrival.cost.within_threshold"],
    ["2026-10-06T10:00:00.000Z", "new_generation", "arrival.cost.over_threshold"],
  ])("uses the neon catalog cache observations for arrival after %s", (lastCallEndedAt, action, rule) => {
    const catalog = sampleModelCatalog();
    const bins = catalog.presets.find((preset) => preset.id === "preset-d")?.persistent_decision?.first_call_cache_bins;
    const profile = {
      baselineTokens: 79718, initEquivalentInputTokens: 112160,
      growthTokensPerCall: 6487, readMultiplier: 0.05,
      source: "test", sampleCount: 1, priceVersion: "test",
    };
    const result = decidePersistentGeneration(makeInput({
      current_preset: "preset-d",
      preset_providers: { "preset-d": "antigravity" },
      generation_cost_by_preset: { "preset-d": profile },
      first_call_cache_bins_by_preset: { "preset-d": bins },
      last_call_ended_at: lastCallEndedAt,
      context_max_tokens: 1000000, context_tokens: 150000,
      accounts: { antigravity: healthyAccount },
    }));
    expect(result).toMatchObject({ action, rule });
  });
});

it("tries each custom endpoint once before waiting for reset", () => {
  const input = makeInput({
    trigger: "limit_hit", fallback_models: ["claude-tango"],
    non_pool_claude_presets: ["claude-sigma", "claude-tango"],
    limit_reset_at: "2026-10-07T00:00:00Z",
  });
  expect(decidePersistentGeneration(input).target_preset).toBe("claude-tango");
  const next = { ...input, current_preset: "claude-tango", tried_presets: ["claude-sigma"] };
  expect(decidePersistentGeneration(next)).toMatchObject({ action: "wait_until", wake_at: input.limit_reset_at });
  expect(decidePersistentGeneration({ ...next, tried_presets: [] }).target_preset).toBe("claude-sigma");
});
