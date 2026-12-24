import type { McpRuntime } from "../runtime.js";

import { SELF_IDENTITY } from "./identity.js";
import type { ProbeStatus } from "./types.js";

interface ConfigReflectionEntry {
  key: string;
  status: ProbeStatus;
  source: "runtime" | "env" | "default" | "derived";
  required: boolean;
  sensitive: boolean;
  value?: string | number | boolean | string[];
  redacted?: boolean;
  reason?: string;
}

export function buildConfigReflection(runtime: McpRuntime): ConfigReflectionEntry[] {
  return [
    {
      key: "SOULSTREAM_NODE_ID",
      status: runtime.nodeId ? "present" : "missing",
      source: "runtime",
      required: true,
      sensitive: false,
      value: runtime.nodeId,
    },
    {
      key: "AGENTS_CONFIG_PATH",
      status: "present",
      source: "runtime",
      required: false,
      sensitive: false,
      value: runtime.agentsConfigPath,
    },
    envEntry(runtime, "SOULSTREAM_UPSTREAM_URL", { required: true, sensitive: false }),
    envEntry(runtime, "CLAUDE_SESSION_RUNTIME_V2_ENABLED", {
      required: false,
      sensitive: false,
      defaultValue: "true",
    }),
    envEntry(runtime, "MCP_ENABLED", { required: false, sensitive: false, defaultValue: "false" }),
    envEntry(runtime, "WORKTREE_MCP_ENABLED", {
      required: false,
      sensitive: false,
      defaultValue: "false",
    }),
    envEntry(runtime, "WORKTREE_CREATE_TIMEOUT_MS", {
      required: false,
      sensitive: false,
      defaultValue: "120000",
    }),
    envEntry(runtime, "WORKTREE_PROJECTS_ROOT", {
      required: false,
      sensitive: false,
    }),
    envEntry(runtime, "MCP_PATH", { required: false, sensitive: false, defaultValue: "/mcp" }),
    envEntry(runtime, "MCP_INTERNAL_PORT", {
      required: false,
      sensitive: false,
      defaultValue: "PORT+1 (derived)",
    }),
    envEntry(runtime, "MCP_REQUIRE_AUTH", {
      required: false,
      sensitive: false,
      defaultValue: "false",
    }),
    {
      key: "orch_http_base_url",
      status: runtime.orch ? "present" : "not_configured",
      source: "derived",
      required: false,
      sensitive: false,
      value: runtime.orch?.baseUrl,
      reason: runtime.orch
        ? "derived from SOULSTREAM_UPSTREAM_URL"
        : "orchestrator proxy config was not injected into McpRuntime",
    },
    {
      key: "mcp_capability_count",
      status: "present",
      source: "runtime",
      required: true,
      sensitive: false,
      value: SELF_IDENTITY.capabilities.length,
    },
  ];
}

type ConfigReflectionValue = string | number | boolean | string[];

function envEntry(
  runtime: McpRuntime,
  key: string,
  params: { required: boolean; sensitive: boolean; defaultValue?: string },
): ConfigReflectionEntry {
  const source = runtime.effectiveEnv
    ? runtime.effectiveEnv as unknown as Readonly<Record<string, unknown>>
    : process.env;
  const value = source[key];
  if (isReflectionValue(value)) {
    return {
      key,
      status: "present",
      source: "env",
      required: params.required,
      sensitive: params.sensitive,
      value: params.sensitive ? undefined : value,
      redacted: params.sensitive,
    };
  }
  if (params.defaultValue !== undefined) {
    return {
      key,
      status: "present",
      source: "default",
      required: params.required,
      sensitive: params.sensitive,
      value: params.defaultValue,
    };
  }
  return {
    key,
    status: params.required ? "missing" : "not_configured",
    source: "env",
    required: params.required,
    sensitive: params.sensitive,
  };
}

function isReflectionValue(value: unknown): value is ConfigReflectionValue {
  if (typeof value === "string") return value.length > 0;
  if (typeof value === "number" || typeof value === "boolean") return true;
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}
