import { workerScope } from "./worker_scope.js";
import { SessionResourceAccessError } from "../session/session_resource_access.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { extractBearerToken, isLegacySystemRequest, isWorkerRequest, systemBearer, verifyServiceBearerAuthorization } from "../auth/service_bearer.js";
import { matchesSoulstreamMcpTool, summaryReadTools, verifySandboxSessionMcpToken } from "@soulstream/mcp-contract";
import { isSessionActive } from "../session/state/session_state_classifiers.js";
import type { McpHostOptions } from "./types.js";
import { executeMcpTool, findMcpTool } from "./tool_executor.js";

export const mcpHostRouteAuthRequirements = { "POST /api/mcp/host/:tool": true } as const;

const requestSchema = z.object({
  args: z.record(z.string(), z.unknown()),
  context: z.object({ principal: z.literal("internal"), caller_session_id: z.string().nullish(), node_id: z.string().min(1),
    execution: z.object({ registrationId: z.string().min(1), executionCommandId: z.string().min(1) }).strict().optional() }),
});
const restrictedSessionTools = new Set(["invoke_summary_agent", "load_skill", "search_skills", "ask_assistant", "ask_person", "librarian", "ask_team", "offer_knowledge", "suggest_knowledge", "draft_answer"]);
const workerAuditRefusal = z.object({
  tool: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/),
  check: z.enum(["isolation_policy", "isolation_guard", "session_profile"]),
}).strict();

export function resolveMcpExecutionOptions(_app: FastifyInstance, options: McpHostOptions): McpHostOptions {
  return { ...options, app: _app };
}

export function registerMcpHostRoutes(app: FastifyInstance, options: McpHostOptions): void {
  const executionOptions = resolveMcpExecutionOptions(app, options);
  app.post<{ Params: { tool: string } }>("/api/mcp/host/:tool", async (request, reply) => {
    const token = extractBearerToken(request.headers.authorization);
    const relay = request.headers["x-soulstream-session-authorization"];
    const relayToken = extractBearerToken(relay);
    const relayAuth = relay === undefined ? undefined : verifyServiceBearerAuthorization(request.headers.authorization, {
      configuredToken: options.authBearerToken, environment: options.environment, nodeCredentials: options.nodeCredentials,
    });
    if (relay !== undefined && (!relayToken || !relayAuth?.ok || !isWorkerRequest(request.headers, relayAuth)))
      return reply.code(401).send({ detail: "Invalid sandbox relay credential" });
    const restricted = relayToken && token ? verifySandboxSessionMcpToken(relayToken, token) : undefined;
    if (restricted && !restricted.ok) return reply.code(401).send({ detail: "Invalid session credential" });
    const system = systemBearer(request, options.systemBearerToken);
    if (system === "denied") return reply.code(403).send({ isError: true, detail: "System token cannot act as a session" });
    const authorization = relayAuth ?? (system ? { ok: true as const, principal: undefined, developmentBypass: false } : verifyServiceBearerAuthorization(request.headers.authorization, {
      configuredToken: options.authBearerToken,
      environment: options.environment,
      nodeCredentials: options.nodeCredentials,
    }));
    if (!authorization.ok) return reply.code(authorization.statusCode).send({ detail: { error: { code: "UNAUTHORIZED", message: `bearer token is ${authorization.reason}` } } });
    if (!restricted?.ok && !authorization.principal && request.headers["x-soulstream-agent-session-id"] !== undefined)
      return reply.code(403).send({ isError: true, detail: "Agent session header is not a worker credential" });
    const parsed = requestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(422).send({ detail: { error: { code: "INVALID_MCP_REQUEST", message: parsed.error.message } } });
    const definition = findMcpTool(request.params.tool);
    const auditRefusal = request.params.tool === "worker_audit_refusal";
    const worker = request.params.tool === "worker_scope" || auditRefusal;
    const developmentScope = !auditRefusal && worker && options.environment === "development"
      && authorization.developmentBypass === true
      && ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.raw.socket.remoteAddress ?? "")
      && Object.keys(parsed.data.args).length === 1
      && typeof parsed.data.args.startup === "boolean"
      && request.headers["x-soulstream-agent-session-id"] === undefined;
    if (worker && (system || restricted?.ok || (!developmentScope && !isWorkerRequest(request.headers, authorization)) || request.headers["x-soulstream-node-id"] !== parsed.data.context.node_id))
      return reply.code(403).send({ detail: "Worker credential required" });
    if (!definition && !worker) return reply.code(404).send({ detail: { error: { code: "MCP_TOOL_NOT_FOUND", message: `unknown tool: ${request.params.tool}` } } });
    if (restricted?.ok && !restrictedSessionTools.has(request.params.tool) && !summaryReadTools.has(request.params.tool))
      return reply.code(403).send({ detail: "Tool unavailable to restricted sessions" });
    const { args, context } = parsed.data;
    const sessionId = restricted?.ok ? restricted.sessionId : context.caller_session_id?.trim() ?? null;
    const header = request.headers["x-soulstream-agent-session-id"];
    const nodeId = authorization.principal?.node_id ?? context.node_id;
    let requestOptions = executionOptions;
    let callerInfo: Record<string, unknown> = { source: "system" };
    const systemCaller = !restricted?.ok && (system === "system" || await isLegacySystemRequest(request, authorization, options.legacyServiceAccess, options.single));
    if (worker || !systemCaller) {
      if (!sessionId || (header !== undefined && header !== sessionId))
        return reply.code(403).send({ isError: true, detail: "Caller session required" });
      const session = await options.cluster.readSession(sessionId);
      if (!session?.node_id || session.node_id !== context.node_id || nodeId !== session.node_id ||
          (relayAuth && request.headers["x-soulstream-node-id"] !== session.node_id))
        return reply.code(403).send({ isError: true, detail: "Caller node mismatch" });
      if (restricted?.ok && !isSessionActive({ status: session.status ?? null }))
        return reply.code(401).send({ detail: "Session credential is inactive" });
      if (developmentScope) return reply.send({ admin: true });
      const owner = await options.resolveSessionOwner?.(sessionId);
      if (!owner) {
        options.audit?.recordRefusal?.({
          action: `mcp.${request.params.tool}`, channel: worker ? "worker" : "mcp",
          agentSessionId: sessionId, agentProfileId: session.agent_id ?? undefined,
          requestId: request.id, reason: "session_owner_required",
        });
        return reply.code(403).send({ isError: true, detail: "Session owner required" });
      }
      if (owner.access?.restricted && ["list_turn_usage", "summarize_turn_usage"].includes(request.params.tool))
        return reply.code(403).send({ detail: "Tool unavailable to restricted sessions" });
      if (restricted?.ok) {
        const available = owner.summaryRun ? summaryReadTools : restrictedSessionTools;
        if (!available.has(request.params.tool))
          return reply.code(403).send({ detail: "Tool unavailable to restricted sessions" });
        if (!owner.access?.restricted || !session.agent_id)
          return reply.code(403).send({ detail: "Restricted session access required" });
        const profile = await options.cluster.centralAgentProfiles.repository.get(session.agent_id);
        const permits = (entry: string) => matchesSoulstreamMcpTool(entry, request.params.tool);
        if (!profile || (profile.allowedTools && !profile.allowedTools.some(permits)) || profile.disallowedTools?.some(permits))
          return reply.code(403).send({ detail: "Tool unavailable to the session profile" });
      }
      if (auditRefusal) {
        const refusal = workerAuditRefusal.safeParse(args);
        if (!refusal.success) return reply.code(422).send({ detail: "Invalid audit refusal" });
        options.audit?.recordRefusal?.({
          action: `mcp.${refusal.data.tool}`,
          channel: "worker",
          agentSessionId: sessionId,
          agentProfileId: session.agent_id ?? undefined,
          agentOwnerUserId: owner.agentOwnerUserId ?? undefined,
          invokerChain: owner.invokerChain,
          reason: refusal.data.check,
          requestId: request.id,
        }, owner.ownerEmail);
        return reply.code(204).send();
      }
      if (worker) {
        try { return reply.send(await workerScope(options, owner, sessionId, args, nodeId)); }
        catch (error) {
          if (error instanceof SessionResourceAccessError && error.statusCode === 403) {
            options.audit?.recordRefusal?.({
              action: "mcp.worker_scope", channel: "worker", agentSessionId: sessionId,
              agentProfileId: session.agent_id ?? undefined, reason: error.code, requestId: request.id,
              agentOwnerUserId: owner.agentOwnerUserId ?? undefined,
              invokerChain: owner.invokerChain,
            }, owner.ownerEmail);
            return reply.code(403).send({ detail: "Worker access denied" });
          }
          throw error;
        }
      }
      requestOptions = {
        ...executionOptions,
        resolveSessionOwner: async (id, deliveryIds) => id === sessionId && !deliveryIds?.length
          ? owner
          : await options.resolveSessionOwner?.(id, deliveryIds) ?? null,
      };
      callerInfo = { source: "agent", agent_node: nodeId, agent_id: session.agent_id, ...(owner.ownerEmail && { email: owner.ownerEmail }) };
    }
    if (!definition) return reply.code(404).send();
    const controller = new AbortController();
    const onAborted = () => controller.abort();
    const onClosed = () => { if (!reply.raw.writableFinished) controller.abort(); };
    request.raw.once("aborted", onAborted);
    reply.raw.once("close", onClosed);
    try {
      const execute = async () => await executeMcpTool(requestOptions, definition.name, args, {
        principal: context.principal, callerSessionId: sessionId, nodeId,
        execution: restricted?.ok ? undefined : context.execution,
        callerInfo, ...(systemCaller && { systemCaller: true as const }),
        signal: controller.signal,
      });
      const service = options.externalLlm?.service;
      if (definition.name === "send_to_external_llm" && service) {
        try { return reply.send(await service.runWrite(execute)); }
        catch (error) {
          if ((error as { code?: string }).code !== "HANDOVER_RETRY") throw error;
          return reply.code(503).send({ detail: { error: { code: "HANDOVER_RETRY", message: "Subscription storage is moving; retry" } } });
        }
      }
      return reply.send(await execute());
    } finally {
      request.raw.removeListener("aborted", onAborted);
      reply.raw.removeListener("close", onClosed);
    }
  });
}
