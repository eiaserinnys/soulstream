import { translate } from '../../i18n/appI18n';

const invalidRequestKeys = new Map([
  ['account_id', 'invalidAccountId'],
  ['account_patch', 'invalidPatch'],
  ['login_request', 'invalidLogin'],
  ['login_code', 'invalidCode'],
]);

const accountErrorKeys = new Map([
  ['account_exists', 'accountExists'],
  ['account_identity_mismatch', 'identityMismatch'],
  ['account_not_found', 'accountNotFound'],
  ['login_not_found', 'loginNotFound'],
  ['login_flow_required', 'loginRequired'],
  ['login_in_progress', 'loginInProgress'],
  ['login_session_conflict', 'loginInProgress'],
  ['login_not_ready', 'loginNotReady'],
  ['invalid_code', 'invalidCode'],
  ['invalid_login_code', 'invalidCode'],
  ['node_not_connected', 'nodeOffline'],
  ['claude_account_pool_unsupported', 'poolUnsupported'],
  ['node_command_timeout', 'nodeRequestFailed'],
  ['node_command_failed', 'nodeRequestFailed'],
  ['node_command_rejected', 'requestRejected'],
  ...['account_update_failed', 'account_delete_failed', 'login_spawn_failed', 'login_stdin_failed',
    'login_process_failed', 'auth_status_failed', 'account_uuid_missing', 'login_verification_failed',
    'login_timed_out', 'login_flow_failed'].map(code => [code, 'requestRejected'] as const),
]);

export function claudeAccountErrorMessage(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { code, reason, message } = value as Record<string, unknown>;
  const key = code === 'invalid_request' && typeof reason === 'string'
    ? invalidRequestKeys.get(reason)
    : typeof code === 'string' ? accountErrorKeys.get(code) : undefined;
  if (key) return translate(`accounts:claude.${key}`);
  return typeof message === 'string' && message.trim() ? message : undefined;
}

export function claudeAccountRequestError(cause: unknown): string | undefined {
  if (!cause || typeof cause !== 'object' || !('body' in cause)) return undefined;
  const { body } = cause;
  if (typeof body !== 'string' || !body.trim()) return undefined;
  try {
    return claudeAccountErrorMessage(JSON.parse(body));
  } catch {
    return body.trimStart().startsWith('<') ? undefined : body;
  }
}
