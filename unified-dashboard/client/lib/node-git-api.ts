import type { useTranslation } from "react-i18next";
import {
  nodeGitErrorKey,
  nodeGitSshCheckErrorKey,
  readNodeGitError,
  type NodeGitCloneJob,
  type NodeGitError,
  type NodeGitSetupSnapshot,
  type NodeGitSshCheckResult,
} from "../../../packages/wire-schema/src/node_git";
import { isRecord } from "../../../packages/wire-schema/src/json_record";

type Translate = ReturnType<typeof useTranslation>["t"];

export type NodeGitField = NonNullable<NodeGitError["field"]>;

/** 오케스트레이터가 돌려준 {code, message, field?} 오류. 화면 문구는 nodeGitErrorText가 code로 고른다. */
export class NodeGitRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly field: NodeGitField | null,
  ) {
    super(`HTTP ${status} ${code}`);
    this.name = "NodeGitRequestError";
  }
}

async function requestNodeGit<T>(
  request: typeof fetch,
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  const response = await request(path, {
    method: options.method ?? "GET",
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const { code, field } = readNodeGitError(payload);
    throw new NodeGitRequestError(response.status, code, field);
  }
  if (!isRecord(payload)) throw new NodeGitRequestError(response.status, "invalid_response", null);
  return payload as T;
}

const gitPath = (nodeId: string) => `/api/nodes/${encodeURIComponent(nodeId)}/git`;

export const getNodeGit = (request: typeof fetch, nodeId: string) =>
  requestNodeGit<NodeGitSetupSnapshot>(request, gitPath(nodeId));

export const putNodeGitIdentity = (request: typeof fetch, nodeId: string, body: { name: string; email: string }) =>
  requestNodeGit<NodeGitSetupSnapshot>(request, `${gitPath(nodeId)}/identity`, { method: "PUT", body });

export const createNodeGitSshKey = (request: typeof fetch, nodeId: string) =>
  requestNodeGit<NodeGitSetupSnapshot>(request, `${gitPath(nodeId)}/ssh-key`, { method: "POST" });

export const checkNodeGitSsh = (request: typeof fetch, nodeId: string, host: string) =>
  requestNodeGit<NodeGitSshCheckResult>(request, `${gitPath(nodeId)}/ssh-check`, { method: "POST", body: { host } });

export const startNodeGitClone = (request: typeof fetch, nodeId: string, body: { url: string; repo_name?: string }) =>
  requestNodeGit<NodeGitCloneJob>(request, `${gitPath(nodeId)}/clones`, { method: "POST", body });

export const getNodeGitClone = (request: typeof fetch, nodeId: string, cloneId: string) =>
  requestNodeGit<NodeGitCloneJob>(request, `${gitPath(nodeId)}/clones/${encodeURIComponent(cloneId)}`);

/** 요청 오류와 클론 작업 오류를 화면 문구로 옮긴다. */
export function nodeGitErrorText(error: { code: string; field?: NodeGitField | null }, t: Translate): string {
  return t(`accounts.${nodeGitErrorKey(error)}`);
}

/** 요청이 던진 값을 화면이 보일 오류로 바꾼다. 응답을 받지 못한 경우(네트워크)도 같은 모양이다. */
export function nodeGitRequestErrorOf(error: unknown): NodeGitRequestError {
  return error instanceof NodeGitRequestError ? error : new NodeGitRequestError(0, "node_command_failed", null);
}

export function nodeGitSshCheckErrorText(reason: NodeGitSshCheckResult["reason"], t: Translate): string {
  return t(`accounts.${nodeGitSshCheckErrorKey(reason)}`);
}

export function nodeGitRequestDetail(error: unknown, t: Translate): string {
  if (error instanceof NodeGitRequestError) {
    return t("accounts.git.requestStatus", { status: error.status, code: error.code });
  }
  return error instanceof Error ? error.message : String(error);
}
