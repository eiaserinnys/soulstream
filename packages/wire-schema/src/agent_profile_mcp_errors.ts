import { isMcpVersionConflict, type McpConfig } from "./agent_profile_mcp";

/** react-i18next `t`처럼 점 표기 키(`mcp.x`)와 값을 받아 글을 돌려주는 번역 함수. */
export type McpTranslate = (key: string, options?: Record<string, unknown>) => string;

/** 웹 McpApiError와 앱 ApiHttpError를 각자 이 꼴로 바꿔 넘긴다. */
export type McpRequestFailure = { status?: number; code: string; message: string };

export type McpErrorAction = "reload" | "showProfiles" | null;
export type McpWriteAction = "save" | "delete" | "rollback";

export function mcpFailureAction(failure: McpRequestFailure): McpErrorAction {
  if (isMcpVersionConflict(failure)) return "reload";
  return failure.code === "MCP_SERVER_INUSE" ? "showProfiles" : null;
}

export function mcpFailureText(
  t: McpTranslate,
  failure: McpRequestFailure,
  config: McpConfig | null,
  targetId: string | undefined,
  action: McpWriteAction = "save",
): string {
  if (isMcpVersionConflict(failure)) {
    if (action === "delete") return t("mcp.deleteConflict");
    if (action === "rollback") return t("mcp.rollbackConflict");
    return t("mcp.saveConflict");
  }
  if (failure.code === "MCP_SERVER_INUSE") {
    const profiles = config?.profiles
        .filter((p) => p.mcp_servers.includes(targetId ?? ""))
        .map((p) => p.name || p.id) ?? [];
    const names = profiles.slice(0, 3).join(", ") || failure.message || t("mcp.requestFailedBrief");
    const rest = profiles.length > 3 ? " " + t("mcp.remainingCount", { count: profiles.length - 3 }) : "";
    return t("mcp.serverInUse", { profiles: names + rest });
  }
  if (failure.code === "MCP_PROFILE_INUSE") {
    const agents = config?.bindings
      .filter((binding) => binding.mcp_profile_id === targetId)
      .map((binding) => `${binding.agent_id} (${binding.node_id})`)
      .join(", ") || failure.message || t("mcp.requestFailedBrief");
    return t("mcp.profileInUse", { agents });
  }
  if (failure.code === "MCP_SECRET_INUSE") {
    const secret = config?.secrets.find((s) => s.name === targetId);
    return t("mcp.secretInUse", {
      servers: secret?.servers.join(", ") || t("mcp.none"),
      profiles: secret?.profiles.join(", ") || t("mcp.none"),
    });
  }
  if (failure.code === "MCP_SANDBOX_SERVER_INELIGIBLE" && failure.message) return failure.message;
  const messages: Record<string, string> = {
    MCP_DUPLICATE_SERVER_NAME: "mcp.duplicateTransportName",
    MCP_MIXED_SECRET_ENV_REF: "mcp.mixedReferences",
    MCP_INVALID_ICON: "mcp.invalidIcon",
    MCP_INVALID_ICON_UPLOAD: "mcp.invalidIconUpload",
    MCP_ROLLBACK_BROKEN_REFERENCE: "mcp.brokenRollbackReference",
  };
  return t(messages[failure.code] ?? "mcp.checkRequestAndRetry");
}

export function mcpRequestErrorText(failure: McpRequestFailure, t: McpTranslate): string {
  const codes: Record<string, string> = {
    MCP_NODE_NOT_MANAGED: "mcp.nodeNotManaged",
    MCP_SERVER_OUT_OF_SCOPE: "mcp.serverOutOfScope",
    MCP_PORTABLE_NODE: "mcp.portableNode",
  };
  if (codes[failure.code]) return t(codes[failure.code]);
  if (failure.status === 403) return t("mcp.adminOnly");
  if (failure.status === 404) return t("mcp.requestTargetNotFound");
  if (failure.status === 503) return /[가-힣]/.test(failure.message) ? failure.message : t("mcp.nodeUnavailable");
  return t("mcp.requestFailed");
}
