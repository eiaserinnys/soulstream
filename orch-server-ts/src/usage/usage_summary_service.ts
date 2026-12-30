import { asRecord } from "@soulstream/wire-schema/json-record";
import {
  computeCentralPoolSummary, computeCentralScopedPools, normalizePoolAccount, runtimePoolBlocks,
} from "../claude_central/usage_projection.js";
import { ProviderAuthGate } from "./provider_auth_gate.js";
import { reportedCodexIdentity } from "../session/backend_permission.js";
import type {
  NodeCommandResponse,
  RequestResponseNodeCommandPayload,
} from "../node/pending_commands.js";
import type {
  NodeCommandRegistryPort,
  NodeConnectionSnapshot,
} from "../node/registry_types.js";
import type { SessionCommandTransportBridge } from "../session/session_command_transport.js";
import { supportsAgentLogin, supportsClaudeAccountPool } from "../node/registry_helpers.js";
import {
  getProviderLimitRejection,
  getPoolAccountRejections,
  observeProviderExecution,
  reconcileProviderLimitRejection,
  type ProviderExecutionEvent,
  type ProviderLimitProvider,
  type ProviderLimitRejection,
} from "./provider_limit_rejection.js";
import {
  NOT_CONFIGURED_PROVIDER_LIMITS,
  parseProviderLimits,
  parseProviderUsageSnapshot,
  type ProviderLimits,
  type ProviderUsageSnapshot,
  type UsageSummaryClaudeAccount,
  type UsageSummaryClaudeAccountPool,
} from "./provider_usage_wire.js";
import {
  mergeClaudePoolObservations,
  type ClaudePoolAvailabilityAccount,
} from "./claude_account_pool_observation.js";
import { providerRequestKey, resolveProviderOwners } from "./usage_summary_account_groups.js";
import { errorMessageOf } from "../turn-summary/error_chain.js";
import { anyStringOrEmpty } from "../http/input_helpers.js";

export const USAGE_SUMMARY_NODE_TIMEOUT_MS = 46_000;

export const USAGE_SUMMARY_PROVIDER_NAMES = ["claude", "codex", "antigravity", "opencode_go"] as const;

export type UsageSummaryProviderName = (typeof USAGE_SUMMARY_PROVIDER_NAMES)[number];

export type UsageSummarySharedAccountGroup = {
  readonly provider: UsageSummaryProviderName;
  readonly nodeIds: readonly string[];
};

export type UsageSummaryQuota = {
  readonly id: string;
  readonly label: string;
  readonly window: string | null;
  readonly model: string | null;
  readonly remainingPercent: number | null;
  readonly usedPercent?: number | null;
  readonly unit?: string | null;
  readonly used?: number | null;
  readonly remaining?: number | null;
  readonly limit?: number | null;
  readonly resetAt: number | null;
  readonly source?: string | null;
  readonly purpose?: "execution" | "code_review" | "other";
};

export type UsageSummaryProvider = {
  readonly unavailable?: true;
  readonly authRequired?: boolean;
  readonly limitRejectedUntil?: string | null;
  readonly can_use?: boolean;
  readonly can_manage?: boolean;
  readonly status: "auto" | "not_configured" | "error";
  readonly mode?: "legacy" | "pool";
  readonly accounts?: readonly UsageSummaryClaudeAccount[];
  readonly pool?: UsageSummaryClaudeAccountPool | null;
  readonly scoped_pools?: Readonly<Record<string, UsageSummaryClaudeAccountPool>>;
  /** codex와 antigravity에만 채운다. 그 노드가 agent_login_v1을 알렸는지다. */
  readonly login_supported?: boolean;
  readonly source?: string | null;
  readonly sourceKind?: "remote" | "rollout" | "unknown";
  readonly observedAt?: string | null;
  readonly planType?: string | null;
  readonly weeklyRemainingPercent: number | null;
  readonly weeklyResetAt: number | null;
  readonly shortRemainingPercent: number | null;
  readonly shortResetAt: number | null;
  readonly quotas: readonly UsageSummaryQuota[];
  readonly stale: boolean;
  readonly fetchedAt: string | null;
};

export type UsageSummaryNode = {
  readonly nodeId: string;
  readonly fetchedAt: string | null;
  readonly stale: boolean;
  readonly staleSince: string | null;
  readonly providers: Readonly<Record<UsageSummaryProviderName, UsageSummaryProvider | null>>;
};

export type UsageSummarySnapshot = {
  readonly generatedAt: string;
  readonly collectedAt: string | null;
  readonly nodes: readonly UsageSummaryNode[];
};

export type UsageSummaryRegistry = NodeCommandRegistryPort & {
  readonly listConnectedNodes: () => readonly NodeConnectionSnapshot[];
  readonly isAntigravityEnabled?: () => boolean;
};

export type UsageSummaryBridge = Pick<SessionCommandTransportBridge, "sendPendingCommand">;

export type UsageSummaryServiceOptions = {
  readonly registry: UsageSummaryRegistry;
  readonly bridge: UsageSummaryBridge;
  readonly pollIntervalMs: number;
  readonly sharedAccountGroups: readonly UsageSummarySharedAccountGroup[];
  readonly nodeTimeoutMs?: number;
  /**
   * How long a provider's last successful sample stays fresh. Defaults to
   * two missed polls plus the command timeout, so one failed cycle is forgiven.
   */
  readonly staleAfterMs?: number;
  readonly now?: () => Date;
  readonly onWarning?: (message: string, error?: unknown) => void;
  /** Called after collection is committed; reuse this poller to wake policy admission. */
  readonly onCollected?: (snapshot: UsageSummarySnapshot) => void;
};

type ProviderUsageCommandPayload = RequestResponseNodeCommandPayload<"provider_usage_get">;

type ProviderUsageCommandResponse = NodeCommandResponse & {
  readonly codexIdentity?: unknown;
  readonly success?: unknown;
  readonly data?: unknown;
  readonly error?: unknown;
};

type MutableNodeState = {
  readonly nodeId: string;
  readonly firstSeenAt: string;
  snapshot: ProviderUsageSnapshot | null;
  providerFetchedAt: Partial<Record<UsageSummaryProviderName, string>>;
  disconnectedSince: string | null;
};


export class UsageSummaryService {
  private readonly codexIdentities = new Map<string, { connectionId: string; value: string }>();

  readonly codexIdentity = async (nodeId: string) => {
    const node = this.registry.getConnectedNode(nodeId);
    const report = this.codexIdentities.get(nodeId);
    return node && report && node.connectionId === report.connectionId ? report.value : "unknown";
  };

  private readonly registry: UsageSummaryRegistry;
  private readonly bridge: UsageSummaryBridge;
  private readonly pollIntervalMs: number;
  private readonly sharedAccountGroups: readonly UsageSummarySharedAccountGroup[];
  private readonly nodeTimeoutMs: number;
  private readonly staleAfterMs: number;
  private readonly now: () => Date;
  private readonly onCollected: UsageSummaryServiceOptions["onCollected"];
  private readonly onWarning: (message: string, error?: unknown) => void;
  private readonly nodes = new Map<string, MutableNodeState>();
  private readonly providerLimitRejections = new Map<string, ProviderLimitRejection>();
  private readonly snapshotListeners = new Set<(snapshot: UsageSummarySnapshot) => void>();
  private collectedAt: string | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private activeCollection: Promise<void> | undefined;

  constructor(options: UsageSummaryServiceOptions) {
    assertPositiveInteger(options.pollIntervalMs, "pollIntervalMs");
    const nodeTimeoutMs = options.nodeTimeoutMs ?? USAGE_SUMMARY_NODE_TIMEOUT_MS;
    assertPositiveInteger(nodeTimeoutMs, "nodeTimeoutMs");
    const staleAfterMs = options.staleAfterMs ?? (2 * options.pollIntervalMs + nodeTimeoutMs);
    assertPositiveInteger(staleAfterMs, "staleAfterMs");
    this.registry = options.registry;
    this.bridge = options.bridge;
    this.pollIntervalMs = options.pollIntervalMs;
    this.sharedAccountGroups = options.sharedAccountGroups;
    this.nodeTimeoutMs = nodeTimeoutMs;
    this.staleAfterMs = staleAfterMs;
    this.now = options.now ?? (() => new Date());
    this.onCollected = options.onCollected;
    this.onWarning = options.onWarning ?? (() => undefined);
  }

  start(): void {
    if (this.timer !== undefined) return;
    void this.collectOnce().catch((error) => {
      this.onWarning("Usage summary collection failed", error);
    });
    this.timer = setInterval(() => {
      void this.collectOnce().catch((error) => {
        this.onWarning("Usage summary collection failed", error);
      });
    }, this.pollIntervalMs);
  }

  async stop(): Promise<void> {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    await this.activeCollection;
  }

  async collectOnce(): Promise<void> {
    if (this.activeCollection !== undefined) return this.activeCollection;
    const collection = this.runCollection();
    this.activeCollection = collection;
    try {
      await collection;
    } finally {
      if (this.activeCollection === collection) this.activeCollection = undefined;
    }
  }

  getSummary(): UsageSummarySnapshot {
    return {
      generatedAt: this.now().toISOString(),
      collectedAt: this.collectedAt,
      nodes: [...this.nodes.values()]
        .sort((left, right) => left.nodeId.localeCompare(right.nodeId))
        .map((state) => this.summarizeNode(state)),
    };
  }

  subscribe(listener: (snapshot: UsageSummarySnapshot) => void): () => void {
    this.snapshotListeners.add(listener);
    return () => this.snapshotListeners.delete(listener);
  }

  async refreshNode(nodeId: string): Promise<UsageSummarySnapshot> {
    const now = this.now().toISOString();
    const state = this.nodes.get(nodeId) ?? {
      nodeId,
      firstSeenAt: now,
      snapshot: null,
      providerFetchedAt: {},
      disconnectedSince: null,
    };
    this.nodes.set(nodeId, state);
    try {
      if (this.activeCollection !== undefined) await this.activeCollection;
      const node = this.registry.getConnectedNode(nodeId);
      if (node === undefined) {
        state.disconnectedSince ??= this.now().toISOString();
        throw new Error(`Node is not connected: ${nodeId}`);
      }

      const requestedAt = this.auth.revision;
      const previous = state.snapshot;
      let snapshot: ProviderUsageSnapshot;
      let fetchedAt: string;
      let fetchedCodex: ProviderLimits;
      if (previous === null) {
        snapshot = this.antigravityEnabled()
          ? await this.fetchNodeSnapshot(nodeId)
          : await this.fetchSnapshotWithoutAntigravity(node);
        fetchedAt = this.now().toISOString();
        fetchedCodex = snapshot.providers.codex;
        for (const provider of USAGE_SUMMARY_PROVIDER_NAMES) {
          const value = snapshot.providers[provider];
          this.auth.sample(nodeId, provider, value, requestedAt);
          if (value.status !== "error" || value.unavailable) {
            state.providerFetchedAt[provider] = fetchedAt;
          }
        }
      } else {
        const [claude, codex, antigravity] = await Promise.all([
          this.fetchNodeProvider(nodeId, "claude"),
          this.fetchNodeProvider(nodeId, "codex"),
          node.supportedBackends.includes("antigravity")
            ? this.fetchNodeProvider(nodeId, "antigravity")
            : Promise.resolve(previous.providers.antigravity),
        ]);
        fetchedAt = this.now().toISOString();
        fetchedCodex = codex;
        const fresh = { claude, codex, antigravity };
        const providers = { ...previous.providers };
        for (const provider of ["claude", "codex", "antigravity"] as const) {
          const value = fresh[provider];
          this.auth.sample(nodeId, provider, value, requestedAt);
          if (value.status === "error" && !value.unavailable && previous.providers[provider].status === "auto") continue;
          providers[provider] = value;
          if (value.status !== "error" || value.unavailable) state.providerFetchedAt[provider] = fetchedAt;
        }
        snapshot = {
          providers,
        };
      }
      state.snapshot = snapshot;
      this.reconcileCodexRejection(nodeId, fetchedCodex, fetchedAt);
      state.disconnectedSince = null;
      this.collectedAt = fetchedAt;
      this.notifyCollected();
      return this.getSummary();
    } catch (error) {
      this.collectedAt = this.now().toISOString();
      this.notifyCollected();
      throw error;
    }
  }

  private readonly auth = new ProviderAuthGate();

  isAuthRequired(node: string, provider: string): boolean {
    return this.auth.isClosed(node, provider)
      && !(provider === "claude" && supportsClaudeAccountPool(this.registry.getConnectedNode(node)?.capabilities));
  }

  signedIn(node: string, provider: string): void {
    const wasRequired = this.isAuthRequired(node, provider);
    this.auth.signedIn(node, provider);
    if (wasRequired) this.notifyCollected();
  }

  observeProviderExecution(input: ProviderExecutionEvent): void {
    const provider = asRecord(input.payload)?.usage_provider;
    const wasRequired = typeof provider === "string" && this.isAuthRequired(input.nodeId, provider);
    const poolNode = supportsClaudeAccountPool(this.registry.getConnectedNode(input.nodeId)?.capabilities);
    const reopened = this.auth.observe(input, poolNode);
    const limitChanged = observeProviderExecution({
      memory: this.providerLimitRejections,
      sharedAccountGroups: this.sharedAccountGroups,
      event: input,
      now: this.now(),
      poolNode,
    });
    const authChanged = typeof provider === "string"
      && wasRequired !== this.isAuthRequired(input.nodeId, provider);
    if (authChanged || limitChanged) this.notifyCollected();
    if (reopened) void this.refreshNode(input.nodeId).catch(error => this.onWarning(String(error)));
  }

  getLimitRejection(
    nodeId: string,
    provider: ProviderLimitProvider,
    accountId?: string,
    scope?: string,
  ): ProviderLimitRejection | null {
    return getProviderLimitRejection({
      memory: this.providerLimitRejections,
      sharedAccountGroups: this.sharedAccountGroups,
      nodeId,
      provider,
      accountId,
      scope,
      poolNode: supportsClaudeAccountPool(
        this.registry.getConnectedNode(nodeId)?.capabilities,
      ),
      now: this.now(),
    });
  }

  getClaudePoolAccountsForAvailability(
    nodeId: string,
    accounts: readonly UsageSummaryClaudeAccount[],
  ): readonly ClaudePoolAvailabilityAccount[] {
    if (!supportsClaudeAccountPool(this.registry.getConnectedNode(nodeId)?.capabilities)) return accounts;
    const peerAccounts: Array<readonly UsageSummaryClaudeAccount[]> = [];
    const includedNodeIds = new Set<string>([nodeId]);

    const group = this.sharedAccountGroups.find((candidate) =>
      candidate.provider === "claude" && candidate.nodeIds.includes(nodeId));
    if (group !== undefined) {
      for (const memberNodeId of group.nodeIds) {
        if (memberNodeId === nodeId) continue;
        const member = this.registry.getConnectedNode(memberNodeId);
        if (!supportsClaudeAccountPool(member?.capabilities)) continue;
        const provider = this.nodes.get(memberNodeId)?.snapshot?.providers.claude;
        if (provider?.mode === "pool" && provider.accounts !== undefined) {
          peerAccounts.push(provider.accounts);
          includedNodeIds.add(memberNodeId);
        }
      }
    }

    // 중앙 풀 계정(source === "central")은 공유 계정 그룹 설정과 상관없이
    // 모든 노드에 걸쳐 계정 id로 하나로 합친다.
    for (const peer of this.registry.listConnectedNodes()) {
      if (includedNodeIds.has(peer.nodeId)) continue;
      if (!supportsClaudeAccountPool(peer.capabilities)) continue;
      const provider = this.nodes.get(peer.nodeId)?.snapshot?.providers.claude;
      if (provider?.mode !== "pool" || provider.accounts === undefined) continue;
      const central = provider.accounts.filter((account) => account.source === "central");
      if (central.length > 0) peerAccounts.push(central);
    }

    if (peerAccounts.length === 0) return accounts;
    return mergeClaudePoolObservations(accounts, peerAccounts);
  }

  private async runCollection(): Promise<void> {
    const cycleStartedAt = this.now().toISOString();
    const connectedNodes = this.registry.listConnectedNodes();
    const connectedIds = new Set(connectedNodes.map((node) => node.nodeId));

    for (const state of this.nodes.values()) {
      if (!connectedIds.has(state.nodeId)) {
        state.disconnectedSince ??= cycleStartedAt;
      }
    }

    for (const node of connectedNodes) {
      const state = this.nodes.get(node.nodeId) ?? {
        nodeId: node.nodeId,
        firstSeenAt: cycleStartedAt,
        snapshot: null,
        providerFetchedAt: {},
        disconnectedSince: null,
      };
      state.disconnectedSince = null;
      this.nodes.set(node.nodeId, state);
    }

    const requestedAt = this.auth.revision;
    const providerOwners = resolveProviderOwners(connectedNodes, this.sharedAccountGroups, (node, provider) =>
      this.isAuthRequired(node, provider)
      || this.nodes.get(node)?.snapshot?.providers[provider as UsageSummaryProviderName].unavailable === true);
    const providerRequests = this.createProviderRequests(
      connectedNodes,
      providerOwners,
    );

    await Promise.all(connectedNodes.map(async (node) => {
      const state = this.nodes.get(node.nodeId);
      if (state === undefined) throw new Error(`Missing usage state for node ${node.nodeId}`);
      const requiredProvider = (provider: UsageSummaryProviderName): Promise<ProviderLimits> => {
        const ownerId = providerOwners.get(providerRequestKey(node.nodeId, provider))
          ?? node.nodeId;
        const request = providerRequests.get(providerRequestKey(ownerId, provider));
        if (request === undefined) {
          throw new Error(`Missing ${provider} usage request for node ${node.nodeId}`);
        }
        return request.then(value => {
          if (ownerId === node.nodeId) {
            this.auth.sample(node.nodeId, provider, value, requestedAt);
            return value;
          }
          // An owner can lose its sign-in during this very collection.
          if (value.unavailable || this.isAuthRequired(ownerId, provider)) {
            const revision = this.auth.revision;
            return this.fetchNodeProvider(node.nodeId, provider).then(own => {
              this.auth.sample(node.nodeId, provider, own, revision);
              return own;
            });
          }
          const { credentialFingerprint: _private, ...shared } = value;
          return shared;
        });
      };
      const results = await Promise.allSettled(USAGE_SUMMARY_PROVIDER_NAMES.map((provider) =>
        Promise.resolve().then(() => requiredProvider(provider)),
      ));
      const fresh = new Map<UsageSummaryProviderName, ProviderLimits>();
      const failedValues = new Map<UsageSummaryProviderName, ProviderLimits>();
      const failedProviders: string[] = [];
      let firstError: unknown;
      results.forEach((result, index) => {
        const provider = USAGE_SUMMARY_PROVIDER_NAMES[index];
        if (provider === undefined) return;
        // A fulfilled command can still carry a provider-level failure when the
        // node caught a timeout or fetch error. Treat it as a failed sample so
        // one bad cycle keeps the previous value instead of replacing it.
        if (result.status === "fulfilled" && (result.value.status !== "error" || result.value.unavailable)) {
          fresh.set(provider, result.value);
          state.providerFetchedAt[provider] = cycleStartedAt;
          return;
        }
        if (result.status === "fulfilled") {
          failedValues.set(provider, result.value);
          failedProviders.push(`${provider}: status error`);
          return;
        }
        failedProviders.push(provider);
        if (firstError === undefined) firstError = result.reason;
      });
      const providerLimits = (provider: UsageSummaryProviderName): ProviderLimits =>
        fresh.get(provider)
        ?? (state.snapshot?.providers[provider].status === "auto" ? state.snapshot.providers[provider] : undefined)
        ?? failedValues.get(provider)
        ?? { ...NOT_CONFIGURED_PROVIDER_LIMITS, status: "error" };
      const snapshot: ProviderUsageSnapshot = {
        providers: {
          claude: providerLimits("claude"),
          codex: providerLimits("codex"),
          antigravity: providerLimits("antigravity"),
          opencode_go: providerLimits("opencode_go"),
        },
      };
      state.snapshot = snapshot;
      this.reconcileCodexRejection(node.nodeId, fresh.get("codex"), cycleStartedAt);
      if (failedProviders.length > 0) {
        const reasons = failedProviders.join(", ");
        this.onWarning(
          firstError === undefined
            ? `Usage summary collection failed for node ${node.nodeId} (${reasons})`
            : `Usage summary collection failed for node ${node.nodeId} (${reasons}): ${errorMessageOf(firstError)}`,
          firstError,
        );
      }
    }));
    this.collectedAt = this.now().toISOString();
    this.notifyCollected();
  }

  private reconcileCodexRejection(
    nodeId: string,
    codex: ProviderLimits | undefined,
    fetchedAt: string,
  ): void {
    if (codex === undefined || codex.status === "error") return;
    reconcileProviderLimitRejection({
      memory: this.providerLimitRejections,
      sharedAccountGroups: this.sharedAccountGroups,
      nodeId,
      provider: "codex",
      snapshot: { quotas: codex.quotas, observedAt: codex.observedAt ?? fetchedAt },
      now: this.now(),
    });
  }

  private notifyCollected(): void {
    const summary = this.getSummary();
    try {
      this.onCollected?.(summary);
    } catch (error) {
      this.onWarning("Usage collection listener failed", error);
    }
    for (const listener of this.snapshotListeners) {
      try {
        listener(summary);
      } catch (error) {
        this.onWarning("Usage summary subscriber failed", error);
      }
    }
  }

  private summarizeNode(state: MutableNodeState): UsageSummaryNode {
    const node = this.registry.getConnectedNode(state.nodeId);
    const now = this.now();
    const summary = summarizeNode(state, this.staleAfterMs, now);
    const providers = { ...summary.providers };
    for (const provider of USAGE_SUMMARY_PROVIDER_NAMES) {
      const usage = providers[provider];
      const authRequired = this.isAuthRequired(state.nodeId, provider);
      const limitRejectedUntil = this.getLimitRejection(state.nodeId, provider)?.rejectedUntil ?? null;
      if (authRequired || limitRejectedUntil !== null) {
        providers[provider] = {
          ...(usage ?? summarizeProvider(NOT_CONFIGURED_PROVIDER_LIMITS, null, true)),
          ...(authRequired ? { authRequired } : {}),
          ...(limitRejectedUntil !== null ? { limitRejectedUntil } : {}),
        };
      }
    }
    const claude = providers.claude;
    if (claude?.mode === "pool" && supportsClaudeAccountPool(node?.capabilities)) {
      const accounts = (claude.accounts ?? []).map(account => {
        const rejections = getPoolAccountRejections(this.providerLimitRejections, account.id, now);
        if (rejections.size === 0) return account;
        return { ...account, [runtimePoolBlocks]: new Map(
          [...rejections].map(([scope, rejection]) => [scope, rejection.rejectedUntil]),
        ) };
      });
      if (accounts.some(account => account[runtimePoolBlocks] !== undefined)) {
        const rows = accounts.map(normalizePoolAccount);
        providers.claude = {
          ...claude, accounts,
          pool: computeCentralPoolSummary(rows, "all", now.getTime()),
          scoped_pools: computeCentralScopedPools(rows, now.getTime()),
        };
      }
    }
    const visible = withLoginSupport({ ...summary, providers }, supportsAgentLogin(node?.capabilities), this.antigravityEnabled());
    if (node === undefined || supportsClaudeAccountPool(node.capabilities) || providers.claude === null) return visible;

    const {
      mode: _mode,
      accounts: _accounts,
      pool: _pool,
      scoped_pools: _scopedPools,
      ...legacyClaude
    } = providers.claude;
    return {
      ...visible,
      providers: { ...visible.providers, claude: legacyClaude },
    };
  }

  private createProviderRequests(
    connectedNodes: readonly NodeConnectionSnapshot[],
    providerOwners: ReadonlyMap<string, string>,
  ): Map<string, Promise<ProviderLimits>> {
    const requests = new Map<string, Promise<ProviderLimits>>();
    for (const node of connectedNodes) {
      const supportsAntigravity = node.supportedBackends.includes("antigravity");
      if (!supportsAntigravity) {
        requests.set(providerRequestKey(node.nodeId, "antigravity"), Promise.resolve(NOT_CONFIGURED_PROVIDER_LIMITS));
      }
      // Go usage is requested only where the node advertises the preset; other
      // nodes stay not_configured without a command, like Antigravity above.
      const advertisesOpencodeGo = advertisesOpencodeGoUsage(node);
      if (!advertisesOpencodeGo) {
        requests.set(providerRequestKey(node.nodeId, "opencode_go"), Promise.resolve(NOT_CONFIGURED_PROVIDER_LIMITS));
      }
      const requestableProviders = USAGE_SUMMARY_PROVIDER_NAMES.filter((provider) =>
        (provider !== "antigravity" || supportsAntigravity) &&
        (provider !== "opencode_go" || advertisesOpencodeGo),
      );
      const ownedProviders = requestableProviders.filter((provider) =>
        (providerOwners.get(providerRequestKey(node.nodeId, provider)) ?? node.nodeId)
          === node.nodeId,
      );
      // A single full-snapshot command replaces the per-provider ones only when
      // the node serves every usage source it can offer, exactly as before: a
      // node without the Antigravity backend keeps per-provider commands.
      if (supportsAntigravity && ownedProviders.length === requestableProviders.length) {
        const snapshot = this.fetchNodeSnapshot(node.nodeId);
        for (const provider of requestableProviders) {
          requests.set(
            providerRequestKey(node.nodeId, provider),
            snapshot.then((result) => result.providers[provider]),
          );
        }
        continue;
      }
      for (const provider of ownedProviders) {
        requests.set(
          providerRequestKey(node.nodeId, provider),
          this.fetchNodeProvider(node.nodeId, provider),
        );
      }
    }
    return requests;
  }

  private antigravityEnabled(): boolean {
    return this.registry.isAntigravityEnabled?.() !== false;
  }

  /** The node-side full snapshot would probe Antigravity, so ask for the other providers one by one. */
  private async fetchSnapshotWithoutAntigravity(node: NodeConnectionSnapshot): Promise<ProviderUsageSnapshot> {
    const [claude, codex, opencodeGo] = await Promise.all([
      this.fetchNodeProvider(node.nodeId, "claude"),
      this.fetchNodeProvider(node.nodeId, "codex"),
      advertisesOpencodeGoUsage(node)
        ? this.fetchNodeProvider(node.nodeId, "opencode_go")
        : Promise.resolve(NOT_CONFIGURED_PROVIDER_LIMITS),
    ]);
    return { providers: { claude, codex, antigravity: NOT_CONFIGURED_PROVIDER_LIMITS, opencode_go: opencodeGo } };
  }

  private async fetchNodeSnapshot(nodeId: string): Promise<ProviderUsageSnapshot> {
    const response = await this.sendProviderUsageCommand(nodeId);
    return parseProviderUsageSnapshot(response.data);
  }

  private async fetchNodeProvider(
    nodeId: string,
    provider: UsageSummaryProviderName,
  ): Promise<ProviderLimits> {
    const response = await this.sendProviderUsageCommand(nodeId, provider);
    return parseProviderLimits(response.data, provider);
  }

  private async sendProviderUsageCommand(
    nodeId: string,
    provider?: UsageSummaryProviderName,
  ): Promise<ProviderUsageCommandResponse> {
    const node = this.registry.getConnectedNode(nodeId);
    if (node === undefined) throw new Error(`Node is not connected: ${nodeId}`);
    const command = this.registry.createCommand<
      ProviderUsageCommandPayload,
      ProviderUsageCommandResponse
    >(
      nodeId,
      provider === undefined
        ? { type: "provider_usage_get" }
        : { type: "provider_usage_get", provider },
      { timeoutMs: this.nodeTimeoutMs },
    );
    const { codexIdentity, ...response } = await this.bridge.sendPendingCommand({ node, command });
    if (!provider || provider === "codex") this.codexIdentities.set(nodeId, {
      connectionId: node.connectionId, value: reportedCodexIdentity(codexIdentity),
    });
    if (response.success !== true) {
      throw new Error(anyStringOrEmpty(response.error) || `Provider usage failed for node ${nodeId}`);
    }
    return response;
  }
}

function withLoginSupport(summary: UsageSummaryNode, supported: boolean, antigravityEnabled: boolean): UsageSummaryNode {
  const { codex, antigravity } = summary.providers;
  return {
    ...summary,
    providers: {
      ...summary.providers,
      codex: codex === null ? null : { ...codex, login_supported: supported },
      antigravity: antigravity === null || !antigravityEnabled ? null : { ...antigravity, login_supported: supported },
    },
  };
}

function summarizeNode(
  state: MutableNodeState,
  staleAfterMs: number,
  now: Date,
): UsageSummaryNode {
  if (state.snapshot === null) {
    return {
      nodeId: state.nodeId,
      fetchedAt: null,
      stale: true,
      staleSince: state.disconnectedSince ?? state.firstSeenAt,
      providers: { claude: null, codex: null, antigravity: null, opencode_go: null },
    };
  }
  const providers = {} as Record<UsageSummaryProviderName, UsageSummaryProvider>;
  let missingFetchedAt = false;
  let earliestFetchedAt: number | null = null;
  let earliestStaleAt: number | null = null;
  let anyStale = false;
  for (const provider of USAGE_SUMMARY_PROVIDER_NAMES) {
    const fetchedAt = state.providerFetchedAt[provider] ?? null;
    const fetchedTime = fetchedAt === null ? null : Date.parse(fetchedAt);
    const stale = state.disconnectedSince !== null
      || fetchedTime === null
      || now.getTime() - fetchedTime > staleAfterMs;
    providers[provider] = summarizeProvider(state.snapshot.providers[provider], fetchedAt, stale);
    if (fetchedTime === null) missingFetchedAt = true;
    else if (earliestFetchedAt === null || fetchedTime < earliestFetchedAt) {
      earliestFetchedAt = fetchedTime;
    }
    if (stale) {
      anyStale = true;
      const staleAt = fetchedTime === null ? Date.parse(state.firstSeenAt) : fetchedTime + staleAfterMs;
      if (earliestStaleAt === null || staleAt < earliestStaleAt) earliestStaleAt = staleAt;
    }
  }
  const staleSince = state.disconnectedSince
    ?? (earliestStaleAt === null ? null : new Date(earliestStaleAt).toISOString());
  return {
    nodeId: state.nodeId,
    fetchedAt: missingFetchedAt || earliestFetchedAt === null
      ? null
      : new Date(earliestFetchedAt).toISOString(),
    stale: anyStale,
    staleSince: anyStale ? staleSince : null,
    providers,
  };
}

export function summarizeProvider(
  limits: ProviderLimits,
  fetchedAt: string | null,
  stale: boolean,
): UsageSummaryProvider {
  return {
    status: limits.status,
    ...(limits.unavailable ? { unavailable: true as const } : {}),
    ...(limits.mode === undefined ? {} : {
      mode: limits.mode,
      accounts: limits.accounts,
      pool: limits.pool,
      scoped_pools: limits.scoped_pools,
    }),
    source: limits.source ?? null,
    sourceKind: limits.sourceKind ?? "unknown",
    observedAt: limits.observedAt ?? null,
    planType: limits.planType ?? null,
    weeklyRemainingPercent: remainingPercent(limits.weeklyUsedPercent),
    weeklyResetAt: limits.weeklyResetAt,
    shortRemainingPercent: remainingPercent(limits.shortUsedPercent),
    shortResetAt: limits.shortResetAt,
    quotas: limits.quotas.map((quota) => ({ ...quota })),
    stale,
    fetchedAt,
  };
}

function remainingPercent(usedPercent: number | null): number | null {
  if (usedPercent === null) return null;
  return Math.max(0, Math.min(100, 100 - usedPercent));
}

/** Go is a subscription on the account behind the node's key, not a backend. */
function advertisesOpencodeGoUsage(node: NodeConnectionSnapshot): boolean {
  return (node.modelPresets ?? []).some((preset) =>
    typeof preset === "object" && preset !== null
    && (preset as { usage_provider?: unknown }).usage_provider === "opencode_go",
  );
}

function assertPositiveInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive integer`);
  }
}
