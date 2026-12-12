import {
  NodeAgentProfileRouteError,
  type AgentContextPreviewInput,
  type NodeAgentProfileProvider,
  type NodeAgentProfileRouteOptions,
  type NodePortraitRequestOptions,
  type NodePortraitResult,
  type RawNodeAgentProfile,
} from "../node/node_agent_profile_routes.js";
import type {
  NodeCommandRegistryPort,
  NodeConnectionSnapshot,
} from "../node/registry_types.js";
import type {
  LiveNodeHttpClientBoundary,
  LiveNodeHttpResponse,
} from "./live_provider_dependencies.js";
import { LiveNodeHttpClientError } from "./live_node_http_client.js";
import type { AgentProfileRepository } from "../node/agent_profile_routes.js";
import { nodeDefaultPreset } from "../node/agent_profile_execution.js";
import type { SessionCommandTransportBridge } from "../session/session_command_transport.js";
import { mapNodeCommandError } from "../http/api_errors.js";
import { isRecord } from "@soulstream/wire-schema/json-record";
import {
  buildNodeForwardAuthHeaders,
  headerValue,
  type NodeForwardAuthIssuer,
} from "../node/node_forward_auth_headers.js";

type AgentSnapshot = {
  readonly id: string;
  readonly name?: unknown;
  readonly portrait_url?: unknown;
  readonly max_turns?: unknown;
  readonly backend?: unknown;
  readonly default_preset?: unknown;
};

type LiveNodeAgentProfileHttpClient = Pick<
  LiveNodeHttpClientBoundary,
  "requestNode"
>;

const PREVIEW_COMMAND_TIMEOUT_MS = 10_000;

export type CreateLiveNodeAgentProfileRouteProviderOptions = {
  readonly registry: NodeCommandRegistryPort;
  readonly bridge: Pick<SessionCommandTransportBridge, "sendPendingCommand">;
  readonly nodeHttpClient: LiveNodeAgentProfileHttpClient;
  readonly agentProfileRepository: Pick<AgentProfileRepository, "list">;
  /** Mints the node cookie for Tailscale callers; absent means cookie/authorization only. */
  readonly forwardAuth?: NodeForwardAuthIssuer;
};

export type LiveNodeAgentProfileRouteProviderBundle = {
  readonly nodeAgentProfileRoutes: Pick<NodeAgentProfileRouteOptions, "provider">;
};

export function createLiveNodeAgentProfileRouteProviders(
  options: CreateLiveNodeAgentProfileRouteProviderOptions,
): LiveNodeAgentProfileRouteProviderBundle {
  return {
    nodeAgentProfileRoutes: {
      provider: createLiveNodeAgentProfileProvider(options),
    },
  };
}

function createLiveNodeAgentProfileProvider(
  options: CreateLiveNodeAgentProfileRouteProviderOptions,
): NodeAgentProfileProvider {
  return {
    listAgentProfiles: async (nodeId) => {
      const node = options.registry.getConnectedNode(nodeId);
      if (node === undefined) return undefined;
      const dbProfiles = new Map(
        (await options.agentProfileRepository.list()).map((profile) => [profile.agentId, profile]),
      );
      return Object.fromEntries(
        agentSnapshots(node).map((agent) => {
          const dbProfile = dbProfiles.get(agent.id);
          return [agent.id, {
            name: dbProfile?.name ?? agent.name,
            portrait_url: agent.portrait_url,
            max_turns: agent.max_turns,
            backend: agent.backend,
            default_preset: dbProfile
              ? nodeDefaultPreset(dbProfile, nodeId)
              : agent.default_preset,
            aliases: dbProfile?.aliases,
            source: dbProfile ? "db" : "yaml",
          } satisfies RawNodeAgentProfile];
        }),
      );
    },
    getUserPortrait: async (nodeId, requestOptions) =>
      requestPortrait(
        options,
        nodeId,
        "/api/dashboard/portrait/user",
        requestOptions,
      ),
    previewAgentContext: async (nodeId, input) =>
      previewAgentContext(options, nodeId, input),
  };
}

async function previewAgentContext(
  options: CreateLiveNodeAgentProfileRouteProviderOptions,
  nodeId: string,
  input: AgentContextPreviewInput,
): Promise<unknown> {
  const node = options.registry.getConnectedNode(nodeId);
  if (node === undefined) {
    throw new NodeAgentProfileRouteError(
      "NODE_AGENT_CONTEXT_PREVIEW_UNAVAILABLE",
      `Node ${nodeId} is not connected`,
      503,
    );
  }
  let ack: { success?: unknown; data?: unknown };
  try {
    const command = options.registry.createCommand(
      nodeId,
      { type: "preview_agent_context", ...input },
      { timeoutMs: PREVIEW_COMMAND_TIMEOUT_MS },
    );
    ack = await options.bridge.sendPendingCommand({ node, command }) as { success?: unknown; data?: unknown };
  } catch (error) {
    throw previewCommandFailure(error);
  }
  if (ack.success !== true || !isRecord(ack.data)) {
    throw new NodeAgentProfileRouteError(
      "NODE_AGENT_CONTEXT_PREVIEW_FAILED",
      "Node returned an unusable context preview",
      502,
    );
  }
  return ack.data;
}

function previewCommandFailure(error: unknown): unknown {
  const mapped = mapNodeCommandError(error);
  if (mapped === undefined) return error;
  if (mapped.kind !== "rejected") {
    return new NodeAgentProfileRouteError(
      "NODE_AGENT_CONTEXT_PREVIEW_UNAVAILABLE",
      mapped.apiError.message,
      503,
    );
  }
  const code = (mapped.response as { code?: unknown } | undefined)?.code;
  const status = code === "CONTEXT_PREVIEW_AGENT_NOT_FOUND" ? 404 : code === "CONTEXT_PREVIEW_INVALID_INPUT" ? 422 : 400;
  return new NodeAgentProfileRouteError("NODE_AGENT_CONTEXT_PREVIEW_FAILED", mapped.apiError.message, status);
}

function agentSnapshots(node: NodeConnectionSnapshot): AgentSnapshot[] {
  return node.agents.filter(isAgentSnapshot);
}

function isAgentSnapshot(value: unknown): value is AgentSnapshot {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { id?: unknown }).id === "string"
  );
}

async function requestPortrait(
  options: CreateLiveNodeAgentProfileRouteProviderOptions,
  nodeId: string,
  path: string,
  requestOptions?: NodePortraitRequestOptions,
): Promise<NodePortraitResult> {
  try {
    const headers = await buildNodeForwardAuthHeaders(
      requestOptions?.headers,
      options.forwardAuth,
    );
    return upstreamPortrait(
      await options.nodeHttpClient.requestNode({
        nodeId,
        method: "GET",
        path,
        ...(headers ? { headers } : {}),
        responseType: "arrayBuffer",
      }),
    );
  } catch (error) {
    if (error instanceof LiveNodeHttpClientError) {
      return { status: "requestFailure" };
    }
    throw error;
  }
}

function upstreamPortrait(response: LiveNodeHttpResponse): NodePortraitResult {
  return {
    status: "upstream",
    statusCode: response.statusCode,
    body: portraitBody(response.body),
    contentType: headerValue(response.headers, "content-type"),
  };
}

function portraitBody(body: unknown): Buffer | Uint8Array | string | undefined {
  if (body === undefined) return undefined;
  if (typeof body === "string" || Buffer.isBuffer(body) || body instanceof Uint8Array) {
    return body;
  }
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  return Buffer.from(String(body));
}
