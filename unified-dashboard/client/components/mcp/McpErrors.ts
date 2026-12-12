import type { createI18n } from "@soulstream/i18n";
import { McpApiError } from "../../lib/mcp-api";
import type { McpConfig } from "../../../../packages/wire-schema/src/agent_profile_mcp";
import { mcpFailureAction, mcpFailureText, type McpErrorAction, type McpWriteAction } from "../../../../packages/wire-schema/src/agent_profile_mcp_errors";
import type { DeleteTarget } from "./McpDialogs";

export class PartialProfileSaveError extends Error {}

export function mcpErrorAction(error: unknown): McpErrorAction {
  return error instanceof McpApiError ? mcpFailureAction(error) : null;
}

export function errorText(
  t: ReturnType<typeof createI18n>["t"],
  error: unknown,
  config: McpConfig | null,
  target: DeleteTarget | null,
  action: McpWriteAction = "save",
): string {
  if (error instanceof PartialProfileSaveError)
    return t("mcp.partialProfileSave");
  if (!(error instanceof McpApiError))
    return t("mcp.requestFailed");
  return mcpFailureText((key, options) => t(key, options ?? {}), error, config, target?.id, action);
}
