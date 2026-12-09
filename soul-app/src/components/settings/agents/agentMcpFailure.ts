import { isMcpVersionConflict } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import { translate } from '../../../i18n/appI18n';
import { readAdminFailure } from '../adminSettingsFailure';

const CODE_TEXT: Record<string, string> = {
  MCP_NODE_NOT_MANAGED: 'mcp:nodeNotManaged',
  MCP_SERVER_OUT_OF_SCOPE: 'mcp:serverOutOfScope',
  MCP_PORTABLE_NODE: 'mcp:portableNode',
};

export const isMcpForbidden = (cause: unknown) => readAdminFailure(cause).status === 403;
export const isMcpUnavailable = (cause: unknown) => readAdminFailure(cause).status === 503;

/** 읽기와 미리보기 실패 문구. */
export function mcpRequestFailureText(cause: unknown): string {
  const { code, status } = readAdminFailure(cause);
  if (code && CODE_TEXT[code]) return translate(CODE_TEXT[code]!);
  if (status === 403) return translate('mcp:adminOnly');
  if (status === 404) return translate('mcp:requestTargetNotFound');
  if (status === 503) return translate('mcp:nodeUnavailable');
  return translate('mcp:requestFailed');
}

/** 저장 실패: 409는 충돌 문구와 새로 읽기, 그 밖에는 서버 문구. */
export function mcpSaveFailure(cause: unknown): { conflict: boolean; text: string } {
  const failure = readAdminFailure(cause);
  if (failure.status === 409) {
    return { conflict: true, text: translate(isMcpVersionConflict({ code: failure.code ?? '' }) ? 'mcp:saveConflict' : 'mcp:bindingConflict') };
  }
  return { conflict: false, text: failure.serverMessage ? failure.message : translate('mcp:requestFailed') };
}
