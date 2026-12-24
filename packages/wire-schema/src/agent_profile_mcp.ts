export type McpServerIcon =
  | { kind: "brand"; slug: string; hex: string }
  | { kind: "symbol"; name: string; color: string }
  | { kind: "upload"; ref: string; content_hash: string; url?: string };
export type McpType = "stdio" | "streamable_http" | "sse";
export type Definition = {
  name?: string;
  type: McpType;
  config: Record<string, unknown>;
};
export type McpTestInput = { node_id: string } & (
  | { server_id: string }
  | { draft_server: Definition & { id: string; node_scope: string[]; node_overrides?: Record<string, Definition> }; inline_secrets?: Record<string, string> }
);
export type McpTestResult =
  | { ok: true; latency_ms: number; server_info?: { name: string; version: string }; tool_count: number; tools: string[] }
  | { ok: false; latency_ms: number; error_stage: "config" | "connect" | "initialize" | "list_tools" | "timeout"; error_message: string };
export type McpServer = Omit<Definition, "name"> & {
  id: string;
  name: string | null;
  node_scope: string[];
  node_overrides: Record<string, Definition>;
  icon: McpServerIcon | null;
  version: number;
};
export type McpProfile = {
  id: string;
  name: string | null;
  description: string | null;
  mcp_servers: string[];
  hosted_tools: unknown[];
  node_scope: string[];
  version: number;
};
export type McpSecret = {
  name: string;
  updated_at: string | null;
  servers: string[];
  profiles: string[];
};
export type McpBinding = {
  agent_id: string;
  node_id: string;
  mcp_profile_id: string;
  version: number;
};
export type McpConfig = {
  current_revision: number;
  servers: McpServer[];
  profiles: McpProfile[];
  secrets: McpSecret[];
  bindings: McpBinding[];
  managed_nodes: {
    node_id: string;
    connected: boolean;
    central_sync_supported: boolean;
    applied_revision: number;
    ack: { revision: number } | null;
  }[];
};
export type McpBindingInput = {
  node_ids: string[];
  mcp_profile_id: string | null;
  expected_version?: number;
  expected_revision?: number;
  fork?: boolean;
};

export const mcpProfileName = (config: McpConfig, id: string) => {
  const profile = config.profiles.find((item) => item.id === id);
  if (!profile?.name) return id;
  return config.profiles.filter((other) => other.name === profile.name).length > 1 ? id : profile.name;
};

/** 값 문자열 안의 `{{secret:이름}}`, `{{env:이름}}` 참조. 접두어(Bearer 등)가 붙어 있어도 찾는다. */
export function mcpStringReference(value: string): { kind: "secret" | "env"; name: string } | null {
  const match = /\{\{(secret|env):([^}]*)\}\}/.exec(value);
  return match ? { kind: match[1] as "secret" | "env", name: match[2]! } : null;
}

export function isMcpVersionConflict(error: { code: string }): boolean {
  return error.code.endsWith("_VERSION_CONFLICT") || error.code === "MCP_REVISION_CONFLICT";
}

export const mcpBindingOf = (config: McpConfig | null, agentId: string, nodeId: string): McpBinding | undefined =>
  config?.bindings.find((binding) => binding.agent_id === agentId && binding.node_id === nodeId);

/** 저장된 연결과 다르게 고른 관리 노드. */
export function changedMcpNodeIds(config: McpConfig | null, agentId: string, choices: Record<string, string>): string[] {
  if (!config) return [];
  return config.managed_nodes.map((node) => node.node_id)
    .filter((nodeId) => nodeId in choices && choices[nodeId] !== (mcpBindingOf(config, agentId, nodeId)?.mcp_profile_id ?? ""));
}

/** 같은 프로필을 고른 노드끼리 묶는다. 묶음 순서는 노드 순서를 따른다. */
export function groupMcpNodesByProfile(nodeIds: readonly string[], choices: Record<string, string>): [string, string[]][] {
  const groups = new Map<string, string[]>();
  for (const nodeId of nodeIds) groups.set(choices[nodeId]!, [...groups.get(choices[nodeId]!) ?? [], nodeId]);
  return Array.from(groups);
}

/** 묶음 노드 중 첫 바인딩의 version은 expected_version이 되고, 없으면 뺀다. */
export function mcpBindingBody(base: McpConfig, agentId: string, nodeIds: string[], profileId: string, fork = false): McpBindingInput {
  const version = nodeIds.map((nodeId) => mcpBindingOf(base, agentId, nodeId)?.version).find((value) => value !== undefined);
  return {
    node_ids: nodeIds,
    mcp_profile_id: profileId || null,
    ...(version === undefined ? {} : { expected_version: version }),
    expected_revision: base.current_revision,
    ...(fork ? { fork: true } : {}),
  };
}

/** 저장 응답으로 확정값을 바꾼다. 응답에 빠진 노드의 version은 앞 값에 1을 더한다. */
export function applyMcpBindingWrite(
  base: McpConfig,
  agentId: string,
  nodeIds: string[],
  profileId: string,
  response: { current_revision: number; bindings: McpBinding[] },
): McpConfig {
  const kept = base.bindings.filter((binding) => binding.agent_id !== agentId || !nodeIds.includes(binding.node_id));
  const written = profileId ? nodeIds.map((nodeId) => response.bindings.find((binding) => binding.node_id === nodeId)
    ?? { agent_id: agentId, node_id: nodeId, mcp_profile_id: profileId, version: (mcpBindingOf(base, agentId, nodeId)?.version ?? 0) + 1 }) : [];
  return { ...base, current_revision: response.current_revision, bindings: [...kept, ...written] };
}

export const ATOM_INSTRUCTION_SECRET_NAME = "atom-instruction-key";

/** Returns a safe reason, never the credential or the matched field value. */
export function sandboxMcpRefusal(
  id: string,
  type: string,
  values: unknown,
  reservedNames: ReadonlySet<string>,
  reservedValues: readonly string[],
): string | undefined {
  if (type === "stdio") return "stdio transport";
  if (id === "atom") return "shared Atom entry";

  function hasHostCredential(value: unknown): boolean {
    if (typeof value === "string") {
      let decoded = value;
      try { decoded = decodeURIComponent(value); } catch { /* Literal value. */ }
      return [value, decoded].some(text =>
        reservedNames.has(text) || /\{\{env:|\$\{[A-Za-z_][A-Za-z0-9_]*(?:[:}])/i.test(text) ||
        [...text.matchAll(/\{\{secret:([^}]+)\}\}/g)].some(match => reservedNames.has(match[1]!)) ||
        reservedValues.some(secret => secret.length > 0 && text.includes(secret)),
      );
    }
    if (!value || typeof value !== "object") return false;
    if ("env" in value && typeof value.env === "string") return true;
    return Object.values(value).some(hasHostCredential);
  }

  return hasHostCredential(values) ? "contains or references a host credential" : undefined;
}

export function hostMcpCredentialValues(env: Record<string, string | undefined>): string[] {
  return Object.entries(env).flatMap(([name, value]) =>
    // Manual upgrades can retain this obsolete on/off setting in .env.orch.
    value && name.toUpperCase() !== "LEGACY_SERVICE_TOKEN_ACCESS" &&
    /token|secret|password|credential|authorization|database_url|(?:^|_)key(?:_|$)|apikey/i.test(name)
      ? [value]
      : [],
  );
}
