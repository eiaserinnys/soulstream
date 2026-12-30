import { profileHttp } from "./runtime/profile.js";
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from "fastify";

import type { McpRestrictedAuthConfig } from "./mcp/auth.js";
import type { McpAuthConfig } from "@soulstream/mcp-contract";
import type { McpRuntime } from "./mcp/runtime.js";
import { internalMcpPath } from "./mcp/endpoint_paths.js";
import type { McpDrainResult } from "./mcp/shutdown_drain.js";
import { registerAntigravityGateway } from "./mcp/antigravity_gateway.js";
import { registerMcpRoutes } from "./mcp/transport.js";
import {
  registerNotificationDlqRoutes,
  type NotificationDlqRouteConfig,
} from "./notification_dlq/routes.js";
import {
  registerCogitoSearchRoute,
  type CogitoSearchRouteConfig,
} from "./cogito/search_route.js";
import { registerLlmRoutes, type LlmRouteConfig } from "./llm/router.js";
import {
  registerBoardItemHttpRoutes,
  type BoardItemHttpRouteConfig,
} from "./catalog/board_item_http_route.js";
import {
  registerMarkdownDocumentHttpRoutes,
  type MarkdownDocumentHttpRouteConfig,
} from "./catalog/markdown_document_http_route.js";
import type { ReleaseActivationState } from "./release/release_activation_state.js";
import type { UpstreamStatus } from "./upstream/upstream_status.js";

export interface ServerParams {
  host: string;
  port: number;
  nodeId: string;
  /**
   * fastify 5 호환 — pino `Logger`는 `FastifyBaseLogger`의 superset이므로 자동 narrowing.
   * 본 시그니처가 fastify의 default generic(`FastifyBaseLogger`) 추론을 허용하여
   * `FastifyInstance` 반환 타입과의 contravariance 충돌을 회피한다.
   */
  logger: FastifyBaseLogger;
  releaseActivationState?: ReleaseActivationState;
  /** `/health` 본문에 싣는 orch 연결 상태. ready와 상태 코드에는 영향이 없다. */
  upstreamStatus?: () => UpstreamStatus;
  /**
   * MCP Streamable HTTP 라우트 mount 설정. 미지정 시 MCP 라우트 미등록.
   * MCP_ENABLED=true일 때 main.ts가 채워 전달.
   */
  mcp?: {
    runnerStateDirectory?: string;
    runtime: McpRuntime;
    path: string;
    auth: McpAuthConfig;
    restricted?: McpRestrictedAuthConfig;
  };
  /** Node-local Cogito search route retained for MCP session-history search. */
  cogito?: CogitoSearchRouteConfig;
  /** LLM proxy route 설정. 미지정 시 `/llm/completions` 미등록. */
  llm?: LlmRouteConfig;
  /** Task dashboard write routes. */
  /** Board item dashboard write routes. */
  boardItem?: BoardItemHttpRouteConfig;
  /** Markdown document dashboard write routes. */
  markdownDocument?: MarkdownDocumentHttpRouteConfig;
  /**
   * 노드 로컬 notification DLQ 라우트. 내부 MCP 리스너에 붙는다
   * (`params.mcp`가 있을 때만). 세션 안 CLI가 orch 대신 로컬 서버를 부른다.
   */
  notificationDlq?: Pick<NotificationDlqRouteConfig, "notifications">;
}

export interface InternalMcpServerParams {
  runnerStateDirectory?: string;
  logger: FastifyBaseLogger;
  runtime: McpRuntime;
  path: string;
  auth: McpAuthConfig;
  statelessTransport: boolean;
  restricted?: McpRestrictedAuthConfig;
}

export type ServerInstance = FastifyInstance & {
  /** MCP 라우트 등록 시 채워지는 transport map cleanup. graceful shutdown에서 호출. */
  closeMcp?: () => Promise<void>;
  drainMcp?: (timeoutMs: number) => Promise<McpDrainResult>;
  /** Privileged MCP companion. It is never mounted on the public listener. */
  internalMcpServer?: ServerInstance;
};

/**
 * fastify HTTP 서버 빌드. `/health`는 초기 TS worker 이행기부터 유지된 엔드포인트다:
 * - `GET /health` → 노드 헬스 응답 (Haniel `ready: port:4205` 점검용)
 *
 * 외부 API(create_session 등)는 *없음* — 모든 통신은 orch WS reverse 채널을 통해 이루어진다.
 *
 * 본 카드(soul-server-ts Streamable HTTP MCP) 추가:
 * - `params.mcp` 지정 시 POST/GET/DELETE {path} 라우트 등록.
 */
export async function buildServer(params: ServerParams): Promise<ServerInstance> {
  // fastify 5 breaking change: pino 인스턴스는 `loggerInstance` 별 키로 받는다.
  // `logger` 키는 boolean 또는 config object만 허용 (fastify.d.ts L128-129 정본).
  // fastify 4 패턴 `logger: pinoInstance`는 `FST_ERR_LOG_INVALID_LOGGER_CONFIG` throw.
  const fastify: ServerInstance = Fastify({
    loggerInstance: params.logger,
    disableRequestLogging: false,
  });

  profileHttp(fastify);
  fastify.get("/health", async (_request, reply) => {
    const release = params.releaseActivationState?.health();
    if (release && release.ready !== true) reply.code(503);
    return {
      status: release?.status ?? "ok",
      node_id: params.nodeId,
      service: "soul-server-ts",
      phase: "B-1",
      ...(params.upstreamStatus ? { upstream: params.upstreamStatus() } : {}),
      ...(release ?? {}),
    };
  });

  if (params.mcp) {
    const internalMcpServer = await buildInternalMcpServer({
      logger: params.logger,
      runtime: params.mcp.runtime,
      path: internalMcpPath(params.mcp.path),
      ...(params.mcp.runnerStateDirectory ? { runnerStateDirectory: params.mcp.runnerStateDirectory } : {}),
      auth: params.mcp.auth,
      statelessTransport: true,
      ...(params.mcp.restricted ? { restricted: params.mcp.restricted } : {}),
    });
    if (params.notificationDlq) {
      registerNotificationDlqRoutes(internalMcpServer, {
        basePath: internalMcpPath(params.mcp.path),
        auth: params.mcp.auth,
        notifications: params.notificationDlq.notifications,
      });
    }
    fastify.internalMcpServer = internalMcpServer;
    fastify.closeMcp = async () => {
      await Promise.all([
        internalMcpServer.closeMcp?.(),
      ]);
    };
    fastify.drainMcp = internalMcpServer.drainMcp;
  }
  if (params.cogito) {
    registerCogitoSearchRoute(fastify, params.cogito);
  }
  if (params.llm) {
    registerLlmRoutes(fastify, params.llm);
  }
  if (params.boardItem) {
    registerBoardItemHttpRoutes(fastify, params.boardItem);
  }
  if (params.markdownDocument) {
    registerMarkdownDocumentHttpRoutes(fastify, params.markdownDocument);
  }

  return fastify;
}

export async function buildInternalMcpServer(
  params: InternalMcpServerParams,
): Promise<ServerInstance> {
  const fastify: ServerInstance = Fastify({
    loggerInstance: params.logger,
    disableRequestLogging: false,
  });
  profileHttp(fastify, "mcp");
  const mcpRoutes = registerMcpRoutes(fastify, params.runtime, {
    path: params.path,
    auth: params.auth,
    statelessTransport: params.statelessTransport,
    ...(params.restricted ? { restricted: params.restricted } : {}),
  });
  if (params.runnerStateDirectory) {
    registerAntigravityGateway(fastify, params.path, params.auth, params.runnerStateDirectory, async id => {
      const session = await params.runtime.db.getSession(id);
      return session?.status === "running" || session?.status === "initializing";
    }, mcpRoutes.trackRequest);
  }
  fastify.closeMcp = mcpRoutes.close;
  fastify.drainMcp = mcpRoutes.drain;
  return fastify;
}

export async function startServer(server: FastifyInstance, host: string, port: number): Promise<void> {
  await server.listen({ host, port });
}

export async function startInternalMcpServer(
  server: FastifyInstance,
  port: number,
): Promise<string> {
  try {
    return await server.listen({ host: "127.0.0.1", port });
  } catch (cause) {
    const code = errorCode(cause);
    throw new Error(
      `Internal MCP listener failed to bind on 127.0.0.1:${port}${code ? ` (${code})` : ""}. `
        + "Set MCP_INTERNAL_PORT to a free node-local port before deployment and keep that port out of nginx/public proxy configuration.",
      { cause },
    );
  }
}

function errorCode(cause: unknown): string | undefined {
  if (typeof cause !== "object" || cause === null || !("code" in cause)) {
    return undefined;
  }
  return typeof cause.code === "string" ? cause.code : undefined;
}
