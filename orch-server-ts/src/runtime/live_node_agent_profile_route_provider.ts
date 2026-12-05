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

export type CreateLiveNodeAgentProfileRouteProviderOptions = {
  readonly registry: NodeCommandRegistryPort;
  readonly bridge?: unknown;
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
              ? dbProfile.defaultPreset ?? undefined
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
    previewAgentContext: async (nodeId, input, requestOptions) =>
      previewAgentContext(options, nodeId, input, requestOptions),
  };
}

async function previewAgentContext(
  options: CreateLiveNodeAgentProfileRouteProviderOptions,
  nodeId: string,
  input: AgentContextPreviewInput,
  requestOptions?: NodePortraitRequestOptions,
): Promise<unknown> {
  const headers = await buildNodeForwardAuthHeaders(
    requestOptions?.headers,
    options.forwardAuth,
  );
  let response: LiveNodeHttpResponse;
  try {
    response = await options.nodeHttpClient.requestNode({
      nodeId,
      method: "POST",
      path: "/api/context/preview",
      ...(headers ? { headers } : {}),
      body: input,
    });
  } catch (error) {
    if (error instanceof LiveNodeHttpClientError) {
      throw new NodeAgentProfileRouteError(
        "NODE_AGENT_CONTEXT_PREVIEW_UNAVAILABLE",
        error.message,
        503,
      );
    }
    throw error;
  }
  if (response.statusCode < 200 || response.statusCode >= 300) {
    throw new NodeAgentProfileRouteError(
      "NODE_AGENT_CONTEXT_PREVIEW_FAILED",
      responseDetail(response.body) ?? `Context preview returned HTTP ${response.statusCode}`,
      response.statusCode,
    );
  }
  return response.body;
}

function responseDetail(body: unknown): string | undefined {
  if (typeof body === "object" && body !== null) {
    const detail = (body as { detail?: unknown }).detail;
    if (typeof detail === "string") return detail;
  }
  return typeof body === "string" && body.length > 0 ? body : undefined;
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
