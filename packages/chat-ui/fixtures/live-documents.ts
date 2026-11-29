/** Live-bound documents and the API answers that drive their six states. Shared by web e2e and the app review bundle. */
export const liveFolders = { open: 'folder-live', locked: 'folder-locked', empty: 'folder-empty', flaky: 'folder-flaky' } as const;
export const liveDeletedCardId = 'card-gone';
export const liveMissingCardId = '3f9c2a71-5b8e-4d6a-9c1f-0e7b2d4a8c56';
export const liveNodeId = 'eiaserinnys';

export const liveDocuments = {
  cardList: { schema_version: 1, body: [
    { id: 'intro', kind: 'text', parts: ['지금 열린 카드를 실시간으로 묶어 둘게.'] },
    { id: 'cards', kind: 'list', label: '지금 카드 현황', live: { source: 'card_list', folder_id: liveFolders.open } },
  ] },
  cards: { schema_version: 1, body: [
    { id: 'picked', kind: 'list', label: '살펴볼 카드', live: { source: 'card', card_ids: ['card-1961', liveDeletedCardId, liveMissingCardId] } },
  ] },
  sessions: { schema_version: 1, body: [
    { id: 'sessions', kind: 'list', label: '돌고 있는 세션', live: { source: 'session', session_ids: ['session-live-1', 'session-live-2'] } },
  ] },
  nodes: { schema_version: 1, body: [
    { id: 'nodes', kind: 'list', label: '노드', live: { source: 'node' } },
    { id: 'plan', kind: 'list', label: '답한 때의 순서', numbered: true, items: [
      { id: 'a', title: '중앙 노드 먼저 확인', badge: { label: '끝남', tone: 'info' } },
      { id: 'b', title: '작업 노드 둘 확인', badge: { label: '대기', tone: 'neutral' } },
    ] },
  ] },
  nodeStats: { schema_version: 1, body: [
    { id: 'intro', kind: 'text', parts: ['eiaserinnys 자원을 실시간으로 보여 줄게.'] },
    { id: 'resources', kind: 'stats', label: liveNodeId, live: { source: 'node', node_id: liveNodeId } },
  ] },
  locked: { schema_version: 1, body: [
    { id: 'locked', kind: 'list', label: '다른 폴더 카드', live: { source: 'card_list', folder_id: liveFolders.locked } },
  ] },
  empty: { schema_version: 1, body: [
    { id: 'empty', kind: 'list', label: '빈 폴더 카드', live: { source: 'card_list', folder_id: liveFolders.empty } },
  ] },
  flaky: { schema_version: 1, body: [
    { id: 'flaky', kind: 'list', label: '다시 불러올 카드', live: { source: 'card_list', folder_id: liveFolders.flaky } },
  ] },
} as const;
export type LiveDocumentKey = keyof typeof liveDocuments;

const minutesAgo = (now: number, minutes: number) => new Date(now - minutes * 60_000).toISOString();
const items = (done: number, total: number) => Array.from({ length: total }, (_, i) => ({
  id: i + 1, title: `항목 ${i + 1}`, state: i < done ? 'done' : 'todo', result: null, evidence: [], caveat: null, rev: 1, confirmed: null,
  fixOpen: 0, reopened: null, from: null, createdAt: '2026-11-29T00:00:00.000Z', reportedAt: null, display: i < done ? 'reported' : 'todo',
}));
const agent = (agentName: string, nodeId: string) => ({ agentId: agentName, nodeId, agentName, portraitUrl: null, modelPreset: null, modelLabel: null });
const card = (now: number, id: string, number: number, title: string, status: string, blockedKind: string | null, assignee: string, nodeId: string, minutes: number, done: number, total: number) => ({
  id, number, folderId: liveFolders.open, title, request: '', brief: '', attachments: [], status, blockedKind, blockedDetail: null,
  positionKey: 'a', queuePositionKey: null, assigneeKind: 'agent', assigneeAgentId: assignee, assigneeUserId: null, assigneeSessionId: null,
  assigneeAgent: agent(assignee, nodeId), nodeId, modelPreset: null, version: 1, archived: false,
  createdAt: minutesAgo(now, 600), updatedAt: minutesAgo(now, minutes), statusChangedAt: minutesAgo(now, minutes), items: items(done, total),
});

/** Card titles a viewer may only see with access; the publishing agent's text never contains them. */
export function liveCardRows(now: number) {
  return [
    card(now, 'card-1961', 1961, '소울스트림과 atom 영어, 일본어, 중국어 지원', 'blocked', 'question', '로젤린', 'silent-manari-ts', 12, 2, 6),
    card(now, 'card-1963', 1963, '카드 기록 파편화 구조 해결 토론', 'review', null, '서소영', liveNodeId, 40, 4, 4),
    card(now, 'card-1966', 1966, '채팅 답변 실시간 묶음 화면 검수', 'review', null, '세라피엘', 'eias-linegames-wsl', 12, 3, 4),
    card(now, 'card-1964', 1964, '채팅 답변 동적 UI 조립과 라이브 카드 보기 통합 — 좁은 화면에서 긴 제목과 배지를 함께 확인하는 작업', 'running', null, '로젤린', liveNodeId, 3, 1, 5),
  ];
}

export function liveDeletedCardRow(now: number) {
  return card(now, liveDeletedCardId, 1958, '지난주 배포 점검 기록 정리', 'running', null, '서소영', liveNodeId, 90, 1, 3);
}

export function liveSessionRows(now: number) {
  const row = (id: string, displayName: string | null, agentName: string, nodeId: string, status: string, minutes: number) => ({
    agentSessionId: id, agent_session_id: id, displayName, display_name: displayName, agentName, agent_name: agentName, agentId: agentName, agent_id: agentName,
    nodeId, node_id: nodeId, status, eventCount: 10, createdAt: minutesAgo(now, 120), created_at: minutesAgo(now, 120),
    updatedAt: minutesAgo(now, minutes), updated_at: minutesAgo(now, minutes), sessionType: 'claude', session_type: 'claude',
  });
  return [
    row('session-live-1', '🔨 #1964 채팅 답변 실시간 묶음 구현', '로젤린', liveNodeId, 'running', 1),
    row('session-live-2', null, '서소영', 'silent-manari-ts', 'completed', 35),
  ];
}

export function liveNodeRows(now: number) {
  const gib = 1024 ** 3;
  const resources = (cpu: number, cores: number, usedGiB: number, totalGiB: number, freeGiB: number) => ({
    collectedAt: minutesAgo(now, 0.2),
    cpu: { usagePercent: cpu, cores, loadAvg1m: null },
    memory: { usagePercent: usedGiB / totalGiB * 100, usedBytes: usedGiB * gib, availableBytes: (totalGiB - usedGiB) * gib, totalBytes: totalGiB * gib },
    disk: { path: '/', usagePercent: 60, usedBytes: 60 * gib, availableBytes: freeGiB * gib, totalBytes: (60 + freeGiB) * gib },
    diskQueue: null,
  });
  const node = (nodeId: string, host: string, connected: boolean, sessionCount: number, res?: ReturnType<typeof resources>) => ({
    nodeId, host, port: 3105, status: connected ? 'connected' : 'disconnected', connected, sessionCount, ...(res ? { resources: res } : {}),
  });
  return [
    node(liveNodeId, 'v2202609419556520961', true, 12, resources(91, 8, 14.2, 16, 22.5)),
    node('eias-linegames-wsl', 'eias-linegames', true, 4, resources(18, 16, 9.1, 32, 210)),
    node('silent-manari-ts', 'silent-manari', false, 0),
  ];
}

export type LiveFixtureOptions = { now: number; nodesOffline?: boolean };
export type LiveFixtureAnswer = { status: number; body: unknown };

/** One answer per API read. `attempt` counts reads of the same URL, starting at 1. */
export function liveFixtureResponse(url: string, attempt: number, options: LiveFixtureOptions): LiveFixtureAnswer | null {
  const parsed = new URL(url, 'http://fixture.invalid');
  const path = parsed.pathname;
  const forbidden = { status: 403, body: { detail: { error: { code: 'FOLDER_ACCESS_DENIED', message: 'Folder access denied' } } } };
  if (path === '/api/cards') {
    const folderId = parsed.searchParams.get('folderId');
    if (folderId === liveFolders.locked) return forbidden;
    if (folderId === liveFolders.empty) return { status: 200, body: { cards: [], nextCursor: null } };
    if (folderId === liveFolders.flaky && attempt === 1) return { status: 500, body: { detail: { error: { code: 'INTERNAL', message: 'boom' } } } };
    return { status: 200, body: { cards: liveCardRows(options.now), nextCursor: null } };
  }
  const cardMatch = /^\/api\/cards\/([^/]+)$/.exec(path);
  if (cardMatch) {
    const id = decodeURIComponent(cardMatch[1]!);
    const found = liveCardRows(options.now).find(row => row.id === id);
    if (!found) return { status: 404, body: { detail: { error: { code: 'CARD_NOT_FOUND' } } } };
    return { status: 200, body: { card: found, reports: [], questions: [], comments: [], sessions: [], notes: [], nowHistory: [] } };
  }
  if (path === '/api/sessions' && parsed.searchParams.getAll('session_id').length) {
    const ids = new Set(parsed.searchParams.getAll('session_id'));
    const sessions = liveSessionRows(options.now).filter(row => ids.has(row.agentSessionId));
    return { status: 200, body: { sessions, total: sessions.length } };
  }
  if (path === '/api/nodes') {
    if (options.nodesOffline && attempt > 1) return { status: 503, body: { detail: 'unavailable' } };
    return { status: 200, body: { nodes: liveNodeRows(options.now) } };
  }
  return null;
}
