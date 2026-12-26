import type {
  FireAndForgetNodeCommandPayload,
  NodeCommandResponse,
  NodeFireAndForgetCommand,
  PendingNodeCommand,
  RequestResponseNodeCommandPayload,
  RespondNodeCommandPayload,
  SubscribeEventsNodeCommandPayload,
} from "../node/pending_commands.js";
import { type CreateSessionNodeCommandPayload, type NodeConnectionSnapshot, InMemoryNodeRegistry } from "../node/registry.js";
import type { AgentProfileRecord } from "../node/agent_profile_routes.js";
import {
  isResourceOverloaded,
  selectLeastLoadedCandidateNode,
  SessionCreateNodeSelectionError,
  selectNodeForSessionCreate,
  type SessionCreateNodeSelection,
} from "./session_create_node_selector.js";
import { DEFAULT_SESSION_CREATE_RECONCILE_TIMEOUT_MS } from "../node/node_timeouts.js";
import { isRecord } from "@soulstream/wire-schema/json-record";
import { readySandboxBackends } from "@soulstream/wire-schema/sandbox-backends";
import { allowsAccount } from "@soulstream/wire-schema/account-scope";
import type { AgentLaunchProjection, AccountScopes, SteeringInvoker } from "./agent_effective_permission.js";

type ExecutionTier = "full" | "restricted";

export function supportsExecutionTier(capabilities: NodeConnectionSnapshot["capabilities"], tier: ExecutionTier, backend?: string) {
  if (tier !== "restricted") return true;
  return backend !== undefined && readySandboxBackends(capabilities).includes(backend);
}

export type ExecutionAccounts = {
  scopes: AccountScopes;
  customEndpoint: (nodeId: string, presetId?: string) => boolean;
  reportDenied: (backend: string) => void;
};

const labels = {claude:"Claude", codex:"Codex", antigravity:"Antigravity"};
function knownBackend(value?: string): value is keyof AccountScopes {
  return value === "claude" || value === "codex" || value === "antigravity";
}

function supportsWorkerScope(accounts: ExecutionAccounts, backend: string | undefined,
  node: Pick<NodeConnectionSnapshot, "nodeId" | "capabilities">, presetId?: string) {
  return !knownBackend(backend) || accounts.scopes[backend].kind === "all" ||
    node.capabilities.account_scope_v1 === true ||
    (backend === "claude" && accounts.scopes.claude.kind === "all_except" && accounts.customEndpoint(node.nodeId, presetId));
}

export function requireWorkerScope(accounts: ExecutionAccounts, backend: string | undefined,
  node: Pick<NodeConnectionSnapshot, "nodeId" | "capabilities">, presetId?: string) {
  if (supportsWorkerScope(accounts, backend, node, presetId)) return;
  throw new SessionCommandRouteError({code:"WORKER_ACCOUNT_SCOPE_UNSUPPORTED", nodeId:node.nodeId,
    message:"This computer needs a newer Soulstream worker to apply account permissions."});
}

function canUseAccount(accounts: ExecutionAccounts, backend: keyof AccountScopes, nodeId: string, presetId?: string) {
  const scope = accounts.scopes[backend];
  const custom = backend === "claude" && accounts.customEndpoint(nodeId, presetId);
  return backend === "claude"
    ? scope.kind !== "accounts" || (!custom && scope.accountIds.length > 0)
    : allowsAccount(scope, "node:" + nodeId);
}

export function steeringNextTurn(restricted: boolean, id: string, owner: string | null | undefined,
  invokers: readonly ({kind:"session";sessionId:string}|{kind:"user";userId:string})[]) {
  return restricted && invokers.some(invoker => invoker.kind === "session"
    ? invoker.sessionId !== id : invoker.userId !== owner);
}

export async function selectTurnAccounts<T extends {accounts: ExecutionAccounts; backend: string | undefined}>(
  ids: readonly string[], node: Pick<NodeConnectionSnapshot,"nodeId"|"capabilities">,
  resolve: (batch: readonly string[]) => Promise<T>,
): Promise<T & {deniedDeliveryIds?: string[]}> {
  const full = await resolve(ids);
  const usable = ({accounts,backend}: T) => !knownBackend(backend) || canUseAccount(accounts,backend,node.nodeId);
  if (!ids.length || node.capabilities.steering_denial_v1 !== true || usable(full)) return full;
  const base = await resolve([]);
  if (!usable(base)) return full;

  const kept: string[] = [];
  const denied = new Set<string>();
  for (const id of ids) {
    if (usable(await resolve([id]))) kept.push(id);
    else denied.add(id);
  }
  // Individually valid senders may have disjoint grants. Preserve the oldest prefix.
  let result = kept.length === ids.length ? full : kept.length ? await resolve(kept) : base;
  while (kept.length && !usable(result)) {
    denied.add(kept.pop()!);
    result = kept.length ? await resolve(kept) : base;
  }
  return {...result, deniedDeliveryIds: ids.filter(id => denied.has(id))};
}

function requireAccount(accounts: ExecutionAccounts | undefined, backend: string | undefined,
  node: NodeConnectionSnapshot, id: string, steering: boolean, presetId?: string) {
  if (!accounts || !knownBackend(backend)) return;
  const custom = backend === "claude" && accounts.customEndpoint(node.nodeId, presetId);
  const allowed = canUseAccount(accounts, backend, node.nodeId, presetId);
  if (!allowed) {
    accounts.reportDenied(backend);
    throw new SessionCommandRouteError({code:"BACKEND_ACCOUNT_USE_DENIED", nodeId:node.nodeId, agentSessionId:id,
      message: custom ? "Everyone involved needs permission to use Claude itself for this endpoint."
        : steering ? "This session has no " + labels[backend] + " account that everyone involved may use."
        : "You don't have permission to use any " + labels[backend] + " account on this computer."});
  }
  requireWorkerScope(accounts, backend, node, presetId);
}

function launchFor(payload: Record<string, unknown>, profileId: string): AgentLaunchProjection {
  const caller = isRecord(payload.caller_info) ? payload.caller_info : undefined;
  return {profileId, model:optionalNonEmptyString(payload.model)?.trim() || undefined, callerEmail:optionalNonEmptyString(caller?.email) ?? null,
    callerSessionId:optionalNonEmptyString(payload.caller_session_id) ?? null,
    folderId:optionalNonEmptyString(payload.folderId),
    predecessorSessionId:optionalNonEmptyString(payload.predecessor_session_id) ?? null,
    cardId:optionalNonEmptyString(payload.cardId) ?? null};
}

export type SessionCommandRouterOptions = {
  registry: InMemoryNodeRegistry;
  findSessionOwnerNodeId?: SessionOwnerNodeIdLookup;
  findRescuableSessionOwnerNodeId?: SessionOwnerNodeIdLookup;
  agentProfiles?: () => readonly AgentProfileRecord[];
  resolveExecutionTier?: (id: string, launch?: AgentLaunchProjection, deliveryId?: string, preview?: boolean, invokers?: readonly SteeringInvoker[]) => Promise<ExecutionTier | {
    tier: ExecutionTier;
    steeringNextTurn: boolean;
    attributeNextTurn?: boolean;
    backend?: string;
    accounts?: ExecutionAccounts;
  }>;
  reportIsolationRefusal?: (id: string, launch?: AgentLaunchProjection) => void;
};

export type SessionOwnerNodeIdLookup = (
  agentSessionId: string,
) => Promise<string | null>;

export type RoutedPendingSessionCommand<
  TPayload extends RequestResponseNodeCommandPayload,
  TResponse extends NodeCommandResponse = NodeCommandResponse,
> = {
  node: NodeConnectionSnapshot;
  command: PendingNodeCommand<TPayload, TResponse>;
  modelPresetId?: string;
};

export type ExistingSessionPendingNodeCommandPayload =
  RequestResponseNodeCommandPayload & {
    agentSessionId: string;
  };

export type RoutedFireAndForgetSessionCommand<
  TPayload extends FireAndForgetNodeCommandPayload,
> = {
  node: NodeConnectionSnapshot;
  command: NodeFireAndForgetCommand<TPayload>;
};

export type SessionRouteErrorCode =
  | "NO_AVAILABLE_NODE"
  | "SESSION_OWNER_MISSING"
  | "SESSION_OWNER_STALE"
  | "NODE_UNAVAILABLE"
  | "BACKEND_ACCOUNT_USE_DENIED"
  | "WORKER_ACCOUNT_SCOPE_UNSUPPORTED"
  | "SESSION_ISOLATION_UNAVAILABLE";

export function isExecutionRefusalCode(code: unknown) {
  return code === "SESSION_ISOLATION_UNAVAILABLE" ||
    code === "BACKEND_ACCOUNT_USE_DENIED" ||
    code === "WORKER_ACCOUNT_SCOPE_UNSUPPORTED";
}

export class SessionCommandRouteError extends Error {
  readonly code: SessionRouteErrorCode;
  readonly agentSessionId: string | undefined;
  readonly nodeId: string | undefined;

  constructor(params: {
    code: SessionRouteErrorCode;
    message: string;
    agentSessionId?: string;
    nodeId?: string;
  }) {
    super(params.message);
    this.name = "SessionCommandRouteError";
    this.code = params.code;
    this.agentSessionId = params.agentSessionId;
    this.nodeId = params.nodeId;
  }
}

export class SessionRouteNoAvailableNodesError extends SessionCommandRouteError {
  constructor() {
    super({
      code: "NO_AVAILABLE_NODE",
      message: "No connected node is available for create_session",
    });
    this.name = "SessionRouteNoAvailableNodesError";
  }
}

export class SessionRouteSessionOwnerMissingError extends SessionCommandRouteError {
  constructor(agentSessionId: string) {
    super({
      code: "SESSION_OWNER_MISSING",
      message: `Session owner is missing: ${agentSessionId}`,
      agentSessionId,
    });
    this.name = "SessionRouteSessionOwnerMissingError";
  }
}

export class SessionRouteSessionOwnerStaleError extends SessionCommandRouteError {
  constructor(params: { agentSessionId: string; nodeId: string }) {
    super({
      code: "SESSION_OWNER_STALE",
      message: `Session owner is stale: ${params.agentSessionId} on ${params.nodeId}`,
      agentSessionId: params.agentSessionId,
      nodeId: params.nodeId,
    });
    this.name = "SessionRouteSessionOwnerStaleError";
  }
}

export class SessionRouteNodeUnavailableError extends SessionCommandRouteError {
  constructor(params: { agentSessionId: string; nodeId: string }) {
    super({
      code: "NODE_UNAVAILABLE",
      message: `Session owner node is unavailable: ${params.nodeId}`,
      agentSessionId: params.agentSessionId,
      nodeId: params.nodeId,
    });
    this.name = "SessionRouteNodeUnavailableError";
  }
}

export function sessionCommandRouteErrorResponse(
  error: SessionCommandRouteError,
): { status: number; body: Record<string, unknown> } {
  if (error.code === "SESSION_OWNER_MISSING") {
    return { status: 404, body: {
      error: {
        code: error.code,
        message: error.message,
        agentSessionId: error.agentSessionId,
      },
    } };
  }
  return { status: error.code === "BACKEND_ACCOUNT_USE_DENIED" ? 403 : 503, body: {
    error: {
      code: error.code,
      message: error.message,
      agentSessionId: error.agentSessionId,
      nodeId: error.nodeId,
    },
  } };
}

export class SessionCommandRouter {
  private readonly registry: InMemoryNodeRegistry;
  private readonly findSessionOwnerNodeId: SessionOwnerNodeIdLookup | undefined;
  private readonly findRescuableSessionOwnerNodeId: SessionOwnerNodeIdLookup | undefined;
  private readonly agentProfiles: () => readonly AgentProfileRecord[];
  private readonly resolveExecutionTier: SessionCommandRouterOptions["resolveExecutionTier"];
  private readonly reportIsolationRefusal: SessionCommandRouterOptions["reportIsolationRefusal"];

  constructor(options: SessionCommandRouterOptions) {
    this.registry = options.registry;
    this.findSessionOwnerNodeId = options.findSessionOwnerNodeId;
    this.findRescuableSessionOwnerNodeId = options.findRescuableSessionOwnerNodeId;
    this.agentProfiles = options.agentProfiles ?? (() => []);
    this.resolveExecutionTier = options.resolveExecutionTier;
    this.reportIsolationRefusal = options.reportIsolationRefusal;
  }

  selectNodeForCreate(
    request: Parameters<typeof selectNodeForSessionCreate>[1],
  ): SessionCreateNodeSelection {
    return selectNodeForSessionCreate(
      this.registry,
      request,
      this.agentProfiles(),
    );
  }

  async selectLaunchNode(request: Parameters<typeof selectNodeForSessionCreate>[1],
    id: string, payload: Record<string, unknown>) {
    const bypassConcurrencyLimit = payload.bypass_concurrency_limit === true;
    const first = this.selectNodeForCreate({
      ...request,
      ...(bypassConcurrencyLimit ? { bypassConcurrencyLimit: true } : {}),
    });
    if (request.nodeId || !this.resolveExecutionTier) return first;
    const resolution = await this.resolveExecutionTier(id, launchFor(payload, first.profileId), undefined, true);
    const accounts = typeof resolution === "string" ? undefined : resolution.accounts;
    if (!accounts) return first;
    return this.selectNodeForCreate({...request, profileId:first.profileId,
      ...(bypassConcurrencyLimit ? { bypassConcurrencyLimit: true } : {}),
      ...(first.modelPresetId ? { modelPresetId: first.modelPresetId } : {}),
      supportsScope: ({node, backend, modelPresetId}) => {
      if (!knownBackend(backend)) return true;
      if (backend !== "claude" && !allowsAccount(accounts.scopes[backend], "node:" + node.nodeId)) return false;
      return supportsWorkerScope(accounts, backend, node, modelPresetId);
    }});
  }

  isNodeConnected(nodeId: string): boolean {
    return !!this.registry.getConnectedNode(nodeId);
  }

  isNodeAtCapacity(nodeId: string): boolean {
    const load = this.registry.getReportedRunnerLoad(nodeId);
    return (load !== undefined && load.runningSessionCount >= load.maxConcurrent)
      || isResourceOverloaded(this.registry.getConnectedNode(nodeId)?.resources);
  }

  pickLeastLoadedNode(candidateNodeIds: readonly string[]): string | undefined {
    return selectLeastLoadedCandidateNode(this.registry, candidateNodeIds);
  }
  async waitForNode(nodeId?: string): Promise<void> { await this.registry.waitForNode(nodeId); }

  async checkAnswerTurn(id: string, recipient: string) {
    const node = await this.requireNodeForExistingSession(id);
    await this.checkIntervention(node, id, undefined, [{ kind: "user", userId: recipient }]);
  }

  private async checkIntervention(node: NodeConnectionSnapshot, id: string, deliveryId?: string,
    invokers?: readonly SteeringInvoker[]) {
    if (!this.resolveExecutionTier) throw new Error("Missing execution tier resolver");
    const resolution = invokers
      ? await this.resolveExecutionTier(id, undefined, undefined, true, invokers)
      : await this.resolveExecutionTier(id, undefined, deliveryId);
    const tier = typeof resolution === "string" ? resolution : resolution.tier;
    if (typeof resolution !== "string") requireAccount(resolution.accounts, resolution.backend, node, id, resolution.steeringNextTurn);
    const backend = typeof resolution === "string" ? undefined : resolution.backend;
    const localLlm = backend === "llm" && typeof resolution !== "string" && !resolution.steeringNextTurn;
    // Older sessions can lack backend metadata. The worker checks the actual backend.
    this.requireExecutionCapability(node, id, tier, backend, undefined, backend === undefined || localLlm);
    if (typeof resolution !== "string" && resolution.steeringNextTurn && node.capabilities.steering_scope_v1 !== true) {
      this.reportIsolationRefusal?.(id);
      throw new SessionCommandRouteError({
        code: "SESSION_ISOLATION_UNAVAILABLE",
        message: "This node cannot apply a steering sender’s permissions to a turn",
        agentSessionId: id,
        nodeId: node.nodeId,
      });
    }
    return { tier, resolution };
  }

  async prepareExecutionCommand(
    node: NodeConnectionSnapshot,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (!this.resolveExecutionTier) return payload;
    const id = optionalNonEmptyString(payload.agentSessionId);
    if (!id) return payload;
    if (payload.type === "intervene" || payload.type === "ensure_session_running") {
      const { tier, resolution } = await this.checkIntervention(node, id, optionalNonEmptyString(payload.delivery_id));
      return { ...payload, required_execution_tier: tier,
        ...(typeof resolution !== "string" && (resolution.steeringNextTurn || resolution.attributeNextTurn) ? { steering_next_turn: true } : {}) };
    }
    if (payload.type !== "create_session") return payload;
    const selection = this.selectNodeForCreate({
      nodeId: node.nodeId,
      profileId: optionalNonEmptyString(payload.profile),
      modelPresetId: optionalNonEmptyString(payload.model_preset),
      legacyModelSpecified: optionalNonEmptyString(payload.model) !== undefined,
      worktreeRequired: optionalNonEmptyString(payload.worktree_id) !== undefined,
      bypassConcurrencyLimit: payload.bypass_concurrency_limit === true,
    });
    const launch = launchFor(payload, selection.profileId);
    const resolution = await this.resolveExecutionTier(id, launch);
    if (typeof resolution !== "string") requireAccount(resolution.accounts, selection.backend, node, id, false, selection.modelPresetId);
    const required_execution_tier = typeof resolution === "string" ? resolution : resolution.tier;
    this.requireExecutionCapability(node, id, required_execution_tier, selection.backend, launch);
    return { ...payload, required_execution_tier };
  }

  private requireExecutionCapability(
    node: NodeConnectionSnapshot,
    agentSessionId: string,
    tier: ExecutionTier,
    backend?: string,
    launch?: AgentLaunchProjection,
    allowNodeReadiness = false,
  ): void {
    if (supportsExecutionTier(node.capabilities, tier, backend) ||
        (allowNodeReadiness && readySandboxBackends(node.capabilities).length > 0)) return;
    this.reportIsolationRefusal?.(agentSessionId, launch);
    throw new SessionCommandRouteError({
      code: "SESSION_ISOLATION_UNAVAILABLE",
      message: knownBackend(backend)
        ? "You have permission to use " + labels[backend] + ", but only Admins can run it here because its sandbox isn't verified."
        : "Non-Admin sessions require a Linux node with the Claude sandbox enabled",
      agentSessionId,
      nodeId: node.nodeId,
    });
  }

  createSession<
    TPayload extends CreateSessionNodeCommandPayload,
    TResponse extends NodeCommandResponse = NodeCommandResponse,
  >(
    payload: TPayload,
    options: {
      timeoutMs?: number;
      bypassConcurrencyLimit?: boolean;
      beforeCreateCommand?: (selection: SessionCreateNodeSelection) => void;
    } = {},
  ): RoutedPendingSessionCommand<TPayload, TResponse> {
    const bypassConcurrencyLimit =
      (payload as Record<string, unknown>).bypass_concurrency_limit === true
      || options.bypassConcurrencyLimit === true;
    let selection;
    try {
      selection = this.selectNodeForCreate({
        nodeId: optionalNonEmptyString(payload.nodeId),
        profileId: optionalNonEmptyString(payload.profile),
        modelPresetId: optionalNonEmptyString(payload.model_preset),
        legacyModelSpecified: optionalNonEmptyString(payload.model) !== undefined,
        worktreeRequired: optionalNonEmptyString(payload.worktree_id) !== undefined,
        bypassConcurrencyLimit,
      });
    } catch (error) {
      if (
        error instanceof SessionCreateNodeSelectionError &&
        error.code === "NO_AVAILABLE_NODE"
      ) {
        throw new SessionRouteNoAvailableNodesError();
      }
      throw error;
    }
    options.beforeCreateCommand?.(selection);
    const { nodeId: _nodeId, ...commandPayload } = payload;
    const selectedPayload = {
      ...commandPayload,
      profile: selection.profileId,
      ...(bypassConcurrencyLimit ? { bypass_concurrency_limit: true } : {}),
      ...(selection.modelPresetId
        ? { model_preset: selection.modelPresetId }
        : {}),
    } as unknown as TPayload;
    return {
      node: selection.node,
      command: this.registry.createCommand<TPayload, TResponse>(
        selection.node.nodeId,
        selectedPayload,
        { timeoutMs: options.timeoutMs },
      ),
      ...(selection.modelPresetId
        ? { modelPresetId: selection.modelPresetId }
        : {}),
    };
  }

  async waitForCreatedSession(
    agentSessionId: string,
    expectedNodeId: string,
    options: { timeoutMs?: number } = {},
  ): Promise<boolean> {
    const timeoutMs =
      options.timeoutMs ?? DEFAULT_SESSION_CREATE_RECONCILE_TIMEOUT_MS;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 0) {
      throw new Error(
        `session create reconcile timeoutMs must be a non-negative integer: ${timeoutMs}`,
      );
    }
    const deadlineMs = Date.now() + timeoutMs;
    const observed = await this.registry.sessionCache.waitForSession({
      nodeId: expectedNodeId,
      agentSessionId,
      timeoutMs: 0,
    });
    if (observed) return true;
    const findRescuableOwner = this.findRescuableSessionOwnerNodeId;
    if (findRescuableOwner !== undefined) {
      const lookupBudgetMs = remainingBudgetMs(deadlineMs);
      if (lookupBudgetMs === 0) return false;
      const durableOwner = await settleWithin(
        findRescuableOwner(agentSessionId),
        lookupBudgetMs,
      );
      if (!durableOwner.settled) return false;
      if (durableOwner.value === expectedNodeId) return true;
    }
    const cacheBudgetMs = remainingBudgetMs(deadlineMs);
    if (cacheBudgetMs === 0) return false;
    return await this.registry.sessionCache.waitForSession({
      nodeId: expectedNodeId,
      agentSessionId,
      timeoutMs: cacheBudgetMs,
    });
  }

  async respond<
    TPayload extends RespondNodeCommandPayload,
    TResponse extends NodeCommandResponse = NodeCommandResponse,
  >(
    payload: TPayload,
    options: { timeoutMs?: number } = {},
  ): Promise<RoutedPendingSessionCommand<TPayload, TResponse>> {
    const node = await this.requireNodeForExistingSession(
      payload.agentSessionId,
    );
    return {
      node,
      command: this.registry.createCommand<TPayload, TResponse>(
        node.nodeId,
        payload,
        options,
      ),
    };
  }

  async routeExistingSessionPendingCommand<
    TPayload extends ExistingSessionPendingNodeCommandPayload,
    TResponse extends NodeCommandResponse = NodeCommandResponse,
  >(
    payload: TPayload,
    options: { timeoutMs?: number } = {},
  ): Promise<RoutedPendingSessionCommand<TPayload, TResponse>> {
    const node = await this.requireNodeForExistingSession(
      payload.agentSessionId,
    );
    return {
      node,
      command: this.registry.createCommand<TPayload, TResponse>(
        node.nodeId,
        payload,
        options,
      ),
    };
  }

  async subscribeEvents<TPayload extends SubscribeEventsNodeCommandPayload>(
    payload: TPayload,
  ): Promise<RoutedFireAndForgetSessionCommand<TPayload>> {
    const node = await this.requireNodeForExistingSession(
      payload.agentSessionId,
    );
    return {
      node,
      command: this.registry.createFireAndForgetCommand(node.nodeId, payload),
    };
  }

  async requireNodeForExistingSession(
    agentSessionId: string,
  ): Promise<NodeConnectionSnapshot> {
    const owner = this.registry.findSessionOwner(agentSessionId);
    const durableNodeId = this.findSessionOwnerNodeId === undefined
      ? owner?.nodeId ?? null
      : await this.findSessionOwnerNodeId(agentSessionId);
    const nodeId = durableNodeId ?? (owner?.fresh ? owner.nodeId : null);
    if (nodeId === null) {
      throw new SessionRouteSessionOwnerMissingError(agentSessionId);
    }
    if (owner?.fresh && owner.nodeId === nodeId) {
      const connectedNode = this.registry.findConnectedNodeForSession(agentSessionId);
      if (connectedNode !== undefined) return connectedNode;
    }
    await this.registry.waitForNode(nodeId);
    const durableNode = this.registry.getConnectedNode(nodeId);
    if (durableNode === undefined) {
      throw new SessionRouteNodeUnavailableError({
        agentSessionId,
        nodeId,
      });
    }
    return durableNode;
  }
}

function optionalNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function remainingBudgetMs(deadlineMs: number): number {
  return Math.max(0, Math.ceil(deadlineMs - Date.now()));
}

async function settleWithin<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<{ settled: true; value: T } | { settled: false }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.then((value) => ({ settled: true as const, value })),
      new Promise<{ settled: false }>((resolve) => {
        timer = setTimeout(() => resolve({ settled: false }), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
