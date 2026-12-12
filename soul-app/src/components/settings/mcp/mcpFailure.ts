import type { McpConfig } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import { mcpFailureText, type McpRequestFailure, type McpWriteAction } from '../../../../../packages/wire-schema/src/agent_profile_mcp_errors';
import { translate, translateShared } from '../../../i18n/appI18n';
import { readAdminFailure } from '../adminSettingsFailure';

export function mcpRequestFailure(cause: unknown): McpRequestFailure {
  const { status, code, serverMessage, message } = readAdminFailure(cause);
  return { status, code: code ?? '', message: serverMessage ? message : '' };
}

export function mcpWriteFailureText(cause: unknown, config: McpConfig | null, targetId: string | undefined, action: McpWriteAction) {
  const failure = mcpRequestFailure(cause);
  if (failure.status === undefined) return translate('mcp:requestFailed');
  if (failure.status === 403) return translate('mcp:adminOnly');
  return mcpFailureText(translateShared, failure, config, targetId, action);
}
