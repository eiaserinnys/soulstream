import { accountResponse, providerResponse } from "../usage/account_visibility.js";
import { NOT_CONFIGURED_PROVIDER_LIMITS } from "../usage/provider_usage_wire.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  type NodeCommandResponse,
  type RequestResponseNodeCommandPayload,
} from "./pending_commands.js";
import { USAGE_SUMMARY_NODE_TIMEOUT_MS } from "../usage/usage_summary_service.js";
import type { NodeConnectionSnapshot } from "./registry.js";
import { supportsClaudeAccountPool } from "./registry_helpers.js";
import {
  claudeAccountPoolRouteAuthRequirements,
  registerClaudeAccountPoolRoutes,
  sendClaudeAccountPoolAccountsAlias,
  type ClaudeAccountPoolRouteOptions,
} from "./claude_account_pool_routes.js";
import {
  agentLoginRouteAuthRequirements,
  registerAgentLoginRoutes,
  type AgentLoginRouteOptions,
} from "./agent_login_routes.js";
import { mapNodeCommandError, sendApiError } from "../http/api_errors.js";
import {
  BROWSER_SCOPE,
  CLAUDE_OAUTH_TOKEN_URL,
  HEADLESS_REDIRECT_URI,
  HEADLESS_SCOPE,
  ackErrorDetail,
  buildAuthorizeUrl,
  detail,
  forwardAuthHeaders,
  isUnsuccessfulAck,
  parseHeadlessCode,
  parseTokenData,
  redirect,
  responseText,
  setTokenPayload,
  stringQuery,
  type TokenData,
} from "./node_claude_auth_helpers.js";

export type ClaudeOAuthConfig = {
  clientId: string;
  callbackUrl: string;
};

export type NodeClaudeAuthRouteProvider = {
  getOAuthConfig: () => Promise<ClaudeOAuthConfig> | ClaudeOAuthConfig;
};

export type ClaudeAuthPkceProvider = {
  generateVerifier: () => string;
  generateChallenge: (verifier: string) => string;
  generateState: () => string;
};

export type ClaudeAuthSessionRecord = {
  verifier: string;
  metadata: Record<string, string | undefined>;
};

export type ClaudeAuthSessionStore = {
  create: (
    state: string,
    verifier: string,
    options: { metadata: Record<string, string | undefined> },
  ) => Promise<void> | void;
  pop: (state: string) => Promise<ClaudeAuthSessionRecord | undefined> | ClaudeAuthSessionRecord | undefined;
};

export type ClaudeAuthTokenExchangeRequest = {
  url: string;
  flow: "browser" | "headless";
  data: Record<string, string>;
};

export type ClaudeAuthTokenExchangeResponse = {
  statusCode: number;
  body?: unknown;
  text?: string;
};

export type ClaudeAuthTokenExchangeClient = (
  request: ClaudeAuthTokenExchangeRequest,
) => Promise<ClaudeAuthTokenExchangeResponse>;

export type NodeClaudeAuthHttpRequest = {
  method: "GET";
  url: string;
  path: string;
  headers: Record<string, string>;
  node: NodeConnectionSnapshot;
};

export type NodeClaudeAuthHttpResponse = {
  statusCode: number;
  body?: unknown;
};

export type NodeClaudeAuthHttpClient = (
  request: NodeClaudeAuthHttpRequest,
) => Promise<NodeClaudeAuthHttpResponse>;

export type NodeClaudeAuthRouteOptions = ClaudeAccountPoolRouteOptions & Pick<AgentLoginRouteOptions, "adminAccess" | "usageSummary"> & {
  provider: NodeClaudeAuthRouteProvider;
  pkce: ClaudeAuthPkceProvider;
  sessionStore: ClaudeAuthSessionStore;
  tokenExchange: ClaudeAuthTokenExchangeClient;
  profileHttpClient: NodeClaudeAuthHttpClient;
};

type NodeParams = {
  node_id: string;
};

type CallbackQuery = {
  code?: string;
  state?: string;
};

const PROVIDERS = new Set(["claude", "codex", "antigravity", "opencode_go"]);

export const nodeClaudeAuthRouteAuthRequirements = {
  ...claudeAccountPoolRouteAuthRequirements,
  ...agentLoginRouteAuthRequirements,
  "GET /api/nodes/:node_id/claude-auth/start": true,
  "GET /api/nodes/claude-auth/callback": true,
  "GET /api/nodes/:node_id/claude-auth/status": true,
  "GET /api/nodes/:node_id/claude-auth/usage": true,
  "GET /api/nodes/:node_id/claude-auth/profile": true,
  "GET /api/nodes/:node_id/claude-auth/profiles": true,
  "DELETE /api/nodes/:node_id/claude-auth/token": true,
  "GET /api/nodes/:node_id/claude-auth/headless/start": true,
  "POST /api/nodes/:node_id/claude-auth/headless/submit-code": true,
  "GET /api/nodes/:node_id/provider-usage": true,
  "GET /api/nodes/:node_id/provider-usage/:provider": true,
} as const;

export function registerNodeClaudeAuthRoutes(
  app: FastifyInstance,
  options: NodeClaudeAuthRouteOptions,
): void {
  app.get<{ Params: NodeParams }>(
    "/api/nodes/:node_id/claude-auth/start",
    async (request, reply) => {
      const nodeId = nodeParams(request).node_id;
      const rejected = rejectLegacyPoolLogin(reply, options, nodeId);
      if (rejected) return rejected;
      const resolved = await resolveOAuthConfig(options, reply);
      if (!resolved.ok) return resolved.reply;
      const config = resolved.config;
      const verifier = options.pkce.generateVerifier();
      const challenge = options.pkce.generateChallenge(verifier);
      const state = options.pkce.generateState();
      await options.sessionStore.create(state, verifier, {
        metadata: { node_id: nodeParams(request).node_id },
      });
      return redirect(reply, buildAuthorizeUrl({
        clientId: config.clientId,
        redirectUri: config.callbackUrl,
        scope: BROWSER_SCOPE,
        state,
        challenge,
        codeMode: false,
      }));
    },
  );

  app.get<{ Querystring: CallbackQuery }>(
    "/api/nodes/claude-auth/callback",
    async (request, reply) => {
      const query = callbackQuery(request);
      const state = stringQuery(query.state);
      const code = stringQuery(query.code);
      if (state === undefined) {
        return detail(reply, 400, "Invalid or expired OAuth state");
      }
      const session = await options.sessionStore.pop(state);
      if (session === undefined) {
        return detail(reply, 400, "Invalid or expired OAuth state");
      }
      const nodeId = session.metadata.node_id;
      if (nodeId === undefined || nodeId.length === 0) {
        return detail(reply, 400, "Missing node_id in session");
      }
      if (options.registry.getConnectedNode(nodeId) === undefined) {
        return detail(reply, 404, `Node ${nodeId} not connected`);
      }
      const rejected = rejectLegacyPoolLogin(reply, options, nodeId);
      if (rejected) return rejected;
      if (code === undefined) return detail(reply, 400, "Missing code");

      const resolved = await resolveOAuthConfig(options, reply);
      if (!resolved.ok) return resolved.reply;
      const config = resolved.config;
      const exchanged = await exchangeToken(reply, options, {
        flow: "browser",
        data: {
          grant_type: "authorization_code",
          client_id: config.clientId,
          code,
          redirect_uri: config.callbackUrl,
          code_verifier: session.verifier,
          state,
        },
      });
      if (!exchanged.ok) return exchanged.reply;

      const command = await dispatchNodeCommandResult(
        reply,
        options,
        nodeId,
        setTokenPayload(exchanged.token),
      );
      if (!command.ok) return command.reply;
      if (isUnsuccessfulAck(command.response)) return detail(reply, 400, ackErrorDetail(command.response));
      refreshAfterClaudeLogin(options, nodeId, request);
      return redirect(reply, "/?claude_auth=success");
    },
  );

  app.get<{ Params: NodeParams }>(
    "/api/nodes/:node_id/claude-auth/status",
    async (request, reply) => sendRawCommand(reply, options, nodeParams(request).node_id, {
      type: "claude_auth_status",
    }),
  );

  app.get<{ Params: NodeParams }>(
    "/api/nodes/:node_id/claude-auth/usage",
    async (request, reply) => sendDataCommand(reply, options, nodeParams(request).node_id, {
      type: "claude_auth_get_usage",
    }),
  );

  app.get<{ Params: NodeParams }>(
    "/api/nodes/:node_id/claude-auth/profile",
    async (request, reply) => sendDataCommand(reply, options, nodeParams(request).node_id, {
      type: "claude_auth_get_profile",
    }),
  );

  app.get<{ Params: NodeParams }>(
    "/api/nodes/:node_id/claude-auth/profiles",
    async (request, reply) => {
      const nodeId = nodeParams(request).node_id;
      const node = options.registry.getConnectedNode(nodeId);
      if (node === undefined) return detail(reply, 404, `Node ${nodeId} not connected`);
      if (supportsClaudeAccountPool(node.capabilities)) {
        return sendClaudeAccountPoolAccountsAlias(reply, options, nodeId);
      }
      try {
        const response = await options.profileHttpClient({
          method: "GET",
          url: `http://${node.host}:${node.port}/auth/claude/profiles`,
          path: "/auth/claude/profiles",
          headers: forwardAuthHeaders(request),
          node,
        });
        if (response.statusCode !== 200) return reply.code(response.statusCode).send();
        return reply.send(await accountResponse(reply, options.viewer, response.body));
      } catch {
        return reply.code(502).send();
      }
    },
  );

  app.delete<{ Params: NodeParams }>(
    "/api/nodes/:node_id/claude-auth/token",
    async (request, reply) => {
      const nodeId = nodeParams(request).node_id;
      const rejected = rejectLegacyPoolLogin(reply, options, nodeId);
      if (rejected) return rejected;
      return sendRawCommand(reply, options, nodeId, {
        type: "claude_auth_delete_token",
      });
    },
  );

  app.get<{ Params: NodeParams }>(
    "/api/nodes/:node_id/claude-auth/headless/start",
    async (request, reply) => {
      const nodeId = nodeParams(request).node_id;
      if (options.registry.getConnectedNode(nodeId) === undefined) {
        return detail(reply, 404, `Node ${nodeId} not connected`);
      }
      const rejected = rejectLegacyPoolLogin(reply, options, nodeId);
      if (rejected) return rejected;
      const resolved = await resolveOAuthConfig(options, reply);
      if (!resolved.ok) return resolved.reply;
      const config = resolved.config;
      const verifier = options.pkce.generateVerifier();
      const challenge = options.pkce.generateChallenge(verifier);
      const state = options.pkce.generateState();
      await options.sessionStore.create(state, verifier, {
        metadata: { node_id: nodeId },
      });
      return reply.send({
        authUrl: buildAuthorizeUrl({
          clientId: config.clientId,
          redirectUri: HEADLESS_REDIRECT_URI,
          scope: HEADLESS_SCOPE,
          state,
          challenge,
          codeMode: true,
        }),
      });
    },
  );

  app.post<{ Params: NodeParams }>(
    "/api/nodes/:node_id/claude-auth/headless/submit-code",
    async (request, reply) => {
      const nodeId = nodeParams(request).node_id;
      const rejected = rejectLegacyPoolLogin(reply, options, nodeId);
      if (rejected) return rejected;
      const parsed = parseHeadlessCode(request.body);
      if (!parsed.ok) return detail(reply, 400, parsed.detail);
      const session = await options.sessionStore.pop(parsed.state);
      if (session === undefined) return detail(reply, 400, "invalid_state");
      if (session.metadata.node_id !== nodeId) return detail(reply, 400, "node_id mismatch");
      if (options.registry.getConnectedNode(nodeId) === undefined) {
        return detail(reply, 404, `Node ${nodeId} not connected`);
      }

      const resolved = await resolveOAuthConfig(options, reply);
      if (!resolved.ok) return resolved.reply;
      const config = resolved.config;
      const exchanged = await exchangeToken(reply, options, {
        flow: "headless",
        data: {
          grant_type: "authorization_code",
          client_id: config.clientId,
          code: parsed.authorizationCode,
          redirect_uri: HEADLESS_REDIRECT_URI,
          code_verifier: session.verifier,
          state: parsed.state,
        },
      });
      if (!exchanged.ok) return exchanged.reply;

      const command = await dispatchNodeCommandResult(
        reply,
        options,
        nodeId,
        setTokenPayload(exchanged.token),
      );
      if (!command.ok) return command.reply;
      if (isUnsuccessfulAck(command.response)) return detail(reply, 400, ackErrorDetail(command.response));
      refreshAfterClaudeLogin(options, nodeId, request);
      return reply.send({ success: true });
    },
  );

  app.get<{ Params: NodeParams }>(
    "/api/nodes/:node_id/provider-usage",
    async (request, reply) => antigravityOff(options)
      ? sendSnapshotWithoutAntigravity(reply, options, nodeParams(request).node_id)
      : sendDataCommand(reply, options, nodeParams(request).node_id, { type: "provider_usage_get" }),
  );

  app.get<{ Params: NodeParams & { provider: string } }>(
    "/api/nodes/:node_id/provider-usage/:provider",
    async (request, reply) => {
      const params = request.params;
      if (!PROVIDERS.has(params.provider)) {
        return detail(reply, 400, "provider must be one of: claude, codex, antigravity, opencode_go");
      }
      if (params.provider === "antigravity" && antigravityOff(options)) {
        return detail(reply, 409, "Antigravity is disabled in settings");
      }
      return sendDataCommand(reply, options, params.node_id, {
        type: "provider_usage_get",
        provider: params.provider,
      });
    },
  );

  registerClaudeAccountPoolRoutes(app, options);
  registerAgentLoginRoutes(app, options);
}

function refreshAfterClaudeLogin(options: NodeClaudeAuthRouteOptions, nodeId: string, request: FastifyRequest): void {
  options.usageSummary.signedIn?.(nodeId, "claude");
  void Promise.resolve().then(() => options.usageSummary.refreshNode(nodeId)).catch(() => {
    request.log.warn({ nodeId }, "Usage refresh after Claude login failed");
  });
}

function antigravityOff(options: NodeClaudeAuthRouteOptions): boolean {
  return options.registry.isAntigravityEnabled?.() === false;
}

type CommandResult =
  | { ok: true; response: NodeCommandResponse }
  | { ok: false; reply: FastifyReply };

async function sendRawCommand(
  reply: FastifyReply,
  options: NodeClaudeAuthRouteOptions,
  nodeId: string,
  payload: RequestResponseNodeCommandPayload,
): Promise<FastifyReply | NodeCommandResponse> {
  const result = await dispatchNodeCommandResult(reply, options, nodeId, payload);
  return result.ok ? result.response : result.reply;
}

async function sendDataCommand(
  reply: FastifyReply,
  options: NodeClaudeAuthRouteOptions,
  nodeId: string,
  payload: RequestResponseNodeCommandPayload,
): Promise<FastifyReply | unknown> {
  const result = await dispatchNodeCommandResult(reply, options, nodeId, payload);
  if (!result.ok) return result.reply;
  if (isUnsuccessfulAck(result.response)) {
    return detail(reply, 400, ackErrorDetail(result.response));
  }
  if (payload.type !== "provider_usage_get") return reply.send(result.response.data);
  const provider = typeof payload.provider === "string" ? payload.provider : undefined;
  return reply.send(await providerResponse(reply, options.viewer, nodeId, result.response.data, provider));
}

/** The node's full snapshot would probe Antigravity, so ask for the other providers one by one. */
async function sendSnapshotWithoutAntigravity(
  reply: FastifyReply,
  options: NodeClaudeAuthRouteOptions,
  nodeId: string,
): Promise<FastifyReply | unknown> {
  const providers: Record<string, unknown> = { antigravity: NOT_CONFIGURED_PROVIDER_LIMITS };
  for (const provider of ["claude", "codex", "opencode_go"]) {
    const result = await dispatchNodeCommandResult(reply, options, nodeId, { type: "provider_usage_get", provider });
    if (!result.ok) return result.reply;
    if (isUnsuccessfulAck(result.response)) return detail(reply, 400, ackErrorDetail(result.response));
    providers[provider] = result.response.data;
  }
  return reply.send(await providerResponse(reply, options.viewer, nodeId, { generatedAt: new Date().toISOString(), providers }));
}

async function dispatchNodeCommandResult(
  reply: FastifyReply,
  options: NodeClaudeAuthRouteOptions,
  nodeId: string,
  payload: RequestResponseNodeCommandPayload,
): Promise<CommandResult> {
  const node = options.registry.getConnectedNode(nodeId);
  if (node === undefined) {
    return { ok: false, reply: detail(reply, 404, `Node ${nodeId} not connected`) };
  }
  try {
    const command = options.registry.createCommand(nodeId, payload, {
      timeoutMs: payload.type === "provider_usage_get" ? USAGE_SUMMARY_NODE_TIMEOUT_MS : options.timeoutMs,
    });
    const response = await options.bridge.sendPendingCommand({ node, command });
    return { ok: true, response };
  } catch (error) {
    return { ok: false, reply: sendCommandError(reply, error) };
  }
}

function sendCommandError(reply: FastifyReply, error: unknown): FastifyReply {
  const nodeCommandError = mapNodeCommandError(error);
  if (nodeCommandError?.kind === "rejected") {
    const response = nodeCommandError.response;
    if (response !== undefined && isUnsuccessfulAck(response)) {
      return detail(reply, 400, ackErrorDetail(response));
    }
    return sendApiError(reply, nodeCommandError.statusCode, nodeCommandError.apiError);
  }
  if (nodeCommandError !== undefined) {
    return sendApiError(reply, nodeCommandError.statusCode, nodeCommandError.apiError);
  }
  return sendApiError(reply, 500, {
    code: "NODE_CLAUDE_AUTH_ROUTE_ERROR",
    message: error instanceof Error ? error.message : String(error),
  });
}

async function exchangeToken(
  reply: FastifyReply,
  options: NodeClaudeAuthRouteOptions,
  request: Omit<ClaudeAuthTokenExchangeRequest, "url">,
): Promise<{ ok: true; token: TokenData } | { ok: false; reply: FastifyReply }> {
  const response = await options.tokenExchange({
    url: CLAUDE_OAUTH_TOKEN_URL,
    ...request,
  });
  if (response.statusCode !== 200) {
    const prefix =
      request.flow === "headless" ? "token_exchange_failed" : "Token exchange failed";
    return { ok: false, reply: detail(reply, 400, `${prefix}: ${responseText(response)}`) };
  }
  const token = parseTokenData(response.body);
  if (token === undefined) {
    return { ok: false, reply: detail(reply, 400, "Token exchange failed: missing access_token") };
  }
  return { ok: true, token };
}

/**
 * Claude OAuth is optional for a clean install. A config provider that cannot
 * build the client (blank CLAUDE_OAUTH_* settings) makes these routes answer
 * 503 instead of surfacing an internal error; other routes are unaffected.
 */
async function resolveOAuthConfig(
  options: NodeClaudeAuthRouteOptions,
  reply: FastifyReply,
): Promise<
  { readonly ok: true; readonly config: ClaudeOAuthConfig } |
  { readonly ok: false; readonly reply: FastifyReply }
> {
  try {
    return { ok: true, config: await options.provider.getOAuthConfig() };
  } catch (error) {
    if (error instanceof Error && error.name === "LiveConfigProviderError") {
      return {
        ok: false,
        reply: reply.code(503).send({
          detail: "Claude OAuth is not configured",
          code: "claude_oauth_not_configured",
        }),
      };
    }
    throw error;
  }
}

function callbackQuery(request: FastifyRequest): CallbackQuery {
  return request.query as CallbackQuery;
}

function nodeParams(request: FastifyRequest): NodeParams {
  return request.params as NodeParams;
}

function rejectLegacyPoolLogin(
  reply: FastifyReply,
  options: NodeClaudeAuthRouteOptions,
  nodeId: string,
): FastifyReply | undefined {
  const node = options.registry.getConnectedNode(nodeId);
  if (node === undefined || !supportsClaudeAccountPool(node.capabilities)) return undefined;
  return sendApiError(reply, 409, {
    code: "login_flow_required",
    message: "Use the Claude account login flow",
  });
}
