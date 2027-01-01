import { readySandboxBackends } from "@soulstream/wire-schema/sandbox-backends";
import { projectSummary, type Viewer } from "../usage/account_visibility.js";
import { allowsAccount } from "@soulstream/wire-schema/account-scope";
import type { NodeConnectionSnapshot } from "../node/registry_types.js";
import {
  resolveModelPreset,
  isRetiredPresetId,
  UnknownModelPresetError,
  MODEL_BACKENDS,
  MODEL_PRESET_WEEKLY_HEADROOM_FLOOR_PERCENT,
  chooseUsablePresetId,
  type ModelCatalogConfig,
  type ReasoningEffort,
  type AgentBackend,
} from "@soulstream/model-catalog";
import { isRecord } from "@soulstream/wire-schema/json-record";
import type { ModelCatalogSource } from "./model_catalog_source.js";
import type {
  UsageSummaryQuota,
  UsageSummarySnapshot,
} from "../usage/usage_summary_service.js";
import type { UsageSummaryClaudeAccount } from "../usage/provider_usage_wire.js";
import {
  buildAccountPool,
  limitRejectionReason,
  presetPool,
  presetPoolScope,
  resolveClaudePoolAvailability,
  type ModelPresetAccountPool,
  type PoolAccountRejection,
} from "./claude_account_pool_availability.js";
import { modelIdentityMatches, normalizeModelIdentity } from "@soulstream/wire-schema/claude-account-usage";
import type { ClaudePoolAvailabilityAccount } from "../usage/claude_account_pool_observation.js";
import type {
  ProviderLimitProvider,
  ProviderLimitRejection,
} from "../usage/provider_limit_rejection.js";
import { supportsClaudeAccountPool } from "../node/registry_helpers.js";
import {
  resolveWeeklyHeadroom,
  type WeeklyHeadroom,
  type WeeklyHeadroomBlockingQuota,
} from "../usage/weekly_headroom.js";

export type StaticModelPreset = {
  readonly id: string;
  readonly label: string;
  /** Family-name entry: the numbered preset it points at. */
  readonly alias_of?: string;
  readonly backend: AgentBackend;
  readonly available: boolean;
  readonly reason?: "env_unresolved" | "not_authenticated";
  readonly usage_provider: "claude" | "codex" | "antigravity" | "opencode_go" | null;
  readonly usage_model_id?: string;
  /** Effort levels the node advertised for this preset. Absent = no effort control. */
  readonly supported_efforts?: readonly string[];
  /** Default effort the node advertised. Absent = backend default. */
  readonly default_effort?: string;
  readonly model?: string;
};

export type ModelPresetAvailability = {
  readonly id: string;
  readonly label: string;
  readonly alias_of?: string;
  readonly backend: StaticModelPreset["backend"];
  /** Present when usage is tracked separately from the execution backend. */
  readonly usage_provider?: StaticModelPreset["usage_provider"];
  readonly available: boolean;
  readonly reason:
    | "no_account_permission"
    | "env_unresolved"
    | "not_authenticated"
    | "quota_exhausted"
    | "limit_rejected"
    | null;
  readonly reason_label: string | null;
  /** 한도 거부와 소진 사유의 창. 화면이 reason_label 대신 읽으며 다른 사유에는 싣지 않는다. */
  readonly reason_window?: "five_hour" | "seven_day" | null;
  /** 소진 사유의 공급자 한도 이름. */
  readonly quota_label?: string | null;
  readonly resets_at: string | null;
  readonly usage_warning: boolean;
  readonly weekly_headroom: WeeklyHeadroom | null;
  /** Per-account pool state, present only on Claude pool presets. */
  readonly account_pool?: ModelPresetAccountPool;
  /**
   * Canonical list of selectable efforts for this preset. Clients render choices
   * from this and nothing else — no per-frontend hardcoded table.
   */
  readonly supported_efforts?: readonly string[];
  readonly default_effort?: string;
};

export type ModelPresetAvailabilityRegistry = {
  getConnectedNode(nodeId: string): NodeConnectionSnapshot | undefined;
  getNodeState?(nodeId: string): NodeConnectionSnapshot | undefined;
  isAntigravityEnabled?(): boolean;
};

export type ModelPresetUsageSummary = {
  getSummary(): UsageSummarySnapshot;
  isAuthRequired?(node: string, provider: string): boolean;
  refreshNode?(node: string): Promise<UsageSummarySnapshot>;
  getLimitRejection(
    nodeId: string,
    provider: ProviderLimitProvider,
    accountId?: string,
    scope?: string,
  ): ProviderLimitRejection | null;
  getClaudePoolAccountsForAvailability(
    nodeId: string,
    accounts: readonly UsageSummaryClaudeAccount[],
  ): readonly ClaudePoolAvailabilityAccount[];
};

export class ModelPresetAvailabilityError extends Error {
  readonly statusCode = 400;
  readonly code:
    | "MODEL_PRESET_NOT_FOUND"
    | "MODEL_PRESET_UNAVAILABLE";
  readonly presetId?: string;
  readonly nodeId?: string;
  readonly availability?: ModelPresetAvailability;

  constructor(
    code: ModelPresetAvailabilityError["code"],
    message: string,
    detail: { presetId?: string; nodeId?: string; availability?: ModelPresetAvailability } = {},
  ) {
    super(message);
    this.name = "ModelPresetAvailabilityError";
    this.code = code;
    this.presetId = detail.presetId;
    this.nodeId = detail.nodeId;
    this.availability = detail.availability;
  }
}

export class ModelPresetAvailabilityService {
  constructor(
    private readonly registry: ModelPresetAvailabilityRegistry,
    private readonly usageSummary: ModelPresetUsageSummary,
    private readonly modelCatalog: ModelCatalogSource,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Whether the central catalogue marks this preset id as a retired alias name. */
  isRetiredPreset(presetId: string): boolean {
    return isRetiredPresetId(this.modelCatalog.snapshot().preset_aliases, presetId);
  }

  listForNode(nodeId: string, viewer: Viewer = "admin"): ModelPresetAvailability[] | undefined {
    const node = this.registry.getConnectedNode(nodeId);
    if (!node) return undefined;
    const summary = projectSummary(this.usageSummary.getSummary(), viewer, this.now().getTime(), true);
    const claude = summary.nodes.find(row => row.nodeId === nodeId)?.providers.claude;
    return staticPresets(node).map((preset) => {
      const backend = preset.backend;
      if (viewer !== "admin" && (backend === "claude" || backend === "codex" || backend === "antigravity")) {
        const scope = viewer.useScope(backend);
        const custom = backend === "claude" && this.isCustomEndpoint(preset.id);
        const allowed = backend !== "claude" ? allowsAccount(scope, "node:" + nodeId)
          : custom ? scope.kind !== "accounts"
          : claude?.mode === "pool" ? Boolean(claude.accounts?.length)
          : scope.kind === "all";
        const sandboxDenied = viewer.restricted && !readySandboxBackends(node.capabilities).includes(backend);
        if (!allowed || sandboxDenied) return {
          ...publicPreset(preset), available: false, reason: "no_account_permission" as const,
          reason_label: "계정 사용 권한 없음", weekly_headroom: null, resets_at: null, usage_warning: false,
        };
        if (custom) return resolvePresetAvailability(nodeId, { ...preset, usage_provider: null }, summary, this.now());
      }
      const result = this.resolveAvailability(nodeId, preset, summary);
      if (viewer === "admin" || viewer.restricted === undefined || !preset.usage_provider) return result;
      const usage = summary.nodes.find(row => row.nodeId === nodeId)?.providers[preset.usage_provider];
      const short = usage?.quotas.find(q => quotaWindow(q.window) === "five_hour" && isQuotaApplicable(preset, q));
      const reset = short?.resetAt ?? usage?.shortResetAt;
      return {
        ...result,
        short_remaining_percent: short?.remainingPercent ?? usage?.shortRemainingPercent ?? null,
        short_reset_at: reset ? new Date(reset * 1000).toISOString() : null,
      };
    });
  }

  private isCustomEndpoint(id: string): boolean {
    try {
      const entry = resolveModelPreset(this.modelCatalog.snapshot(), id);
      return Boolean(entry.env?.ANTHROPIC_BASE_URL) || entry.provider === "kimi";
    } catch (error) {
      if (!(error instanceof UnknownModelPresetError)) throw error;
      return false;
    }
  }

  /** Last advertised presets are retained for display when a node disconnects. */
  listKnownForNode(nodeId: string, viewer: Viewer = "admin"): ModelPresetAvailability[] | undefined {
    const connected = this.registry.getConnectedNode(nodeId);
    if (connected) return this.listForNode(nodeId, viewer);
    const node = this.registry.getNodeState?.(nodeId);
    if (!node) return undefined;
    return staticPresets(node).map((preset) => ({
      ...publicPreset(preset),
      available: false,
      reason: null,
      reason_label: null,
      resets_at: null,
      usage_warning: false,
      weekly_headroom: null,
    }));
  }

  /** Validated node advertisement, independent of permissive manual usage fallback. */
  resolveStaticForNode(
    nodeId: string,
    presetId: string,
    options?: { requireAvailable?: boolean },
  ): StaticModelPreset {
    const connectedNode = this.registry.getConnectedNode(nodeId);
    const node = connectedNode
      ?? (options?.requireAvailable === false ? this.registry.getNodeState?.(nodeId) : undefined);
    let preset = node ? staticPresets(node).find((candidate) => candidate.id === presetId) : undefined;
    if (preset && !connectedNode && options?.requireAvailable === false) {
      const known = staticPresets(node!);
      const staticCatalog: ModelCatalogConfig = {
        ...this.modelCatalog.snapshot(),
        presets: known.map((entry) => ({
          id: entry.id,
          label: entry.label,
          backend: entry.backend,
          model: entry.model ?? entry.id,
          ...(entry.supported_efforts
            ? { supported_efforts: entry.supported_efforts.map((effort) => effort as ReasoningEffort) }
            : {}),
          ...(entry.default_effort ? { default_effort: entry.default_effort as ReasoningEffort } : {}),
        })),
      };
      const resolved = resolveModelPreset(staticCatalog, presetId);
      preset = { ...preset, id: resolved.id, model: resolved.model };
    }
    if (!preset && !node && options?.requireAvailable === false) {
      try {
        // A node that never connected has no advertised list; the full repository
        // catalogue still validates the preset id for defaults and previews.
        const resolved = resolveModelPreset(this.modelCatalog.snapshot(), presetId);
        if (resolved.backend === "antigravity" && this.registry.isAntigravityEnabled?.() === false) {
          throw new UnknownModelPresetError(presetId);
        }
        preset = {
          id: resolved.id,
          label: resolved.label,
          backend: resolved.backend,
          model: resolved.model,
          available: false,
          usage_provider: resolved.backend === "claude" || resolved.backend === "codex" || resolved.backend === "antigravity"
            ? resolved.backend
            : null,
          ...(resolved.supported_efforts ? { supported_efforts: resolved.supported_efforts } : {}),
          ...(resolved.default_effort ? { default_effort: resolved.default_effort } : {}),
        };
      } catch (error) {
        if (!(error instanceof UnknownModelPresetError)) throw error;
      }
    }
    if (!preset) {
      throw new ModelPresetAvailabilityError(
        "MODEL_PRESET_NOT_FOUND",
        `Model preset '${presetId}' is not advertised by node ${nodeId}`,
        { presetId, nodeId },
      );
    }
    return preset;
  }

  async refreshClaudePool(nodeId: string, presetId: string): Promise<void> {
    if (supportsClaudeAccountPool(this.registry.getConnectedNode(nodeId)?.capabilities)
      && this.resolveStaticForNode(nodeId, presetId).usage_provider === "claude") {
      await this.usageSummary.refreshNode?.(nodeId);
    }
  }

  resolveForNode(
    nodeId: string,
    presetId: string,
  ): ModelPresetAvailability {
    const preset = this.resolveStaticForNode(nodeId, presetId);
    return this.resolveAvailability(nodeId, preset, this.usageSummary.getSummary());
  }

  chooseUsablePreset(nodeId: string, candidateIds: readonly string[]): string {
    const advertised = this.listForNode(nodeId) ?? [];
    const numbered = (id: string) => advertised.find((preset) => preset.id === id)?.alias_of ?? id;
    return chooseUsablePresetId(
      candidateIds.map(numbered),
      advertised,
      MODEL_PRESET_WEEKLY_HEADROOM_FLOOR_PERCENT,
    );
  }

  private resolveAvailability(
    nodeId: string,
    preset: StaticModelPreset,
    summary: UsageSummarySnapshot,
  ): ModelPresetAvailability {
    const provider = preset.usage_provider;
    if (provider === "claude" && this.isCustomEndpoint(preset.id)) {
      return resolvePresetAvailability(nodeId, { ...preset, usage_provider: null }, summary, this.now());
    }
    if (provider && this.usageSummary.isAuthRequired?.(nodeId, provider)) {
      return resolvePresetAvailability(nodeId, { ...preset, reason: "not_authenticated" }, summary, this.now());
    }
    const node = this.registry.getConnectedNode(nodeId);
    const supportsPool = supportsClaudeAccountPool(node?.capabilities);
    const nodeUsage = summary.nodes.find((node) => node.nodeId === nodeId);
    const providerUsage = provider === null ? null : nodeUsage?.providers[provider] ?? null;
    if (provider === "claude" && supportsPool && providerUsage?.mode === "pool") {
      const accounts = this.usageSummary.getClaudePoolAccountsForAvailability(
        nodeId,
        providerUsage.accounts ?? [],
      );
      const scopes = ["all", ...presetPoolScope(preset.usage_model_id ?? preset.model, accounts, providerUsage.scoped_pools).keys];
      const poolRejections = accounts.flatMap((account) => [
        ...(account.peer_blocks ?? []).map((block) => ({
          accountId: account.id,
          scope: block.scope,
          rejection: { rejectedUntil: block.until, rateLimitType: null },
        })),
        ...scopes.flatMap((scope) => {
          const rejection = this.usageSummary.getLimitRejection(nodeId, "claude", account.id, scope);
          return rejection === null ? [] : [{ accountId: account.id, scope, rejection }];
        }),
      ]);
      return resolvePresetAvailability(
        nodeId,
        preset,
        summary,
        this.now(),
        null,
        poolRejections,
        accounts,
        supportsPool,
      );
    }
    return resolvePresetAvailability(
      nodeId,
      preset,
      summary,
      this.now(),
      provider === null ? null : this.usageSummary.getLimitRejection(nodeId, provider),
      [],
      undefined,
      supportsPool,
    );
  }

  requireAvailable(
    nodeId: string,
    presetId: string,
    options?: { allowLimitRejected?: boolean },
  ): ModelPresetAvailability {
    const availability = this.resolveForNode(nodeId, presetId);
    if (availability.available || (
      options?.allowLimitRejected === true && availability.reason === "limit_rejected"
    )) return availability;
    const message = availability.reason === "limit_rejected"
      ? `Model preset '${presetId}' is unavailable on node ${nodeId}: ${availability.reason_label} (resets_at: ${availability.resets_at})`
      : `Model preset '${presetId}' is unavailable on node ${nodeId}: ${
          availability.reason_label ?? availability.reason ?? "unavailable"
        }`;
    throw new ModelPresetAvailabilityError(
      "MODEL_PRESET_UNAVAILABLE",
      message,
      { presetId, nodeId, availability },
    );
  }
}

export function resolvePresetAvailability(
  nodeId: string,
  preset: StaticModelPreset,
  summary: UsageSummarySnapshot,
  now: Date,
  rejection: ProviderLimitRejection | null = null,
  poolRejections: readonly PoolAccountRejection[] = [],
  poolAccounts?: readonly UsageSummaryClaudeAccount[],
  useClaudePool = true,
): ModelPresetAvailability {
  const nodeUsage = summary.nodes.find((node) => node.nodeId === nodeId);
  const provider = preset.usage_provider === null
    ? null
    : nodeUsage?.providers[preset.usage_provider] ?? null;
  const usageStale = nodeUsage === undefined || provider === null || provider.stale;
  const nowEpochSeconds = now.getTime() / 1_000;
  const weeklyHeadroom = preset.usage_provider === null
    ? null
    : resolveWeeklyHeadroom(
        provider,
        provider?.quotas.filter((quota) =>
          normalizedQuotaWindow(quota.window) === "7일"
          && isQuotaApplicable(preset, quota),
        ) ?? [],
        usageStale,
        now,
        usageStale
          ? null
          : blockingQuota(provider?.quotas.filter((quota) =>
              normalizedQuotaWindow(quota.window) !== "7일"
              && isQuotaExhausted(preset, quota, nowEpochSeconds),
            )[0] ?? null),
      );
  const base = { ...publicPreset(preset), weekly_headroom: weeklyHeadroom };
  if (preset.reason === "not_authenticated") {
    return {
      ...base,
      available: false,
      reason: "not_authenticated",
      reason_label: "미인증",
      resets_at: null,
      usage_warning: false,
    };
  }
  if (!preset.available || preset.reason === "env_unresolved") {
    return {
      ...base,
      available: false,
      reason: "env_unresolved",
      reason_label: "키 미설정",
      resets_at: null,
      usage_warning: false,
    };
  }
  if (preset.usage_provider === null) return availablePreset(base, false);

  if (preset.usage_provider === "claude" && useClaudePool && provider?.mode === "pool") {
    const accounts = poolAccounts ?? provider.accounts ?? [];
    const scope = presetPoolScope(preset.usage_model_id ?? preset.model, accounts, provider.scoped_pools);
    const pool = presetPool(provider, scope);
    return {
      ...resolveClaudePoolAvailability(
        base,
        scope,
        usageStale,
        accounts,
        pool,
        poolRejections,
        now,
      ),
      account_pool: buildAccountPool(accounts, pool, poolRejections, scope, now),
    };
  }

  const freshProvider = !usageStale ? provider : null;
  if (freshProvider?.unavailable || freshProvider?.status === "not_configured") {
    return {
      ...base,
      available: false,
      reason: "not_authenticated",
      reason_label: "미인증",
      resets_at: null,
      usage_warning: false,
    };
  }

  if (
    rejection !== null
    && rejection.rejectedUntil !== null
    && Date.parse(rejection.rejectedUntil) > now.getTime()
  ) {
    return {
      ...base,
      available: false,
      ...limitRejectionReason(rejection.rateLimitType),
      resets_at: rejection.rejectedUntil,
      usage_warning: false,
    };
  }

  if (usageStale) {
    return availablePreset(base, true);
  }
  if (provider.status === "error") {
    return availablePreset(base, true);
  }

  const exhausted = provider.quotas.find((quota) =>
    isQuotaExhausted(preset, quota, nowEpochSeconds),
  );
  if (!exhausted) return availablePreset(base, false);
  return {
    ...base,
    available: preset.usage_provider !== "opencode_go",
    reason: "quota_exhausted",
    reason_label: quotaReasonLabel(exhausted),
    reason_window: quotaWindow(exhausted.window),
    quota_label: exhausted.label.trim() || null,
    resets_at:
      exhausted.resetAt === null
        ? null
        : new Date(exhausted.resetAt * 1_000).toISOString(),
    usage_warning: false,
  };
}

function publicPreset(
  preset: StaticModelPreset,
): Pick<
  ModelPresetAvailability,
  "id" | "label" | "alias_of" | "backend" | "usage_provider" | "supported_efforts" | "default_effort"
> {
  return {
    id: preset.id,
    label: preset.label,
    ...(preset.alias_of ? { alias_of: preset.alias_of } : {}),
    backend: preset.backend,
    ...(preset.usage_provider !== preset.backend ? { usage_provider: preset.usage_provider } : {}),
    ...(preset.supported_efforts
      ? { supported_efforts: preset.supported_efforts }
      : {}),
    ...(preset.default_effort ? { default_effort: preset.default_effort } : {}),
  };
}

function isEffortList(value: unknown): value is string[] {
  return Array.isArray(value)
    && value.length > 0
    && value.every((entry) => typeof entry === "string" && entry.length > 0);
}

function availablePreset(
  preset: Pick<
    ModelPresetAvailability,
    | "id"
    | "label"
    | "alias_of"
    | "backend"
    | "supported_efforts"
    | "default_effort"
    | "weekly_headroom"
  >,
  usageWarning: boolean,
): ModelPresetAvailability {
  return {
    ...preset,
    available: true,
    reason: null,
    reason_label: null,
    resets_at: null,
    usage_warning: usageWarning,
  };
}

function staticPresets(node: NodeConnectionSnapshot): StaticModelPreset[] {
  return (node.modelPresets ?? []).flatMap((value) => {
    const parsed = parseStaticPreset(value);
    return parsed ? [parsed] : [];
  });
}

export function parseStaticPreset(value: unknown): StaticModelPreset | undefined {
  if (!isRecord(value)) return undefined;
  if (
    typeof value.id !== "string"
    || typeof value.label !== "string"
    || !isBackend(value.backend)
    || typeof value.available !== "boolean"
    || !isUsageProvider(value.usage_provider)
  ) {
    return undefined;
  }
  if (
    value.reason !== undefined
    && value.reason !== "env_unresolved"
    && value.reason !== "not_authenticated"
  ) {
    return undefined;
  }
  return {
    id: value.id,
    label: value.label,
    ...(typeof value.alias_of === "string" && value.alias_of.length > 0 ? { alias_of: value.alias_of } : {}),
    ...(isEffortList(value.supported_efforts)
      ? { supported_efforts: value.supported_efforts }
      : {}),
    ...(typeof value.default_effort === "string"
      ? { default_effort: value.default_effort }
      : {}),
    backend: value.backend,
    ...(typeof value.model === "string" ? { model: value.model } : {}),
    available: value.available,
    ...(value.reason === "env_unresolved" || value.reason === "not_authenticated"
      ? { reason: value.reason }
      : {}),
    usage_provider: value.usage_provider,
    ...(typeof value.usage_model_id === "string"
      ? { usage_model_id: value.usage_model_id }
      : {}),
  };
}

function isQuotaApplicable(
  preset: StaticModelPreset,
  quota: UsageSummaryQuota,
): boolean {
  if (quota.model === null) return true;
  if (!preset.usage_model_id) return false;
  return modelIdentityMatches(
    normalizeModelIdentity(preset.usage_model_id),
    normalizeModelIdentity(quota.model),
  );
}

function isQuotaExhausted(
  preset: StaticModelPreset,
  quota: UsageSummaryQuota,
  nowEpochSeconds: number,
): boolean {
  return quota.remainingPercent !== null
    && quota.remainingPercent <= 0
    && isQuotaApplicable(preset, quota)
    && !(quota.resetAt !== null && quota.resetAt < nowEpochSeconds);
}

function blockingQuota(quota: UsageSummaryQuota | null): WeeklyHeadroomBlockingQuota | null {
  if (quota === null) return null;
  return {
    label: quotaReasonLabel(quota),
    resets_at: quota.resetAt === null ? null : new Date(quota.resetAt * 1_000).toISOString(),
  };
}

function quotaReasonLabel(quota: UsageSummaryQuota): string {
  const label = quota.label.trim() || quota.window || "모델";
  const windowLabel = normalizedQuotaWindow(quota.window);
  if (windowLabel && !hasWindowLabel(label)) {
    return `${windowLabel} (${label}) 사용량 제한`;
  }
  return `${label} 사용량 제한`;
}

function normalizedQuotaWindow(window: string | null): string | null {
  const kind = quotaWindow(window);
  return kind === "five_hour" ? "5시간" : kind === "seven_day" ? "7일" : null;
}

function quotaWindow(window: string | null): "five_hour" | "seven_day" | null {
  switch (window?.trim().toLowerCase()) {
    case "5h":
      return "five_hour";
    case "7d":
    case "168h":
      return "seven_day";
    default:
      return null;
  }
}

function hasWindowLabel(label: string): boolean {
  return label.includes("5시간") || label.includes("7일");
}

function isBackend(
  value: unknown,
): value is StaticModelPreset["backend"] {
  return typeof value === "string"
    && (MODEL_BACKENDS as readonly string[]).includes(value);
}

function isUsageProvider(
  value: unknown,
): value is StaticModelPreset["usage_provider"] {
  return value === "claude" || value === "codex" || value === "antigravity"
    || value === "opencode_go" || value === null;
}
