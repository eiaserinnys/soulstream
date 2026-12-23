import { isRecord } from "@soulstream/wire-schema/json-record";
import {
  PendingNodeCommands,
  type FireAndForgetNodeCommandPayload,
  type NodeFireAndForgetCommand,
  type NodeCommandRequestIdGenerator,
  type NodeCommandResponse,
  type PendingNodeCommand,
  type RequestResponseNodeCommandPayload,
} from "./pending_commands.js";
import {
  ignoredStaleMessageEvent,
  normalizeMessageSource,
  registryStats,
  snapshotNode,
  supportsAppHeartbeat,
} from "./registry_helpers.js";
import { parseNodeResourceSnapshot } from "@soulstream/wire-schema/node-resources";
import { PerNodeSessionCache } from "./session_cache.js";
import { collectDirectNodeSessionEvents } from "./session_message_events.js";
import { resolvedCommandEvents } from "./registry_command_events.js";
import {
  replaceReportedRunnerInventory,
  reportedRunnerLoad,
  type ReportedRunnerLoad,
  updateReportedRunnerSession,
} from "./runner_load_tracker.js";
import type {
  DisconnectNodeInput,
  InMemoryNodeRegistryOptions,
  MutableNodeConnection,
  NodeConnectionSnapshot,
  NodeMessageReceiptOptions,
  NodeMessageSource,
  NodeRegisteredEvent,
  NodeRegistrationPayload,
  NodeRegistrationResult,
  NodeRegistryEvent,
  NodeUnregisteredEvent,
  SessionOwner,
} from "./registry_types.js";

export type {
  CreateSessionNodeCommandPayload,
  DisconnectNodeInput,
  IgnoredNodeRegistrationRefreshEvent,
  IgnoredStaleDisconnectEvent,
  IgnoredStaleMessageEvent,
  InMemoryNodeRegistryOptions,
  MutableNodeConnection,
  NodeCommandAckEvent,
  NodeCommandErrorEvent,
  NodeConnectionSnapshot,
  NodeHeartbeatPingEvent,
  NodeHeartbeatPongEvent,
  NodeHeartbeatState,
  NodeMessageReceiptOptions,
  NodeMessageSource,
  NodeRegisteredEvent,
  NodeRegistrationPayload,
  NodeRegistrationResult,
  NodeRegistryEvent,
  NodeSessionCreatedEvent,
  NodeSessionDeletedEvent,
  NodeSessionEvent,
  NodeSessionUpdatedEvent,
  NodeSessionsUpdateEvent,
  NodeUpdatedEvent,
  NodeUnregisteredEvent,
  SessionOwner,
} from "./registry_types.js";

export class InMemoryNodeRegistry {
  readonly sessionCache: PerNodeSessionCache;

  private readonly nowMs: () => number;
  private readonly requestIdGenerator: NodeCommandRequestIdGenerator | undefined;
  private readonly antigravityEnabled: () => boolean;
  private readonly nodes = new Map<string, MutableNodeConnection>();
  private connectionSequence = 0;
  private handoverWaitUntil = 0;
  private readonly registrationWaiters = new Set<() => void>();
  beginHandoverNodeWait(): void { this.handoverWaitUntil = Date.now() + 30_000; }
  async waitForNode(nodeId?: string): Promise<void> {
    const available = () => nodeId ? this.getConnectedNode(nodeId) !== undefined : this.listConnectedNodes().length > 0;
    if (available() || Date.now() >= this.handoverWaitUntil) return;
    await new Promise<void>(resolve => {
      const finish = () => { clearTimeout(timer); this.registrationWaiters.delete(check); resolve(); };
      const check = () => { if (available()) finish(); };
      const timer = setTimeout(finish, 10_000);
      this.registrationWaiters.add(check); check();
    });
  }
  pendingCommandCount(): number {
    return [...this.nodes.values()].reduce((sum, node) => sum + node.pendingCommands.pendingCount, 0);
  }

  constructor(options: InMemoryNodeRegistryOptions = {}) {
    this.sessionCache = options.sessionCache ?? new PerNodeSessionCache();
    this.nowMs = options.nowMs ?? Date.now;
    this.requestIdGenerator = options.requestIdGenerator;
    this.antigravityEnabled = options.antigravityEnabled ?? (() => true);
  }

  isAntigravityEnabled(): boolean { return this.antigravityEnabled(); }

  private snapshot(node: MutableNodeConnection): NodeConnectionSnapshot {
    return snapshotNode(node, this.antigravityEnabled());
  }

  /** The stored advertisement, Antigravity included, for labelling sessions that already ran there. */
  getConnectedNodeAdvertised(nodeId: string): NodeConnectionSnapshot | undefined {
    const node = this.nodes.get(nodeId);
    return node === undefined || !node.connected ? undefined : snapshotNode(node);
  }

  listConnectedNodesAdvertised(): NodeConnectionSnapshot[] {
    return [...this.nodes.values()].filter((node) => node.connected).map((node) => snapshotNode(node))
      .sort((left, right) => left.nodeId.localeCompare(right.nodeId)
        || left.connectionId.localeCompare(right.connectionId));
  }

  registerNode(registration: NodeRegistrationPayload): NodeRegistrationResult {
    if (registration.type !== "node_register") {
      throw new Error(`registration.type must be node_register: ${registration.type}`);
    }
    if (registration.node_id.length === 0) {
      throw new Error("registration.node_id must be non-empty");
    }

    const nowMs = this.nowMs();
    const existing = this.nodes.get(registration.node_id);
    const resources = parseNodeResourceSnapshot(registration.resources) ?? existing?.resources;
    const events: Array<NodeRegisteredEvent | NodeUnregisteredEvent> = [];
    let replacedConnectionId: string | undefined;

    if (existing?.connected) {
      replacedConnectionId = existing.connectionId;
      const disconnectEvent = this.disconnectCurrentNode(
        existing,
        nowMs,
        "replaced_by_reconnect",
      );
      events.push(disconnectEvent);
    }

    const node: MutableNodeConnection = {
      nodeId: registration.node_id,
      connectionId: this.nextConnectionId(registration.node_id),
      host: typeof registration.host === "string" ? registration.host : "",
      osPlatform: typeof registration.os_platform === "string" ? registration.os_platform : undefined,
      port: typeof registration.port === "number" ? registration.port : 0,
      agents: Array.isArray(registration.agents) ? registration.agents : [],
      ...(Array.isArray(registration.model_presets)
        ? { modelPresets: [...registration.model_presets] }
        : {}),
      capabilities: isRecord(registration.capabilities)
        ? { ...registration.capabilities }
        : {},
      supportedBackends: Array.isArray(registration.supported_backends)
        ? [...registration.supported_backends]
        : ["claude"],
      userInfo: isRecord(registration.user) ? { ...registration.user } : {},
      ...(resources ? { resources } : {}),
      connected: true,
      connectedAtMs: nowMs,
      disconnectedAtMs: undefined,
      lastSeenAtMs: nowMs,
      heartbeat: {
        supported: supportsAppHeartbeat(registration.capabilities),
        lastPingAtMs: undefined,
        lastPongAtMs: undefined,
      },
      controlAckMetrics: {},
      pendingCommands: new PendingNodeCommands({
        nowMs: this.nowMs,
        requestIdGenerator: this.requestIdGenerator,
      }),
      runningSessionIds: undefined,
    };

    this.nodes.set(node.nodeId, node);
    for (const check of this.registrationWaiters) check();
    const event: NodeRegisteredEvent = {
      type: "node_registered",
      nodeId: node.nodeId,
      connectionId: node.connectionId,
    };
    events.push(event);

    return {
      node: this.snapshot(node),
      event,
      events,
      replacedConnectionId,
    };
  }

  refreshNodeRegistration(
    source: NodeMessageSource,
    registration: NodeRegistrationPayload,
  ): NodeRegistryEvent[] {
    const { nodeId, connectionId } = normalizeMessageSource(source);
    const node = this.requireConnectedNode(nodeId);
    if (connectionId !== undefined && node.connectionId !== connectionId) {
      return [
        ignoredStaleMessageEvent({
          nodeId,
          connectionId,
          currentConnectionId: node.connectionId,
          message: registration,
        }),
      ];
    }

    const incomingNodeId =
      typeof registration.node_id === "string" ? registration.node_id : undefined;
    if (incomingNodeId !== undefined && incomingNodeId !== nodeId) {
      return [
        {
          type: "ignored_node_registration_refresh",
          nodeId,
          connectionId: node.connectionId,
          incomingNodeId,
          reason: "node_id_mismatch",
        },
      ];
    }

    const nowMs = this.nowMs();
    node.lastSeenAtMs = nowMs;
    if (typeof registration.os_platform === "string") node.osPlatform = registration.os_platform;
    if ("host" in registration) {
      node.host = typeof registration.host === "string" ? registration.host : "";
    }
    if ("port" in registration) {
      node.port = typeof registration.port === "number" ? registration.port : 0;
    }
    if ("capabilities" in registration) {
      node.capabilities = isRecord(registration.capabilities)
        ? { ...registration.capabilities }
        : {};
      node.heartbeat.supported = supportsAppHeartbeat(node.capabilities);
    }
    if ("supported_backends" in registration) {
      node.supportedBackends = Array.isArray(registration.supported_backends)
        ? [...registration.supported_backends]
        : ["claude"];
    }
    if ("agents" in registration) {
      node.agents = Array.isArray(registration.agents) ? [...registration.agents] : [];
    }
    if ("model_presets" in registration) {
      node.modelPresets = Array.isArray(registration.model_presets)
        ? [...registration.model_presets]
        : [];
    }
    if (isRecord(registration.user) && Object.keys(registration.user).length > 0) {
      node.userInfo = { ...registration.user };
    }
    const resources = parseNodeResourceSnapshot(registration.resources);
    if (resources) node.resources = resources;

    const events: NodeRegistryEvent[] = [
      {
        type: "node_updated",
        nodeId,
        connectionId: node.connectionId,
        node: this.snapshot(node),
      },
    ];
    if (Array.isArray(registration.sessions)) {
      const data = { type: "sessions_update", sessions: registration.sessions };
      this.sessionCache.replaceNodeSessions({
        nodeId,
        connectionId: node.connectionId,
        sessions: registration.sessions,
        nowMs,
      });
      events.push({ type: "node_session_sessions_update", nodeId, data });
    }
    return events;
  }

  getConnectedNode(nodeId: string): NodeConnectionSnapshot | undefined {
    const node = this.nodes.get(nodeId);
    if (node === undefined || !node.connected) return undefined;
    return this.snapshot(node);
  }

  getReportedRunnerLoad(nodeId: string): ReportedRunnerLoad | undefined {
    return reportedRunnerLoad(this.nodes.get(nodeId));
  }

  /** 노드가 마지막으로 보고한 실행 중 세션 목록. 아직 보고가 없으면 undefined. */
  getReportedRunningSessionIds(nodeId: string): ReadonlySet<string> | undefined {
    return this.nodes.get(nodeId)?.runningSessionIds;
  }

  listConnectedNodes(): NodeConnectionSnapshot[] {
    return this.listConnectedNodesInRegistrationOrder().sort((left, right) => {
      const nodeOrder = left.nodeId.localeCompare(right.nodeId);
      return nodeOrder === 0
        ? left.connectionId.localeCompare(right.connectionId)
        : nodeOrder;
    });
  }

  listAllNodes(): NodeConnectionSnapshot[] {
    return [...this.nodes.values()]
      .map((node) => this.snapshot(node))
      .sort((left, right) => left.nodeId.localeCompare(right.nodeId));
  }

  listConnectedNodesInRegistrationOrder(): NodeConnectionSnapshot[] {
    return [...this.nodes.values()]
      .filter((node) => node.connected)
      .map((node) => this.snapshot(node));
  }

  listAdvertisedModelPresets(): readonly (readonly unknown[])[] {
    return [...this.nodes.values()]
      .sort((left, right) => left.nodeId.localeCompare(right.nodeId))
      .flatMap((node) => node.modelPresets ? [node.modelPresets] : []);
  }

  getNodeState(nodeId: string): NodeConnectionSnapshot | undefined {
    const node = this.nodes.get(nodeId);
    return node === undefined ? undefined : this.snapshot(node);
  }

  getUserInfo(nodeId: string): Record<string, unknown> {
    return { ...(this.nodes.get(nodeId)?.userInfo ?? {}) };
  }

  getStats(): ReturnType<typeof registryStats> {
    return registryStats(this.nodes.values());
  }

  createCommand<
    TPayload extends RequestResponseNodeCommandPayload,
    TResponse extends NodeCommandResponse = NodeCommandResponse,
  >(
    nodeId: string,
    payload: TPayload,
    options: { timeoutMs?: number } = {},
  ): PendingNodeCommand<TPayload, TResponse> {
    const node = this.requireConnectedNode(nodeId);
    return node.pendingCommands.createCommand<TPayload, TResponse>(payload, options);
  }

  createFireAndForgetCommand<TPayload extends FireAndForgetNodeCommandPayload>(
    nodeId: string,
    payload: TPayload,
  ): NodeFireAndForgetCommand<TPayload> {
    const node = this.requireConnectedNode(nodeId);
    return node.pendingCommands.createFireAndForgetCommand(payload);
  }

  rejectCommand(
    source: NodeMessageSource,
    requestId: string,
    message: string,
    response?: NodeCommandResponse,
  ): boolean {
    const { nodeId, connectionId } = normalizeMessageSource(source);
    const node = this.nodes.get(nodeId);
    if (node === undefined) return false;
    if (connectionId !== undefined && node.connectionId !== connectionId) {
      return false;
    }
    return node.pendingCommands.reject(requestId, message, response);
  }

  receiveNodeMessage(
    source: NodeMessageSource,
    message: Record<string, unknown>,
    receiptOptions: NodeMessageReceiptOptions = {},
  ): NodeRegistryEvent[] {
    const { nodeId, connectionId } = normalizeMessageSource(source);
    const node = this.requireConnectedNode(nodeId);
    if (connectionId !== undefined && node.connectionId !== connectionId) {
      return [
        ignoredStaleMessageEvent({
          nodeId,
          connectionId,
          currentConnectionId: node.connectionId,
          message,
        }),
      ];
    }

    const nowMs = this.nowMs();
    node.lastSeenAtMs = nowMs;
    replaceReportedRunnerInventory(node, message);

    if (message.type === "control_ack_metric") {
      const family = typeof message.commandFamily === "string"
        ? message.commandFamily
        : undefined;
      if (family !== undefined) {
        node.controlAckMetrics[family] = {
          windowMs: finiteNumber(message.windowMs),
          sampleCount: finiteNumber(message.sampleCount),
          p99Ms: nullableFiniteNumber(message.p99Ms),
          maxMs: finiteNumber(message.maxMs),
          p99GateMs: finiteNumber(message.p99GateMs),
          maxGateMs: finiteNumber(message.maxGateMs),
          withinGate: message.withinGate === true,
          observedAtMs: nowMs,
        };
      }
      return [];
    }

    if (message.type === "app_heartbeat_pong") {
      node.heartbeat.lastPongAtMs = nowMs;
      return [{ type: "node_heartbeat_pong", nodeId }];
    }

    if (message.type === "app_heartbeat_ping") {
      node.heartbeat.lastPingAtMs = nowMs;
      const resources = parseNodeResourceSnapshot(message.resources);
      if (resources) node.resources = resources;
      return [{ type: "node_heartbeat_ping", nodeId }];
    }

    if (message.type === "control_admission_ack") {
      // Durable admission confirms that the node owns the mutation. It is not
      // the command's domain result; keep the pending request until the
      // replayable control_result payload arrives.
      return [];
    }

    if (typeof message.requestId === "string" && message.requestId.length > 0) {
      const settlement = node.pendingCommands.settleFromResponse(
        message as NodeCommandResponse,
      );
      if (settlement.status === "resolved") {
        if (message.type === "session_created") {
          this.sessionCache.upsertFromCommandAck({
            nodeId,
            connectionId: node.connectionId,
            response: message as NodeCommandResponse,
            nowMs,
          });
        }
        if (message.type === "sessions_update") {
          this.sessionCache.replaceNodeSessions({
            nodeId, connectionId: node.connectionId,
            sessions: Array.isArray(message.sessions) ? message.sessions : [], nowMs,
          });
        }
        return resolvedCommandEvents({
          nodeId,
          requestId: settlement.requestId,
          commandType: settlement.commandType,
          response: message as NodeCommandResponse,
        });
      }
      if (settlement.status === "rejected") {
        return [
          {
            type: "command_error",
            nodeId,
            requestId: settlement.requestId,
            commandType: settlement.commandType,
            message: settlement.message,
          },
        ];
      }
      if (message.type !== "runner_inventory") return [];
    }

    const directSessionEvents = collectDirectNodeSessionEvents({
      sessionCache: this.sessionCache,
      nodeId,
      connectionId: node.connectionId,
      message,
      nowMs,
      committedIngress: receiptOptions.committedIngress === true,
    });
    if (directSessionEvents !== undefined) {
      updateReportedRunnerSession(node, this.sessionCache, message);
      return directSessionEvents;
    }

    if (message.type === "event") {
      this.sessionCache.upsertFromEventRelay({
        nodeId,
        connectionId: node.connectionId,
        message,
        nowMs,
      });
      return [{ type: "node_session_event", nodeId, data: message }];
    }

    if (message.type === "sessions_update") {
      this.sessionCache.replaceNodeSessions({
        nodeId,
        connectionId: node.connectionId,
        sessions: Array.isArray(message.sessions) ? message.sessions : [],
        nowMs,
      });
      return [{ type: "node_session_sessions_update", nodeId, data: message }];
    }

    if (message.type === "runner_inventory") {
      return [{ type: "node_runner_inventory", nodeId, data: message }];
    }

    return [];
  }

  disconnectNode(nodeId: string, input: DisconnectNodeInput): NodeRegistryEvent {
    const node = this.nodes.get(nodeId);
    const requestedConnectionId =
      typeof input === "string" ? undefined : input.connectionId;
    const reason = typeof input === "string" ? input : input.reason;

    if (
      requestedConnectionId !== undefined &&
      node?.connectionId !== requestedConnectionId
    ) {
      return {
        type: "ignored_stale_disconnect",
        nodeId,
        connectionId: requestedConnectionId,
      };
    }

    if (node === undefined || !node.connected) {
      return {
        type: "ignored_stale_disconnect",
        nodeId,
        connectionId: requestedConnectionId ?? "",
      };
    }

    return this.disconnectCurrentNode(node, this.nowMs(), reason ?? "disconnect");
  }

  findConnectedNodeForSession(
    agentSessionId: string,
  ): NodeConnectionSnapshot | undefined {
    const session = this.sessionCache.findSession(agentSessionId);
    if (session === undefined || !session.fresh) return undefined;
    const node = this.nodes.get(session.nodeId);
    if (
      node === undefined ||
      !node.connected ||
      node.connectionId !== session.connectionId
    ) {
      return undefined;
    }
    return this.snapshot(node);
  }

  findSessionOwner(agentSessionId: string): SessionOwner | undefined {
    const session = this.sessionCache.findSession(agentSessionId);
    if (session === undefined) return undefined;
    const node = this.nodes.get(session.nodeId);
    return {
      ...session,
      connected:
        node?.connected === true && node.connectionId === session.connectionId,
    };
  }

  private requireConnectedNode(nodeId: string): MutableNodeConnection {
    const node = this.nodes.get(nodeId);
    if (node === undefined || !node.connected) {
      throw new Error(`node is not connected: ${nodeId}`);
    }
    return node;
  }

  private disconnectCurrentNode(
    node: MutableNodeConnection,
    nowMs: number,
    reason: string,
  ): NodeUnregisteredEvent {
    node.connected = false;
    node.disconnectedAtMs = nowMs;
    node.lastSeenAtMs = nowMs;
    node.pendingCommands.rejectAll(`Node disconnected: ${reason}`);
    this.sessionCache.markNodeDisconnected(node.nodeId, nowMs);
    return {
      type: "node_unregistered",
      nodeId: node.nodeId,
      connectionId: node.connectionId,
      reason,
    };
  }

  private nextConnectionId(nodeId: string): string {
    this.connectionSequence += 1;
    return `${nodeId}:${this.connectionSequence}`;
  }
}

function finiteNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function nullableFiniteNumber(value: unknown): number | null {
  return value === null ? null : finiteNumber(value);
}
