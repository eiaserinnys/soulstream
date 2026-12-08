import type { NodeGitError, NodeGitSshCheckResult } from '../generated/typescript/index';
import { isRecord } from './json_record';

export type {
  NodeGitCloneJob,
  NodeGitError,
  NodeGitRepoSummary,
  NodeGitSetupSnapshot,
  NodeGitSshCheckResult,
} from '../generated/typescript/index';

type Field = NonNullable<NodeGitError['field']>;

const FIELDS: readonly string[] = ['name', 'email', 'host', 'url', 'repo_name'];

/** 실패 응답 본문 {code, message, field?}에서 화면이 쓰는 칸을 읽는다. */
export function readNodeGitError(payload: unknown): { code: string; field: Field | null } {
  const code = isRecord(payload) && typeof payload.code === 'string' ? payload.code : 'request_failed';
  const field = isRecord(payload) && typeof payload.field === 'string' && FIELDS.includes(payload.field)
    ? payload.field as Field
    : null;
  return { code, field };
}

/** 키는 accounts 사전 안의 경로다. 사전 이름을 붙이는 법은 화면마다 다르다. */
const FIELD_KEY: Record<Field, string> = {
  name: 'git.invalidName',
  email: 'git.invalidEmail',
  host: 'git.invalidHost',
  url: 'git.invalidUrl',
  repo_name: 'git.invalidRepoName',
};

const CODE_KEY: Record<string, string> = {
  node_not_connected: 'git.offline',
  node_git_unsupported: 'git.updateNode',
  node_command_timeout: 'git.commandTimeout',
  node_command_failed: 'git.commandFailed',
  node_command_rejected: 'git.commandRejected',
  ssh_key_exists: 'git.sshKeyExists',
  ssh_key_create_failed: 'git.sshKeyCreateFailed',
  ssh_not_installed: 'git.sshMissing',
  git_not_installed: 'git.gitMissing',
  repo_exists: 'git.repoExists',
  clone_busy: 'git.cloneBusy',
  clone_not_found: 'git.cloneNotFound',
  projects_root_unavailable: 'git.rootUnavailable',
  clone_timeout: 'git.cloneTimeout',
  auth_failed: 'git.authFailed',
  repo_not_found: 'git.repoNotFound',
  unreachable: 'git.repoUnreachable',
  clone_failed: 'git.cloneFailed',
};

const SSH_CHECK_REASON_KEY: Record<Exclude<NodeGitSshCheckResult['reason'], 'connected'>, string> = {
  auth_failed: 'git.sshAuthFailed',
  unreachable: 'git.hostUnreachable',
  host_key_mismatch: 'git.hostKeyMismatch',
  failed: 'git.sshCheckFailed',
};

/** 요청 오류와 클론 작업 오류의 문구 키. 입력 칸 오류는 칸 이름을 붙여 말한다. */
export function nodeGitErrorKey(error: { code: string; field?: Field | null }): string {
  if (error.code === 'invalid_request' && error.field && Object.hasOwn(FIELD_KEY, error.field)) {
    return FIELD_KEY[error.field];
  }
  return Object.hasOwn(CODE_KEY, error.code) ? CODE_KEY[error.code] : 'git.requestFailed';
}

export function nodeGitSshCheckErrorKey(reason: NodeGitSshCheckResult['reason']): string {
  return reason === 'connected' ? 'git.sshCheckFailed' : SSH_CHECK_REASON_KEY[reason];
}
