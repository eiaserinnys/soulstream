import type { ApiRequestContext } from './clientCore';

export interface DefaultExecutionNodePayload { value: { nodeId: string } | null; version: number }
export interface SessionIsolationPayload { value: Record<string, unknown> | null; version: number }

const DEFAULT_NODE_PATH = '/api/admin/settings/default-execution-node';
const ISOLATION_PATH = '/api/admin/settings/session-isolation';

export function createNodeSettingsEndpoints({ base, authFetch, readJson }: ApiRequestContext) {
  const get = <T>(path: string, operation: string): Promise<T> =>
    authFetch(`${base}${path}`).then((response) => readJson<T>(response, operation));
  const put = <T>(path: string, operation: string, input: { value: unknown; expectedVersion: number }): Promise<T> =>
    authFetch(`${base}${path}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }).then((response) => readJson<T>(response, operation));
  return {
    getDefaultExecutionNode: () => get<DefaultExecutionNodePayload>(DEFAULT_NODE_PATH, 'getDefaultExecutionNode'),
    updateDefaultExecutionNode: (input: { value: { nodeId: string }; expectedVersion: number }) =>
      put<DefaultExecutionNodePayload>(DEFAULT_NODE_PATH, 'updateDefaultExecutionNode', input),
    getSessionIsolation: () => get<SessionIsolationPayload>(ISOLATION_PATH, 'getSessionIsolation'),
    updateSessionIsolation: (input: { value: unknown; expectedVersion: number }) =>
      put<SessionIsolationPayload>(ISOLATION_PATH, 'updateSessionIsolation', input),
    getCogitoBriefs: () => get<unknown>('/cogito/briefs', 'getCogitoBriefs'),
  };
}
