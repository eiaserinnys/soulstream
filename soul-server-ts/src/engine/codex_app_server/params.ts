import type { ResolvedMcpServer } from "../../mcp_config_service.js";
import type { EngineExecuteParams } from "../protocol.js";
import {
  isSoulstreamInternalMcpServer,
  mergeSoulstreamAgentSessionHeader,
  normalizeSoulstreamInternalMcpUrl,
} from "../soulstream_internal_mcp.js";
import { type JsonObject, type ThreadResumeParams, type ThreadStartParams, type TurnStartParams, toCodexUserInput } from "./protocol.js";

export function buildThreadStartParams(
  params: EngineExecuteParams,
  workspaceDir: string,
  resolvedMcpServers?: ResolvedMcpServer[],
  internalMcpUrl?: string,
  toolPolicyHooks?: JsonObject,
): ThreadStartParams {
  const model = normalizedModel(params.model);
  return {
    model,
    modelProvider: null,
    cwd: workspaceDir,
    runtimeWorkspaceRoots: [workspaceDir],
    approvalPolicy: "never",
    approvalsReviewer: null,
    sandbox: "danger-full-access",
    permissions: null,
    config: buildCodexConfig(
      resolvedMcpServers,
      params.agentSessionId,
      internalMcpUrl,
      params.disallowedTools,
      toolPolicyHooks,
    ),
    serviceName: "soul-server-ts",
    baseInstructions: params.systemPrompt ?? null,
    developerInstructions: null,
    personality: null,
    ephemeral: false,
    sessionStartSource: "startup",
    threadSource: "user",
    environments: null,
    dynamicTools: null,
    mockExperimentalField: null,
    experimentalRawEvents: false,
    persistExtendedHistory: false,
  };
}

export function buildThreadResumeParams(
  params: EngineExecuteParams,
  workspaceDir: string,
  resolvedMcpServers?: ResolvedMcpServer[],
  internalMcpUrl?: string,
  toolPolicyHooks?: JsonObject,
): ThreadResumeParams {
  return {
    threadId: params.resumeSessionId ?? "",
    history: null,
    path: null,
    model: normalizedModel(params.model),
    modelProvider: null,
    cwd: workspaceDir,
    runtimeWorkspaceRoots: [workspaceDir],
    approvalPolicy: "never",
    approvalsReviewer: null,
    sandbox: "danger-full-access",
    permissions: null,
    config: buildCodexConfig(
      resolvedMcpServers,
      params.agentSessionId,
      internalMcpUrl,
      params.disallowedTools,
      toolPolicyHooks,
    ),
    baseInstructions: params.systemPrompt ?? null,
    developerInstructions: null,
    personality: null,
    excludeTurns: false,
    persistExtendedHistory: false,
  };
}

export function buildTurnStartParams(
  threadId: string,
  params: EngineExecuteParams,
  workspaceDir: string,
): TurnStartParams {
  const model = normalizedModel(params.model);
  return {
    threadId,
    input: toCodexUserInput({
      prompt: params.prompt,
      imageAttachmentPaths: params.imageAttachmentPaths,
    }),
    responsesapiClientMetadata: null,
    environments: null,
    cwd: workspaceDir,
    runtimeWorkspaceRoots: [workspaceDir],
    approvalPolicy: "never",
    approvalsReviewer: null,
    sandboxPolicy: { type: "dangerFullAccess" },
    permissions: null,
    model,
    effort: params.reasoningEffort ?? null,
    summary: null,
    personality: null,
    outputSchema: null,
    collaborationMode: null,
  };
}

export function selectCodexMcpServers(
  servers: ResolvedMcpServer[] | undefined,
): {
  supportedServers: ResolvedMcpServer[] | undefined;
  skippedSseServers: ResolvedMcpServer[];
} {
  if (servers === undefined) {
    return {
      supportedServers: undefined,
      skippedSseServers: [],
    };
  }

  const supportedServers: ResolvedMcpServer[] = [];
  const skippedSseServers: ResolvedMcpServer[] = [];
  for (const server of servers) {
    if (server.type === "sse") {
      skippedSseServers.push(server);
    } else {
      supportedServers.push(server);
    }
  }
  return { supportedServers, skippedSseServers };
}

function normalizedModel(model: string | null | undefined): string | null {
  if (!model) return null;
  const trimmed = model.trim();
  return trimmed ? trimmed : null;
}

const SUPPRESSED_CODEX_APP_IDS = [
  "asdk_app_6a74211194808191a5ef4210baa70013",
  "asdk_app_6a5b6e5b305481918729569f7881be5d",
] as const;

function buildSuppressedCodexApps(): JsonObject {
  const apps: JsonObject = {};
  for (const appId of SUPPRESSED_CODEX_APP_IDS) {
    apps[appId] = { enabled: false };
  }
  return apps;
}

function buildCodexConfig(
  servers: ResolvedMcpServer[] | undefined,
  agentSessionId: string | undefined,
  internalMcpUrl: string | undefined,
  disallowedTools: string[] | undefined,
  toolPolicyHooks: JsonObject | undefined,
): JsonObject | null {
  const { supportedServers } = selectCodexMcpServers(servers);
  const base = { apps: buildSuppressedCodexApps(), ...(toolPolicyHooks ? { hooks: toolPolicyHooks } : {}) };
  if (supportedServers === undefined) return base;

  const mcpServers: JsonObject = {};
  for (const server of supportedServers) {
    const name = server.name?.trim();
    if (!name) {
      throw new Error("Resolved MCP profile server requires a name");
    }
    if (mcpServers[name]) {
      throw new Error(`Codex MCP profile contains duplicate server name: ${name}`);
    }
    const serverToolPrefix = `mcp__${name}__`;
    const disabledTools = (disallowedTools ?? [])
      .filter((tool) => tool.startsWith(serverToolPrefix))
      .map((tool) => tool.slice(serverToolPrefix.length))
      .filter((tool) => tool.length > 0);
    const disabledToolsConfig = disabledTools.length > 0
      ? { disabled_tools: disabledTools }
      : {};

    if (server.type === "stdio") {
      if (!server.command) {
        throw new Error(
          `Codex MCP stdio server ${name} requires command; full_command is unsupported`,
        );
      }
      mcpServers[name] = {
        command: server.command,
        ...(server.args ? { args: server.args } : {}),
        ...(server.env ? { env: server.env } : {}),
        ...(server.cwd ? { cwd: server.cwd } : {}),
        enabled: true,
        ...disabledToolsConfig,
      };
      continue;
    }

    const soulstreamOwned = isSoulstreamInternalMcpServer({
      name,
      type: server.type,
    });
    if (soulstreamOwned && !internalMcpUrl) {
      throw new Error(
        "Soulstream internal HTTP MCP server requires a node-local internalMcpUrl",
      );
    }
    const callerSessionId = agentSessionId?.trim();
    if (soulstreamOwned && !callerSessionId) {
      throw new Error(
        "Soulstream internal HTTP MCP server requires an agentSessionId",
      );
    }
    const headers = soulstreamOwned && callerSessionId
      ? mergeSoulstreamAgentSessionHeader(server.headers, callerSessionId)
      : server.headers;
    mcpServers[name] = {
      url: soulstreamOwned
        ? normalizeSoulstreamInternalMcpUrl(internalMcpUrl!)
        : server.url,
      ...(headers ? { http_headers: headers } : {}),
      enabled: true,
      ...disabledToolsConfig,
    };
  }
  return { mcp_servers: mcpServers, ...base };
}
