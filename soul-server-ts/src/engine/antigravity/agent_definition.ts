import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import type { Logger } from "pino";
import { parse, stringify } from "yaml";
import type { ResolvedMcpServer } from "../../mcp_config_service.js";
import {
  isSoulstreamInternalMcpServer, mergeSoulstreamAgentSessionHeader,
  normalizeSoulstreamInternalMcpUrl,
} from "../soulstream_internal_mcp.js";
import { ANTIGRAVITY_AGENT_TOOLS } from "./agent_tools.js";
import { ANTIGRAVITY_MCP_GATEWAY_CONFIG_ENV, type AntigravityMcpProxyLaunch } from "./mcp_schema_proxy_launch.js";
import { antigravityGatewayServerName, antigravityInternalServerName, type AntigravityMcpGatewayUpstream } from "./mcp_gateway.js";

export interface DefinitionOptions {
  agentId: string;
  agentSessionId: string;
  systemPrompt: string;
  stdioGateway?: AntigravityMcpProxyLaunch & { configPath: string };
  gateway?: { token: string; turn: string };
  resolvedMcpServers?: ResolvedMcpServer[];
  internalMcpUrl?: string;
  useMcp?: boolean;
  logger: Pick<Logger, "warn">;
  /** 제한 모드의 정의 `tools`. 없으면 ANTIGRAVITY_AGENT_TOOLS 전체. */
  tools?: readonly string[];
  /** 제한 모드의 PreToolUse 훅 파일 절대 경로 목록. */
  hooks?: readonly string[];
  /** 시스템 프롬프트 뒤에 붙일 본문(하위 에이전트 절). */
  bodySuffix?: string;
}

interface AntigravityMcpServer {
  name: string;
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
}

export function antigravityMcpServers(options: DefinitionOptions): AntigravityMcpServer[] {
  if (options.useMcp === false) return [];
  const servers: AntigravityMcpServer[] = [];
  for (const server of options.resolvedMcpServers ?? []) {
    const name = server.name;
    if (!name || !isSoulstreamInternalMcpServer({ name, type: server.type })) continue;
    if (!("url" in server) || !server.url) throw new Error(`Antigravity MCP server ${name} requires a URL`);
    if (!options.internalMcpUrl) throw new Error("Antigravity internal MCP URL is required");
    servers.push({ name: antigravityInternalServerName(options.agentId), url: normalizeSoulstreamInternalMcpUrl(options.internalMcpUrl),
      headers: mergeSoulstreamAgentSessionHeader(server.headers, options.agentSessionId) });
  }
  if (!antigravityMcpGatewayUpstreams(options).length) return servers;
  if (!options.gateway || !options.internalMcpUrl) {
    const launch = options.stdioGateway;
    if (!launch) throw new Error("Antigravity external MCP requires a gateway launch");
    servers.push({ name: antigravityGatewayServerName(options.agentId), command: launch.command, args: launch.args,
      env: { [ANTIGRAVITY_MCP_GATEWAY_CONFIG_ENV]: launch.configPath } });
    return servers;
  }
  servers.push({
    name: antigravityGatewayServerName(options.agentId),
    url: normalizeSoulstreamInternalMcpUrl(options.internalMcpUrl) + "/antigravity",
    headers: mergeSoulstreamAgentSessionHeader({
      Authorization: "Bearer " + options.gateway.token,
      "x-soulstream-gateway-turn": options.gateway.turn,
    }, options.agentSessionId),
  });
  return servers;
}

export function antigravityMcpGatewayUpstreams(options: {
  resolvedMcpServers?: ResolvedMcpServer[];
  useMcp?: boolean;
  disallowedTools?: readonly string[];
  logger: Pick<Logger, "warn">;
}): AntigravityMcpGatewayUpstream[] {
  if (options.useMcp === false) return [];
  const servers: AntigravityMcpGatewayUpstream[] = [];
  for (const server of options.resolvedMcpServers ?? []) {
    const name = server.name;
    if (!name) throw new Error("Antigravity MCP server name is required");
    if (isSoulstreamInternalMcpServer({ name, type: server.type })) continue;
    if (name.includes("__")) throw new Error(`Antigravity MCP server ${name} name must not contain "__"`);
    if (server.type === "sse") {
      options.logger.warn({ serverName: name }, "Antigravity skips unsupported SSE MCP server");
      continue;
    }
    const prefix = `mcp__${name}__`;
    const disabledTools = (options.disallowedTools ?? [])
      .filter(tool => tool.startsWith(prefix))
      .map(tool => tool.slice(prefix.length))
      .filter(tool => tool.length > 0);
    const disabled = disabledTools.length ? { disabled_tools: disabledTools } : {};
    if (server.type === "stdio") {
      if (!server.command || server.full_command) throw new Error(`Antigravity MCP server ${name} requires command and args`);
      servers.push({ name, upstream: {
        type: "stdio", command: server.command,
        ...(server.args !== undefined ? { args: server.args } : {}),
        ...(server.env !== undefined ? { env: server.env } : {}),
        ...(server.cwd !== undefined ? { cwd: server.cwd } : {}),
      }, ...disabled });
      continue;
    }
    if (!server.url) throw new Error(`Antigravity MCP server ${name} requires a URL`);
    servers.push({ name, upstream: { type: "streamable_http", url: server.url,
      ...(server.headers !== undefined ? { headers: server.headers } : {}) }, ...disabled });
  }
  return servers;
}

export async function writeAntigravityMcpGatewayConfig(path: string, upstreams: AntigravityMcpGatewayUpstream[]): Promise<void> {
  await writeFile(path, JSON.stringify({ version: 1, servers: upstreams }), { mode: 0o600 });
  await chmod(path, 0o600);
}

export function antigravityDefinitionName(agentSessionId: string): string {
  return `soulstream-${createHash("sha256").update(agentSessionId).digest("hex").slice(0, 24)}`;
}

/** The CLI grammar requires YAML frontmatter; these delimiters are not document separators. */
export function antigravityAgentDefinitionText(options: DefinitionOptions): { name: string; text: string } {
  const name = antigravityDefinitionName(options.agentSessionId);
  const frontmatter = stringify({ name, description: "Soulstream session instructions", mainAgent: true,
    subagent: false, tools: [...(options.tools ?? ANTIGRAVITY_AGENT_TOOLS)],
    ...(options.hooks ? { hooks: [...options.hooks] } : {}), mcpServers: antigravityMcpServers(options) });
  return { name, text: `---\n${frontmatter}---\n${options.systemPrompt}${options.bodySuffix ?? ""}\n` };
}

export async function writeAntigravityAgentDefinition(options: DefinitionOptions) {
  const { name, text } = antigravityAgentDefinitionText(options);
  const directory = join(homedir(), ".gemini", "config", "agents");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, `${name}.md`);
  await writeFile(file, text, { mode: 0o600 });
  await chmod(file, 0o600);
  return { directory, name, remove: async () => await rm(file, { force: true }) };
}

export interface ClaudeSubagentDefinition {
  name: string;
  description: string;
  tools: string[];
  body: string;
}

/** 프로필 작업 폴더의 `.claude/agents/*.md`를 agy 하위 정의의 재료로 읽는다. */
export async function readClaudeSubagentDefinitions(
  profileWorkspaceDir: string,
  logger: Pick<Logger, "warn">,
): Promise<ClaudeSubagentDefinition[]> {
  const directory = join(profileWorkspaceDir, ".claude", "agents");
  let files: string[];
  try {
    files = (await readdir(directory)).filter(name => name.endsWith(".md")).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const definitions: ClaudeSubagentDefinition[] = [];
  for (const file of files) {
    try {
      const text = await readFile(join(directory, file), "utf8");
      const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
      if (!match) throw new Error("missing YAML frontmatter");
      const frontmatter = parse(match[1]!) as Record<string, unknown> | null;
      const name = typeof frontmatter?.name === "string" ? frontmatter.name : file.replace(/\.md$/, "");
      const description = frontmatter?.description;
      if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new Error("invalid subagent name");
      if (typeof description !== "string" || description.trim() === "") {
        throw new Error("missing subagent description");
      }
      definitions.push({ name, description, tools: subagentToolNames(frontmatter?.tools), body: match[2]! });
    } catch (error) {
      logger.warn({ file, error: error instanceof Error ? error.message : String(error) },
        "Antigravity skips an unreadable Claude subagent definition");
    }
  }
  return definitions;
}

function subagentToolNames(tools: unknown): string[] {
  if (typeof tools === "string") return tools.split(",").map(name => name.trim()).filter(Boolean);
  if (Array.isArray(tools)) {
    return tools.filter((name): name is string => typeof name === "string")
      .map(name => name.trim()).filter(Boolean);
  }
  return [];
}

export interface AntigravitySubagentListing {
  name: string;
  description: string;
}

export function antigravitySubagentSection(entries: readonly AntigravitySubagentListing[]): string {
  if (entries.length === 0) return "";
  const lines = entries.map(entry =>
    `- ${entry.name}: ${entry.description.replace(/\s+/g, " ").trim()}`);
  return `\n## 하위 에이전트\n\ninvoke_subagent를 호출할 때 TypeName "research", Role에 아래 이름을 넣고 Prompt에는 작업만 쓴다. Workspace와 Model은 생략한다. 하위 에이전트 지침은 자동 주입된다.\n${lines.join("\n")}\n`;
}
