import {
  readNodeGitError,
  type NodeGitCloneJob,
  type NodeGitSetupSnapshot,
  type NodeGitSshCheckResult,
} from '../../../packages/wire-schema/src/node_git';
import { ApiHttpError, type ApiRequestContext } from './clientCore';

/** 화면이 문구를 고르는 데 쓰는 요청 실패. status 0은 응답을 받지 못한 경우다. */
export type NodeGitFailure = { status: number } & ReturnType<typeof readNodeGitError>;

export function nodeGitFailureOf(error: unknown): NodeGitFailure {
  if (!(error instanceof ApiHttpError)) return { status: 0, code: 'node_command_failed', field: null };
  let payload: unknown = null;
  try { payload = JSON.parse(error.body); } catch { payload = null; }
  return { status: error.status, ...readNodeGitError(payload) };
}

const gitPath = (nodeId: string) => `/api/nodes/${encodeURIComponent(nodeId)}/git`;

export function createNodeGitEndpoints({ base, authFetch, readJson }: ApiRequestContext) {
  const call = <T>(path: string, operation: string, method = 'GET', body?: unknown): Promise<T> =>
    authFetch(`${base}${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    }).then((response) => readJson<T>(response, operation));
  return {
    getNodeGit: (nodeId: string) => call<NodeGitSetupSnapshot>(gitPath(nodeId), 'getNodeGit'),
    updateNodeGitIdentity: (nodeId: string, input: { name: string; email: string }) =>
      call<NodeGitSetupSnapshot>(`${gitPath(nodeId)}/identity`, 'updateNodeGitIdentity', 'PUT', input),
    createNodeGitSshKey: (nodeId: string) =>
      call<NodeGitSetupSnapshot>(`${gitPath(nodeId)}/ssh-key`, 'createNodeGitSshKey', 'POST'),
    checkNodeGitSsh: (nodeId: string, host: string) =>
      call<NodeGitSshCheckResult>(`${gitPath(nodeId)}/ssh-check`, 'checkNodeGitSsh', 'POST', { host }),
    startNodeGitClone: (nodeId: string, input: { url: string; repo_name?: string }) =>
      call<NodeGitCloneJob>(`${gitPath(nodeId)}/clones`, 'startNodeGitClone', 'POST', input),
    getNodeGitClone: (nodeId: string, cloneId: string) =>
      call<NodeGitCloneJob>(`${gitPath(nodeId)}/clones/${encodeURIComponent(cloneId)}`, 'getNodeGitClone'),
  };
}
