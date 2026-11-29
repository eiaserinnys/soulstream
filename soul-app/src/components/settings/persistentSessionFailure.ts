import { translate } from '../../i18n/appI18n';
import { ApiHttpError } from '../../api/clientCore';

export interface PersistentSessionFailure {
  /** User-facing reason, including the original error when no code matches. */
  text: string;
  /** Set only for PERSISTENT_REGISTRATION_FAILED: the plain session exists, registration did not finish. */
  createdSession: { session_id: string; display_name: string | null } | null;
  /** The POST answer never arrived, so the session may exist without us knowing its id. */
  responseLost: boolean;
}

type ErrorBody = {
  error?: { code?: unknown; message?: unknown };
  created_session?: { session_id?: unknown; display_name?: unknown };
};

const CODE_TEXT: Record<string, string> = {
  get INVALID_REQUEST() { return translate('app-settings:persistentSessionFailure.couldntSaveCheckTheNameAndDefault'); },
  get INVALID_MODEL_PRESET() { return translate('app-settings:persistentSessionFailure.thisModelIsUnavailableChooseAnotherModel'); },
  get UNSUPPORTED_REASONING_EFFORT() { return translate('app-settings:persistentSessionFailure.thisModelDoesntSupportTheseSettingsChoose'); },
  get SESSION_NOT_FOUND() { return translate('app-settings:persistentSessionFailure.persistentAgentSessionNotFoundReloadThe'); },
  get NOT_PERSISTENT() { return translate('app-settings:persistentSessionFailure.theSessionIsAlreadyNonPersistentReload'); },
  get NODE_UNAVAILABLE() { return translate('app-settings:persistentSessionFailure.couldntConnectToTheSessionsNode'); },
  get NODE_COMMAND_TIMEOUT() { return translate('accounts:git.commandTimeout'); },
  get PERSISTENT_REGISTRATION_FAILED() { return translate('app-settings:persistentSessionFailure.couldntRegisterThePersistentSession'); },
};

function parseBody(text: string): ErrorBody | null {
  try { const body = JSON.parse(text); return body && typeof body === 'object' ? body as ErrorBody : null; } catch { return null; }
}

/** Reads the `{ error: { code, message } }` shape the persistent session routes answer with. */
export function describePersistentFailure(cause: unknown, op: 'load' | 'save' | 'create' | 'release' | 'instruction'): PersistentSessionFailure {
  const http = cause instanceof ApiHttpError ? cause : null;
  const body = http ? parseBody(http.body) : null;
  const code = typeof body?.error?.code === 'string' ? body.error.code : null;
  const created = body?.created_session;
  const createdSession = code === 'PERSISTENT_REGISTRATION_FAILED' && typeof created?.session_id === 'string'
    ? { session_id: created.session_id, display_name: typeof created.display_name === 'string' ? created.display_name : null }
    : null;
  const message = typeof body?.error?.message === 'string'
    ? body.error.message
    : cause instanceof Error ? cause.message : String(cause);
  let text = code === 'INVALID_REQUEST' && op === 'instruction'
    ? translate('app-settings:persistentSessionFailure.checkTheStandingInstructions')
    : (code && CODE_TEXT[code]) || (message.trim() ? message : translate('ui:chat.unknownError'));
  // Rename, settings and the model switch are saved one after another, so a server-side failure can leave part of them saved.
  if (op === 'save' && http && http.status >= 500) text += " " + translate('jobs:persistent.partialSave');
  return { text, createdSession, responseLost: op === 'create' && !http };
}
