import type { ResolveViewer, Viewer } from "../usage/account_visibility.js";
import { MODEL_PRESET_WEEKLY_HEADROOM_FLOOR_PERCENT } from "@soulstream/model-catalog";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type {
  ModelPresetAvailability,
  ModelPresetAvailabilityService,
} from "../model/model_preset_availability.js";
import type { UsageSummaryService } from "../usage/usage_summary_service.js";
import { agentPortraitUrlFor, type AgentPortraitRepository } from "./agent_portrait_model.js";
import { hasOwn, parseObjectBody, type Validation } from "../http/route_validation.js";

export type RawNodeAgentProfile = {
  name?: unknown;
  portrait_url?: unknown;
  max_turns?: unknown;
  backend?: unknown;
  aliases?: unknown;
  default_preset?: unknown;
  /** 중앙 프로필 행의 존재 여부에 따른 출처. */
  source?: unknown;
};

export type NodeAgentProfiles = Record<string, RawNodeAgentProfile>;

export type PortraitBody = string | Buffer | Uint8Array;

export type NodePortraitResult =
  | { status: "missing" | "requestFailure" }
  | { status: "cached"; body: PortraitBody; encoding?: "base64" }
  | {
      status: "upstream";
      statusCode: number;
      body?: PortraitBody;
      contentType?: string;
      encoding?: "base64";
    };

export type NodePortraitRequestOptions = {
  readonly headers?: Readonly<Record<string, string | string[] | undefined>>;
};

export type AgentContextPreviewInput = (
  | { readonly atom_contexts: readonly unknown[]; readonly agent_id?: never }
  | { readonly agent_id: string; readonly atom_contexts?: never }
) & {
  readonly session?: Readonly<Record<string, unknown>>;
  /** 소스의 조건(applies_when)을 무시하고 모두 읽는다. 쓰이는 곳 모음이 쓴다. */
  readonly ignore_conditions?: boolean;
  /** 본문 없이 소스 목록(manifest)만 받는다. */
  readonly summary_only?: boolean;
};

export type NodeAgentProfileProvider = {
  listAgentProfiles: (nodeId: string) => Promise<NodeAgentProfiles | undefined>;
  getUserPortrait: (
    nodeId: string,
    options?: NodePortraitRequestOptions,
  ) => Promise<NodePortraitResult>;
  previewAgentContext: (
    nodeId: string,
    input: AgentContextPreviewInput,
  ) => Promise<unknown>;
};

export type NodeAgentProfileRouteOptions = {
  viewer?: ResolveViewer;
  provider: NodeAgentProfileProvider;
  resolveProfileUse?: (request: FastifyRequest) => Promise<((id: string) => boolean) | undefined>;
  /** 에이전트 목록의 portraitUrl을 중앙 초상 저장소의 버전 주소로 만든다. */
  portraits?: Pick<AgentPortraitRepository, "ready" | "summary">;
  sessionAccess?: {
    worker: (request: FastifyRequest) => string | undefined;
    node: (id: string) => Promise<unknown>;
    viewer: (id: string, nodeId: string) => Promise<Viewer>;
  };
  modelPresetProvider?: Pick<ModelPresetAvailabilityService, "listForNode"> &
    Partial<Pick<ModelPresetAvailabilityService, "isRetiredPreset">>;
  /** 한도 표시가 남은 노드의 사용량 표본을 refresh=1 질의에서 다시 읽는다. */
  usageSample?: Pick<UsageSummaryService, "getSummary"> &
    Partial<Pick<UsageSummaryService, "refreshNode">>;
};

const USAGE_SAMPLE_FRESH_MS = 60_000;
const USAGE_REFRESH_WAIT_MS = 10_000;

export class NodeAgentProfileRouteError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details: Record<string, unknown> | undefined;

  constructor(
    code: string,
    message: string,
    statusCode: number,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "NodeAgentProfileRouteError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

type NodeParams = {
  node_id: string;
};

export const nodeAgentProfileRouteAuthRequirements = {
  "GET /api/nodes/:node_id/agents": true,
  "GET /api/nodes/:node_id/model-presets": true,
  "POST /api/nodes/:node_id/agents/context-preview": true,
  "GET /api/nodes/:node_id/oauth-profiles": true,
  "GET /api/nodes/:node_id/user/portrait": true,
} as const;

export function registerNodeAgentProfileRoutes(
  app: FastifyInstance,
  options: NodeAgentProfileRouteOptions,
): void {
  app.get<{ Params: NodeParams }>("/api/nodes/:node_id/agents", async (request, reply) => {
      const result = await executeNodeAgentProfileRoute(options, "agents", nodeParams(request).node_id,
        await options.resolveProfileUse?.(request));
      return reply.code(result.status).send(result.body);
    });

  if (options.modelPresetProvider) {
    app.get<{ Params: NodeParams }>(
      "/api/nodes/:node_id/model-presets",
      async (request, reply) => {
      const { node_id: nodeId } = nodeParams(request);
      const { session_id } = request.query as { session_id?: unknown };
      let scoped: Viewer | undefined;
      if (session_id !== undefined) {
        const access = options.sessionAccess;
        if (!access || access.worker(request) !== nodeId || typeof session_id !== "string") return reply.code(403).send();
        const host = await access.node(session_id);
        if (host == null) return reply.code(404).send();
        if (host !== nodeId) return reply.code(403).send();
        scoped = await access.viewer(session_id, nodeId);
      }
      if ((request.query as { refresh?: unknown }).refresh === "1") {
        await refreshLimitedUsageSample(options, nodeId, request.log);
      }
      const viewer = scoped ?? (options.viewer ? await options.viewer(request) : "admin");
      if (!viewer) return reply.code(401).send();
      const result = await executeNodeAgentProfileRoute(options, "model-presets", nodeId, undefined, viewer);
      return reply.code(result.status).send(result.body);
    },
    );
  }

  app.post<{ Params: NodeParams }>(
    "/api/nodes/:node_id/agents/context-preview",
    async (request, reply) => {
      const body = parseObjectBody(request.body, { allowEmpty: true });
      if (!body.ok) return nodeAgentProfileValidationError(reply, body);
      const input = contextPreviewInput(body.value);
      if (!input.ok) return nodeAgentProfileValidationError(reply, input);
      try {
        return reply.send(await options.provider.previewAgentContext(
          nodeParams(request).node_id,
          input.value,
        ));
      } catch (error) {
        return sendConfigProviderError(reply, error);
      }
    },
  );

  app.get<{ Params: NodeParams }>("/api/nodes/:node_id/oauth-profiles", async (request, reply) =>
    deprecatedOauthProfiles(reply, nodeParams(request).node_id),
  );

  app.get<{ Params: NodeParams }>(
    "/api/nodes/:node_id/user/portrait",
    async (request, reply) => {
      try {
        return sendPortraitResult(
          reply,
          await options.provider.getUserPortrait(nodeParams(request).node_id, {
            headers: request.headers,
          }),
        );
      } catch {
        return reply.code(204).send();
      }
    },
  );
}

export async function executeNodeAgentProfileRoute(
  options: NodeAgentProfileRouteOptions,
  operation: "agents" | "model-presets",
  nodeId: string,
  canUseProfile?: (id: string) => boolean,
  viewer?: Viewer,
): Promise<{ status: number; body: unknown }> {
  if (operation === "agents") {
    const profiles = await options.provider.listAgentProfiles(nodeId);
    if (profiles === undefined) return { status: 404, body: { detail: `Node ${nodeId} not connected` } };
    await options.portraits?.ready();
    return { status: 200, body: { agents: Object.entries(profiles).filter(([id]) => canUseProfile?.(id) ?? true).map(([id, profile]) => projectAgentProfile(options.portraits, id, profile)) } };
  }
  const provider = options.modelPresetProvider;
  if (!provider) return { status: 404, body: { detail: `Node ${nodeId} not connected` } };
  const listed = viewer ? provider.listForNode(nodeId, viewer) : provider.listForNode(nodeId);
  const isRetired = provider.isRetiredPreset?.bind(provider);
  const presets = listed?.filter((preset) => !isRetired?.(preset.id));
  return !presets ? { status: 404, body: { detail: `Node ${nodeId} not connected` } }
    : { status: 200, body: { model_presets: presets } };
}

async function refreshLimitedUsageSample(
  { modelPresetProvider, usageSample }: NodeAgentProfileRouteOptions,
  nodeId: string,
  log: FastifyRequest["log"],
): Promise<void> {
  if (!usageSample || !modelPresetProvider?.listForNode(nodeId)?.some(isHeldByLimit)) return;
  const providers = usageSample.getSummary().nodes.find((node) => node.nodeId === nodeId)?.providers;
  const observedAt = Object.values(providers ?? {})
    .map((provider) => Date.parse(provider?.observedAt ?? ""))
    .filter(Number.isFinite);
  if (observedAt.length > 0 && Date.now() - Math.max(...observedAt) <= USAGE_SAMPLE_FRESH_MS) return;

  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    usageSample.refreshNode?.(nodeId).catch((error: unknown) => {
      log.warn({ err: error, nodeId }, "Usage sample refresh failed");
    }),
    new Promise<void>((resolve) => { timer = setTimeout(resolve, USAGE_REFRESH_WAIT_MS); }),
  ]);
  clearTimeout(timer);
}

function isHeldByLimit(preset: ModelPresetAvailability): boolean {
  if (!preset.available) {
    return preset.reason === "limit_rejected" || preset.reason === "quota_exhausted";
  }
  const remaining = preset.weekly_headroom?.remaining_percent;
  return remaining != null && remaining < MODEL_PRESET_WEEKLY_HEADROOM_FLOOR_PERCENT;
}

function projectAgentProfile(
  portraits: Pick<AgentPortraitRepository, "summary"> | undefined,
  agentId: string,
  profile: RawNodeAgentProfile,
): Record<string, unknown> {
  return {
    id: agentId,
    name: profile.name ?? null,
    portraitUrl: portraits === undefined ? "" : agentPortraitUrlFor(portraits, agentId),
    max_turns: profile.max_turns ?? null,
    backend: profile.backend ?? "claude",
    ...(typeof profile.default_preset === "string"
      ? { default_preset: profile.default_preset }
      : {}),
    source: profile.source === "db" ? "db" : "yaml",
  };
}

function sendPortraitResult(
  reply: FastifyReply,
  result: NodePortraitResult,
): FastifyReply {
  switch (result.status) {
    case "missing":
    case "requestFailure":
      return reply.code(204).send();
    case "upstream": {
      if (result.statusCode !== 200) {
        if (result.statusCode === 404) return reply.code(204).send();
        return reply.code(result.statusCode).send();
      }
      const body = decodePortraitBody(result.body ?? "", result.encoding);
      return reply
        .header("Cache-Control", "public, max-age=3600")
        .type(result.contentType ?? detectPortraitMime(body))
        .send(body);
    }
    case "cached": {
      const body = decodePortraitBody(result.body, result.encoding);
      return reply
        .header("Cache-Control", "public, max-age=3600")
        .type(detectPortraitMime(body))
        .send(body);
    }
  }

  function decodePortraitBody(body: PortraitBody, encoding?: "base64"): Buffer {
    if (typeof body === "string" && encoding === "base64") {
      return Buffer.from(body, "base64");
    }
    if (typeof body === "string") return Buffer.from(body);
    if (Buffer.isBuffer(body)) return body;
    return Buffer.from(body);
  }
}

function detectPortraitMime(data: Buffer): string {
  if (data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) {
    return "image/png";
  }
  if (data.subarray(0, 2).equals(Buffer.from([0xff, 0xd8]))) {
    return "image/jpeg";
  }
  if (
    data.subarray(0, 4).toString() === "RIFF" &&
    data.subarray(8, 12).toString() === "WEBP"
  ) {
    return "image/webp";
  }
  if (data.subarray(0, 4).toString() === "GIF8") return "image/gif";
  return "application/octet-stream";
}

function contextPreviewInput(
  body: Record<string, unknown>,
): Validation<AgentContextPreviewInput> {
  const hasContexts = hasOwn(body, "atom_contexts");
  const hasAgent = hasOwn(body, "agent_id");
  if (hasContexts === hasAgent || (hasContexts && !Array.isArray(body.atom_contexts))
    || (hasAgent && (typeof body.agent_id !== "string" || !body.agent_id))) {
    return { ok: false, message: "provide exactly one of atom_contexts or agent_id", statusCode: 422 };
  }
  if (body.session !== undefined && (
    typeof body.session !== "object" || body.session === null || Array.isArray(body.session)
  )) {
    return { ok: false, message: "session must be an object", statusCode: 422 };
  }
  return {
    ok: true,
    value: {
      ...(hasContexts ? { atom_contexts: body.atom_contexts as unknown[] } : { agent_id: body.agent_id as string }),
      ...(body.session ? { session: body.session as Record<string, unknown> } : {}),
    },
  };
}

function nodeAgentProfileValidationError<T>(
  reply: FastifyReply,
  validation: Extract<Validation<T>, { ok: false }>,
): FastifyReply {
  return reply.code(validation.statusCode ?? 400).send({
    error: {
      code: "INVALID_NODE_AGENT_PROFILE_REQUEST",
      message: validation.message,
    },
  });
}

function sendConfigProviderError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof NodeAgentProfileRouteError) {
    return reply.code(error.statusCode).send({
      error: {
        code: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      },
    });
  }
  const message = error instanceof Error ? error.message : "Node profile route failed";
  return reply.code(400).send({
    error: {
      code: "NODE_AGENT_PROFILE_ROUTE_ERROR",
      message,
    },
  });
}

function deprecatedOauthProfiles(reply: FastifyReply, nodeId: string): FastifyReply {
  const deprecatedPath = `/api/nodes/${nodeId}/oauth-profiles`;
  const replacementPath = `/api/nodes/${nodeId}/claude-auth/profiles`;
  return reply
    .code(410)
    .headers({
      "X-Soulstream-Deprecated-Path": deprecatedPath,
      "X-Soulstream-Replacement-Path": replacementPath,
      "X-Soulstream-Desktop-Action": "hard-reload",
      "Cache-Control": "no-store",
    })
    .send({
      error: {
        code: "DEPRECATED_API_PATH",
        message:
          "Deprecated API path. Refresh the dashboard bundle and use " +
          `GET ${replacementPath}.`,
        deprecatedPath,
        replacementPath,
        replacementMethod: "GET",
        desktopAction: "hard-reload",
      },
    });
}

function nodeParams(request: FastifyRequest): NodeParams {
  return request.params as NodeParams;
}
