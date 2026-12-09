import { ApiHttpError } from '../api/clientCore';
import type { DefaultExecutionNodePayload, SessionIsolationPayload } from '../api/nodeSettingsEndpoints';
import type { AppUsageSummarySnapshot } from '../api/usageEndpoints';

const state = () => new URLSearchParams(window.location.search).get('state');
const never = () => new Promise<never>(() => {});
const failure = (status: number, code: string, message: string, issues?: unknown[]) =>
  new ApiHttpError(`공개 예시 ${status}`, status, JSON.stringify({ detail: { error: { code, message, issues } } }));

const longName = 'public-node-with-a-very-long-operational-host-name-in-the-rack-0001';
const publicNodes = () => Array.from({ length: 8 }, (_, index) => ({
  nodeId: index === 0 ? 'public-node' : `public-node-${index}`,
  status: index === 2 ? 'disconnected' : 'connected',
  sessionCount: [3, 1, 0, 2, 0, 5, 1, 4][index],
  capabilities: { node_git_setup_v1: !(index === 0 && state() === 'git-unsupported') },
}));

export function reviewNodes() {
  if (state() === 'nodes-empty') return [];
  if (state() === 'git-nodes-none' || state() === 'skills-no-node') return publicNodes().map(node => ({ ...node, status: 'disconnected' }));
  if (state() === 'nodes-long') return publicNodes().map((node, index) => index === 0
    ? { ...node, nodeId: longName, sessionCount: 12345678 }
    : index === 2 ? { ...node, nodeId: `${longName}-offline` } : node);
  return publicNodes();
}

export function withStaleNode(summary: AppUsageSummarySnapshot): AppUsageSummarySnapshot {
  const base = summary.nodes[0];
  const staleSince = new Date(Date.now() - 80 * 60 * 1000).toISOString();
  return { ...summary, nodes: [
    ...summary.nodes,
    { ...base, nodeId: 'public-node-1', stale: true, staleSince, fetchedAt: staleSince },
    ...(state() === 'nodes-long' ? [{ ...base, nodeId: longName, stale: true, staleSince }] : []),
  ] };
}

const brief = (nodeId: string, status: string, extra: object = {}) => ({
  node_id: nodeId, status, checked_at: '2026-10-06T01:12:00Z',
  data: { status: 'ok', sections: { runtime: { status: 'ok', data: {
    process: { uptime_seconds: 93784, memory: { rss: 268435456, heap_used: 134217728 } },
    counts: { agent_count: 6, active_task_count: 2 },
    dependencies: { database: { status: 'ok' }, atom: { status: 'ok' }, orchestrator: { status: 'ok' } },
  } } } },
  ...extra,
});

let defaultNode: DefaultExecutionNodePayload | null = null;
let isolation: SessionIsolationPayload | null = null;
const sampleDocument = {
  additionalSensitiveRoots: ['/srv/public-example/secrets'],
  writableSensitiveRoots: [],
  readOnlyReexposedPaths: ['/srv/public-example/shared'],
  nodes: {},
  localMcp: [],
  excludedMcpServerNames: ['public-example-server'],
};
const currentDefaultNode = (): DefaultExecutionNodePayload => defaultNode ?? (
  state() === 'placement-unset' ? { value: null, version: 0 }
    : { value: { nodeId: state() === 'placement-disconnected' ? 'public-node-2' : 'public-node' }, version: 3 });
const currentIsolation = (): SessionIsolationPayload => isolation
  ?? (state() === 'placement-unset' ? { value: null, version: 0 } : { value: sampleDocument, version: 2 });

export const nodeSettingsFixtures = {
  getCogitoBriefs: async () => {
    if (state() === 'nodes-cogito-error') throw failure(403, 'FORBIDDEN', '공개 예시 권한 없음');
    if (state() === 'nodes-cogito-loading') return never();
    return { status: 'partial', nodes: [
      brief(state() === 'nodes-long' ? longName : 'public-node', 'ok'),
      brief('public-node-1', 'timeout', { errors: [{ code: 'node_timeout', message: 'public example node did not answer the cogito brief in time' }] }),
      brief('public-node-3', 'error', { errors: [{ code: 'node_error', message: 'public example error' }] }),
    ] };
  },
  getDefaultExecutionNode: async () => {
    if (state() === 'placement-loading') return never();
    if (state() === 'placement-load-error') throw failure(503, 'UNAVAILABLE', '공개 예시: 설정을 읽지 못했습니다.');
    return currentDefaultNode();
  },
  updateDefaultExecutionNode: async (input: { value: { nodeId: string }; expectedVersion: number }) => {
    defaultNode = { value: input.value, version: input.expectedVersion + 1 };
    return defaultNode;
  },
  getSessionIsolation: async () => {
    if (state() === 'placement-loading') return never();
    if (state() === 'placement-load-error') throw failure(503, 'UNAVAILABLE', '공개 예시: 격리 문서를 읽지 못했습니다.');
    return currentIsolation();
  },
  updateSessionIsolation: async (input: { value: unknown; expectedVersion: number }) => {
    if (state() === 'placement-422') throw failure(422, 'SESSION_ISOLATION_INVALID', 'Invalid session isolation settings', [
      { path: ['nodes', 'public-node', 'writableSensitiveRoots', '0'], message: 'Expected an absolute path' },
      { path: ['localMcp'], message: 'Required' },
    ]);
    if (state() === 'placement-409') throw failure(409, 'SESSION_ISOLATION_CONFLICT', 'Session isolation settings changed');
    isolation = { value: input.value as Record<string, unknown>, version: input.expectedVersion + 1 };
    return isolation;
  },
};
