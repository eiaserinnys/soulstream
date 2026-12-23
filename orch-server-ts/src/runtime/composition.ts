import type { FastifyInstance, FastifyRequest } from "fastify";

import type { AgentPortraitUrlResolver } from "../node/agent_portrait_model.js";
import { queryInteger, queryValue } from "../http/route_validation.js";

import { createApp } from "../app.js";
import type { OrchServerTsConfig } from "../config.js";
import type { RouteOwnerManifest } from "../contract/route_owner_manifest.js";
import type { FlatFolderContentRouteOptions } from "../board/flat_folder_content_routes.js";
import type { PageYjsRouteOptions } from "../page/page_yjs_route.js";
import type {
  NodeCommandClock,
  NodeCommandRequestIdGenerator,
} from "../node/pending_commands.js";
import { InMemoryNodeRegistry, type NodeRegistryEvent } from "../node/registry.js";
import { NodeSnapshotService } from "../node/node_snapshot_service.js";
import {
  InMemoryNodeStreamBroadcaster,
  createNodeStreamBroadcasterSink,
  type NodeSnapshotRouteOptions,
} from "../node/node_snapshot_routes.js";
import type { NodeWsRouteOptions } from "../node/ws_route.js";
import { NodeCommandTransportHub } from "../node/transport_hub.js";
import {
  createNodeSessionEventBroadcasterSink,
  type NodeRegistryEventSink,
} from "./node_session_event_dispatcher.js";
import {
  SessionCommandRouter,
  type SessionCommandRouterOptions,
} from "../session/session_command_router.js";
import {
  SessionCommandTransportBridge,
  type SessionCommandTransportBridgeOptions,
} from "../session/session_command_transport.js";
import type { SessionActionCommandRouteOptions } from "../session/session_action_command_routes.js";
import type { SessionBackgroundScheduleRouteOptions } from "../session/session_background_schedule_routes.js";
import type { SessionCommandRouteOptions } from "../session/session_command_routes.js";
import type { SessionHistoryRouteOptions } from "../session/session_history_routes.js";
import type { SessionHistoryProvider } from "../session/session_history_service.js";
import { SessionSnapshotService } from "../session/session_snapshot_service.js";
import type { SessionSnapshotRouteOptions } from "../session/session_snapshot_routes.js";
import {
  InMemorySseReplayBroadcaster,
  type SessionStreamEvent,
} from "../sse/replay_broadcaster.js";
import type {
  SessionStreamSnapshot,
  SseReplayRouteOptions,
} from "../sse/sse_replay_routes.js";
import {
  createLiveNodeHttpClientBoundary,
  type LiveNodeHttpFetch,
} from "./live_node_http_client.js";
import type { LiveNodeHttpClientBoundary } from "./live_provider_dependencies.js";
import {
  RuntimeSessionEventHub,
  createRuntimeSessionEventHubSink,
} from "./session_event_hub.js";

export type OrchestratorRuntimeCompositionOptions = {
  config: OrchServerTsConfig;
  registry?: InMemoryNodeRegistry;
  /** Node pairing credentials shared by the node websocket and command routes. */
  nodeCredentials: import("../node_credentials/types.js").NodeCredentialResolver | null;
  /** SOULSTREAM_INSTALL_LANGUAGE, handed to the session create route. */
  installLanguage?: string;
  routeOwners?: RouteOwnerManifest;
  exposeLocalHealthRoute?: boolean;
  nowMs?: NodeCommandClock;
  requestIdGenerator?: NodeCommandRequestIdGenerator;
  findSessionOwnerNodeId?: SessionCommandRouterOptions["findSessionOwnerNodeId"];
  findRescuableSessionOwnerNodeId?:
    SessionCommandRouterOptions["findRescuableSessionOwnerNodeId"];
  agentProfiles?: SessionCommandRouterOptions["agentProfiles"];
  resolveExecutionTier?: SessionCommandRouterOptions["resolveExecutionTier"];
  reportIsolationRefusal?: SessionCommandRouterOptions["reportIsolationRefusal"];
  agentPortraitUrl?: AgentPortraitUrlResolver;
  commandTimeoutMs?: number;
  enableSessionActionCommandRoutes?: boolean;
  enableSessionBackgroundScheduleRoutes?: boolean;
  sessionSseInstanceId?: string;
  sseRingMaxlen?: number;
  sseKeepaliveMs?: number;
  sseReplayOnlyForTests?: boolean;
  nodeStreamKeepaliveMs?: number;
  nodeStreamCloseAfterInitialSnapshot?: boolean;
  loadSessionSnapshot?: (request: FastifyRequest) => Promise<SessionStreamSnapshot>;
  sessionHistoryProvider?: SessionHistoryProvider;
  sessionHistoryKeepaliveMs?: number;
  sessionHistoryCloseAfterHistorySync?: boolean;
  flatFolderContentRoutes?: FlatFolderContentRouteOptions;
  pageYjsRoutes?: PageYjsRouteOptions;
  nodeHttpFetch?: LiveNodeHttpFetch;
  nodeHttpRequestTimeoutMs?: number;
  onNodeEventSinkError?: (error: unknown, sinkIndex: number) => void;
  additionalNodeEventSinks?: readonly NodeRegistryEventSink[];
  eventIngress?: NodeWsRouteOptions["eventIngress"];
  onCommittedProviderEvent?: NodeWsRouteOptions["onCommittedProviderEvent"];
  releaseActivationReceipts?: NodeWsRouteOptions["releaseActivationReceipts"];
  sessionForegroundObservers?: SessionHistoryRouteOptions["foregroundObservers"];
};

export type OrchestratorRuntimeRouteOptions = {
  nodeWsRoute: NodeWsRouteOptions;
  nodeSnapshotRoutes: NodeSnapshotRouteOptions;
  sessionActionCommandRoutes?: SessionActionCommandRouteOptions;
  sessionBackgroundScheduleRoutes?: SessionBackgroundScheduleRouteOptions;
  sessionCommandRoutes: SessionCommandRouteOptions;
  sessionHistoryRoutes?: SessionHistoryRouteOptions;
  sessionSnapshotRoutes: SessionSnapshotRouteOptions;
  sseReplayRoutes: SseReplayRouteOptions;
  flatFolderContentRoutes?: FlatFolderContentRouteOptions;
  pageYjsRoutes?: PageYjsRouteOptions;
};

export type OrchestratorRuntimeServices = {
  registry: InMemoryNodeRegistry;
  transports: NodeCommandTransportHub;
  sessionRouter: SessionCommandRouter;
  sessionBridge: SessionCommandTransportBridge;
  nodeSnapshotService: NodeSnapshotService;
  nodeStreamBroadcaster: InMemoryNodeStreamBroadcaster;
  sessionSnapshotService: SessionSnapshotService;
  sessionEventHub: RuntimeSessionEventHub;
  sessionBroadcaster: InMemorySseReplayBroadcaster<SessionStreamEvent>;
  nodeHttpClient: LiveNodeHttpClientBoundary;
  routeOptions: OrchestratorRuntimeRouteOptions;
};

export type OrchestratorRuntimeComposition = OrchestratorRuntimeServices & {
  app: FastifyInstance;
};

export function createOrchestratorRuntimeServices(
  options: OrchestratorRuntimeCompositionOptions,
): OrchestratorRuntimeServices {
  const registry = options.registry ?? new InMemoryNodeRegistry({
    nowMs: options.nowMs,
    requestIdGenerator: options.requestIdGenerator,
  });
  const transports = new NodeCommandTransportHub();
  const sessionRouter = new SessionCommandRouter({
    registry,
    findSessionOwnerNodeId: options.findSessionOwnerNodeId,
    findRescuableSessionOwnerNodeId: options.findRescuableSessionOwnerNodeId,
    agentProfiles: options.agentProfiles,
    resolveExecutionTier: options.resolveExecutionTier,
    reportIsolationRefusal: options.reportIsolationRefusal,
  } satisfies SessionCommandRouterOptions);
  const sessionBridge = new SessionCommandTransportBridge({
    registry,
    transports,
    prepareExecutionCommand: (node, message) => sessionRouter.prepareExecutionCommand(node, message),
  } satisfies SessionCommandTransportBridgeOptions);
  const nodeSnapshotService = new NodeSnapshotService({ registry });
  const nodeStreamBroadcaster = new InMemoryNodeStreamBroadcaster({
    snapshotService: nodeSnapshotService,
  });
  const sessionSnapshotService = new SessionSnapshotService({
    registry,
    agentProfiles: options.agentProfiles,
    agentPortraitUrl: options.agentPortraitUrl,
  });
  const sessionEventHub = new RuntimeSessionEventHub();
  const sessionBroadcaster = new InMemorySseReplayBroadcaster<SessionStreamEvent>({
    instanceId: options.sessionSseInstanceId,
    ringMaxlen: options.sseRingMaxlen,
  });
  const nodeHttpClient = createLiveNodeHttpClientBoundary({
    registry,
    fetch: options.nodeHttpFetch,
    timeoutMs: options.nodeHttpRequestTimeoutMs,
  });
  const routeOptions: OrchestratorRuntimeRouteOptions = {
    nodeWsRoute: {
      registry,
      nodeCredentials: options.nodeCredentials,
      transportHub: transports,
      eventSink: composeEventSinks(
        options.onNodeEventSinkError ?? ((error, sinkIndex) => {
          console.error(
            `node registry event sink ${sinkIndex + 1} failed: ${String(error)}`,
          );
        }),
        createRuntimeSessionEventHubSink(sessionEventHub),
        createNodeSessionEventBroadcasterSink(
          sessionBroadcaster,
          registry,
          options.agentProfiles,
          options.agentPortraitUrl,
        ),
        createNodeStreamBroadcasterSink(nodeStreamBroadcaster),
        ...(options.additionalNodeEventSinks ?? []),
      ),
      ...(options.eventIngress === undefined
        ? {}
        : { eventIngress: options.eventIngress }),
      ...(options.onCommittedProviderEvent === undefined
        ? {}
        : { onCommittedProviderEvent: options.onCommittedProviderEvent }),
      ...(options.releaseActivationReceipts === undefined
        ? {}
        : { releaseActivationReceipts: options.releaseActivationReceipts }),
    },
    nodeSnapshotRoutes: {
      snapshotService: nodeSnapshotService,
      broadcaster: nodeStreamBroadcaster,
      keepaliveMs: options.nodeStreamKeepaliveMs,
      closeAfterInitialSnapshot: options.nodeStreamCloseAfterInitialSnapshot,
    },
    sessionCommandRoutes: {
      router: sessionRouter,
      bridge: sessionBridge,
      timeoutMs: options.commandTimeoutMs,
      findSessionOwnerNodeId: options.findSessionOwnerNodeId,
      nodeCredentials: options.nodeCredentials,
      ...(options.installLanguage === undefined ? {} : { installLanguage: options.installLanguage }),
    },
    ...(options.enableSessionActionCommandRoutes === true
      ? {
          sessionActionCommandRoutes: {
            router: sessionRouter,
            bridge: sessionBridge,
            timeoutMs: options.commandTimeoutMs,
          },
        }
      : {}),
    ...(options.enableSessionBackgroundScheduleRoutes === true
      ? {
          sessionBackgroundScheduleRoutes: {
            router: sessionRouter,
            bridge: sessionBridge,
            timeoutMs: options.commandTimeoutMs,
          },
        }
      : {}),
    ...(options.sessionHistoryProvider === undefined
      ? {}
      : {
          sessionHistoryRoutes: {
            provider: options.sessionHistoryProvider,
            liveEvents: {
              subscribe(agentSessionId, listener) {
                return sessionEventHub.subscribe(
                  agentSessionId,
                  (event) => listener(event.data),
                );
              },
              snapshotLiveText(agentSessionId) {
                return sessionEventHub.snapshotLiveText(agentSessionId);
              },
            },
            keepaliveMs: options.sessionHistoryKeepaliveMs,
            closeAfterHistorySync: options.sessionHistoryCloseAfterHistorySync,
            foregroundObservers: options.sessionForegroundObservers,
          },
        }),
    sessionSnapshotRoutes: {
      snapshotService: sessionSnapshotService,
    },
    sseReplayRoutes: {
      session: {
        broadcaster: sessionBroadcaster,
        loadSnapshot:
          options.loadSessionSnapshot ??
          ((request) => {
            const feedDisplay = requestQueryBool(request.query, "feed_display");
            const limit = queryInteger(request.query, "limit");
            return sessionSnapshotService.loadSessionStreamSnapshot({
              feed_display: feedDisplay,
              ...(limit !== undefined ? { limit } : {}),
            });
          }),
      },
      keepaliveMs: options.sseKeepaliveMs,
      replayOnlyForTests: options.sseReplayOnlyForTests,
    },
    ...(options.flatFolderContentRoutes === undefined ? {} : { flatFolderContentRoutes: options.flatFolderContentRoutes }),
    ...(options.pageYjsRoutes === undefined
      ? {}
      : { pageYjsRoutes: options.pageYjsRoutes }),
  };

  return {
    registry,
    transports,
    sessionRouter,
    sessionBridge,
    nodeSnapshotService,
    nodeStreamBroadcaster,
    sessionSnapshotService,
    sessionEventHub,
    sessionBroadcaster,
    nodeHttpClient,
    routeOptions,
  };
}

function requestQueryBool(query: unknown, key: string): boolean {
  const value = queryValue(query, key);
  return typeof value === "string" &&
    ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

export function createOrchestratorRuntimeComposition(
  options: OrchestratorRuntimeCompositionOptions,
): OrchestratorRuntimeComposition {
  const services = createOrchestratorRuntimeServices(options);
  const app = createApp({
    config: options.config,
    routeOwners: options.routeOwners,
    exposeLocalHealthRoute: options.exposeLocalHealthRoute,
    ...services.routeOptions,
  });

  return {
    app,
    ...services,
  };
}

function composeEventSinks(
  onError: (error: unknown, sinkIndex: number) => void,
  ...sinks: Array<(events: NodeRegistryEvent[]) => void>
): NonNullable<NodeWsRouteOptions["eventSink"]> {
  return (events) => {
    for (const [sinkIndex, sink] of sinks.entries()) {
      try {
        sink(events);
      } catch (error) {
        onError(error, sinkIndex);
      }
    }
  };
}
