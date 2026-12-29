import { createApiClient } from '../client';
import { useAuthStore } from '../../store/authStore';
import { toCardAttachmentView } from '../../lib/attachment-view';
import type { CardAttachmentAssetEvidence, CardAttachmentEvidence } from '../cardTypes';

// serializeCardRow/getToday response shape. No snake_case card/session keys.
export const cardFixture = {
  id: 'card/1', folderId: 'folder-1', title: '앱 카드', request: '요청 원문', brief: '# 경과',
  status: 'review', positionKey: 'a0', queuePositionKey: null,
  blockedKind: null, blockedDetail: null, assigneeKind: 'agent', assigneeAgentId: 'agent-q',
  assigneeSessionId: null, assigneeUserId: null, nodeId: 'node-1', modelPreset: 'sol',
  archived: false, version: 3, createdAt: '2026-09-30T00:00:00Z', updatedAt: '2026-09-30T01:00:00Z',
};
const session = { sessionId: 'session-1', cardId: 'card/1', displayName: '실행 세션',
  nodeId: 'node-1', agentId: 'agent-q', status: 'completed', createdAt: '' };
const detail = { card: cardFixture,
  reports: [{ id: 'report-1', cardId: 'card/1', title: '완료 보고', format: 'html', body: '<p>보고</p>', createdAt: '' }],
  questions: [{ id: 'question/1', cardId: 'card/1', sessionId: 'session-1', text: '확인?', options: ['네'], answer: null, askedAt: '' }],
  sessions: [session] };
const response = (body: unknown) => ({ ok: true, status: 200, headers: new Headers({ 'Content-Type': 'application/json' }),
  json: async () => body, text: async () => JSON.stringify(body) } as Response);
beforeEach(() => useAuthStore.setState({ jwt: 'test-jwt' }));
afterEach(() => jest.restoreAllMocks());
test('active and completed queries retain separate contracts', async () => {
  const fetch=jest.spyOn(global,'fetch').mockResolvedValue(response({cards:[],nextCursor:null}));
  const api=createApiClient('https://cards.test');
  await api.listCards('folder-1',{includeCompleted:false});
  await api.listCompletedCards({folderId:'folder-1',q:'요청',limit:60,cursor:'next'});
  expect(String(fetch.mock.calls[0][0])).toContain('includeCompleted=false');
  const query=new URL(String(fetch.mock.calls[1][0])).searchParams;
  expect(Object.fromEntries(query)).toEqual({status:'done',folderId:'folder-1',q:'요청',limit:'60',cursor:'next'});
});

test('aggregate and snapshot exclude done with an explicit false query while omitted keeps compatibility',async()=>{
  const fetch=jest.spyOn(global,'fetch').mockResolvedValue(response({folder:{id:'folder-1'},page:{id:'page',title:'폴더',daily_date:null,version:1,archived:false,metadata:{},created_at:'',updated_at:''},blocks:[],cards:[],subfolders:{items:[],nextCursor:null},sessions:{items:[],nextCursor:null}}));
  const api=createApiClient('https://cards.test');
  await api.getFolderSnapshot('folder-1',{includeCompleted:false});
  await api.getPlannerFolder('folder-1',{includeCompleted:false});
  await api.getPlannerFolder('folder-1');
  expect(fetch.mock.calls.map(([url])=>url)).toEqual(['https://cards.test/api/folders/folder-1?includeCompleted=false','https://cards.test/api/planner/folders/folder-1?includeCompleted=false','https://cards.test/api/planner/folders/folder-1']);
});

test('카드 상세/목록은 서버 camelCase 행과 세션 연결을 보존한다', async () => {
  const fetch = jest.spyOn(global, 'fetch').mockResolvedValueOnce(response(detail))
    .mockResolvedValueOnce(response({ cards: [cardFixture] }));
  const api = createApiClient('https://cards.test');
  const result = await api.getCard('card/1');
  expect(result).toMatchObject(detail);
  expect(result.sessions[0].agentSessionId).toBe('session-1');
  expect(await api.listCards('folder-1')).toEqual({ cards: [cardFixture] });
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    'https://cards.test/api/cards/card%2F1', 'https://cards.test/api/cards?folderId=folder-1',
  ]);
});

test('카드 확인 항목 응답과 예전 서버의 필드 생략을 보존한다', async () => {
  const item = { id: 2, title: '검수', state: 'doing', result: null, evidence: [], caveat: null,
    rev: 0, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: '', reportedAt: null,
    display: 'doing' };
  const now = { text: '검수 중', turn: 'agent', ask: null, updatedAt: '', sessionId: 'session-1' };
  const withChecks = { ...detail, card: { ...cardFixture, items: [item], now }, notes: [], nowHistory: [] };
  const fetch = jest.spyOn(global, 'fetch').mockResolvedValueOnce(response(withChecks))
    .mockResolvedValueOnce(response(detail));
  const api = createApiClient('https://cards.test');

  expect(await api.getCard(cardFixture.id)).toMatchObject({ card: { items: [item], now }, notes: [], nowHistory: [] });
  expect(await api.getCard(cardFixture.id)).toMatchObject({ card: { items: [], now: null }, notes: [], nowHistory: [] });
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    'https://cards.test/api/cards/card%2F1', 'https://cards.test/api/cards/card%2F1',
  ]);
});

test('카드 항목은 legacy evidence와 C-10 ready/missing evidence를 같은 순서로 보존한다', async () => {
  const descriptor = { attachment_id: 'asset/1', name: '화면.png', mime_type: 'image/png', byte_size: 24,
    checksum_sha256: null, width: 120, height: 80, preview_kind: 'image', preview_mime_type: 'image/webp' } as const;
  const legacy: CardAttachmentEvidence = { type: 'link', label: '기존 링크', url: 'https://example.test/report' };
  const ready: CardAttachmentEvidence = { type: 'image', label: '화면', url: '/api/attachments/asset%2F1/content?context_type=card&context_id=card%2F1',
    attachment_id: 'asset/1', descriptor, read_context: { type: 'card', id: 'card/1' },
    previewUrl: '/api/attachments/asset%2F1/content?context_type=card&context_id=card%2F1',
    originalUrl: '/api/attachments/asset%2F1/content?context_type=card&context_id=card%2F1&download=true' };
  const missing: CardAttachmentEvidence = { type: 'link', label: '없는 파일', url: '', attachment_id: 'asset/missing',
    read_context: { type: 'card', id: 'card/1' }, availability: 'missing', previewUrl: null, originalUrl: '' };
  const item = { id: 2, title: '증거', state: 'doing', result: null, evidence: [legacy, ready, missing], caveat: null,
    rev: 0, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: '', reportedAt: null, display: 'doing' };
  const fetch = jest.spyOn(global, 'fetch').mockResolvedValue(response({ ...detail, card: { ...cardFixture, items: [item] } }));

  const result = await createApiClient('https://cards.test').getCard(cardFixture.id);
  const evidence = result.card.items?.[0].evidence;

  expect(evidence).toEqual([legacy, ready, missing]);
  expect(toCardAttachmentView(evidence![1] as CardAttachmentAssetEvidence))
    .toMatchObject({ key: 'asset/1', source: { kind: 'ready', attachmentId: 'asset/1' } });
  expect(toCardAttachmentView(evidence![2] as CardAttachmentAssetEvidence))
    .toMatchObject({ key: 'asset/missing', source: { kind: 'unavailable', availability: 'missing' } });
  expect(fetch.mock.calls[0][0]).toBe('https://cards.test/api/cards/card%2F1');
});

test('항목 확인은 인코딩된 카드 경로와 confirmed 본문만 보내고 변경 envelope을 돌려준다', async () => {
  const item = { id: 1, confirmed: { at: '2026-10-05T00:00:00Z', rev: 1 }, display: 'confirmed' };
  const card = { ...cardFixture, items: [item] };
  const fetch = jest.spyOn(global, 'fetch').mockResolvedValue(response({ folderId: card.folderId, card }));
  const api = createApiClient('https://cards.test');

  await expect(api.confirmCardItem(card.id, 1, true)).resolves.toEqual({ folderId: card.folderId, card });
  expect(fetch.mock.calls[0][0]).toBe('https://cards.test/api/cards/card%2F1/items/1/confirm');
  expect(fetch.mock.calls[0][1]).toMatchObject({ method: 'POST' });
  expect(JSON.parse(fetch.mock.calls[0][1]?.body as string)).toEqual({ confirmed: true });
});

test('생성·완료·반려·대기·빼기·취소·이동·순서·담당·답변은 서버 계약대로 보낸다', async () => {
  const fetch = jest.spyOn(global, 'fetch').mockResolvedValue(response({ card: cardFixture, folderId: 'folder-1' }));
  const api = createApiClient('https://cards.test');
  await api.createCard({ folderId: 'folder-1', title: '요청', request: '요청', queue: true,
    assignee: { kind: 'agent', agentId: 'agent-q' }, nodeId: 'node-1', modelPreset: 'sol', idempotencyKey: 'create',
    attachments: [{ nodeId: 'node-1', path: '/uploaded/사진.png', name: '사진.png', mimeType: 'image/png' }] });
  for (const status of ['done', 'running', 'queued', 'todo', 'cancelled'] as const) {
    await api.setCardStatus('card/1', status, 3, `status-${status}`, status === 'running' ? '반려 사유' : undefined);
  }
  await api.moveCard('card/1', 'folder-2', 3, 'move');
  await api.reorderCardQueue('card/1', null, 3, 'order');
  await api.updateCard('card/1', { assignee: { kind: 'agent', agentId: 'agent-k' }, nodeId: 'node-2', modelPreset: null, color: 'lavender' }, 3, 'assignment');
  await api.answerCardQuestion('card/1', 'question/1', { mode: 'choice', option: '네', idempotencyKey: 'answer' });
  const calls = fetch.mock.calls.map(([url, init]) => ({ url, method: init?.method, body: JSON.parse(init?.body as string) }));
  expect(calls[0]).toMatchObject({ method: 'POST', body: { queue: true, folderId: 'folder-1', nodeId: 'node-1' } });
  expect(calls[0].body.attachments).toEqual([{ nodeId: 'node-1', path: '/uploaded/사진.png', name: '사진.png', mimeType: 'image/png' }]);
  expect(calls.slice(1, 6).map((c) => c.body.status)).toEqual(['done', 'running', 'queued', 'todo', 'cancelled']);
  expect(calls[2].body).toEqual({ status: 'running', expectedVersion: 3, idempotencyKey: 'status-running', reason: '반려 사유' });
  expect(calls[6].body).toEqual({ folderId: 'folder-2', expectedVersion: 3, idempotencyKey: 'move' });
  expect(calls[7]).toMatchObject({ url: 'https://cards.test/api/cards/card%2F1/queue-position', body: { afterCardId: null, expectedVersion: 3 } });
  expect(calls[8]).toMatchObject({ method: 'PATCH', body: { modelPreset: null, color: 'lavender', expectedVersion: 3, idempotencyKey: 'assignment', assignee: { agentId: 'agent-k' } } });
  expect(calls[9]).toEqual({ url: 'https://cards.test/api/cards/card%2F1/questions/question%2F1/answer', method: 'POST', body: { mode: 'choice', option: '네', idempotencyKey: 'answer' } });
});

test('카드 세션의 실제 updatedAt과 callerSessionId를 보존하고 구버전 응답도 읽는다', async () => {
  jest.spyOn(global, 'fetch').mockResolvedValue(response({ ...detail, sessions: [
    { ...session, createdAt: '2026-09-29T00:00:00Z', updatedAt: '2026-09-30T01:00:00Z', callerSessionId: 'parent' },
    session,
  ] }));
  const result = await createApiClient('https://cards.test').getCard('card/1');
  expect(result.sessions[0]).toMatchObject({ updatedAt: '2026-09-30T01:00:00Z', callerSessionId: 'parent' });
  expect(result.sessions[1]).toMatchObject({ updatedAt: session.createdAt });
});

test('커멘트는 카드 comments wire를 보존하고 동일 키와 본문을 POST한다', async () => {
  const comment = { id: 'comment-1', cardId: cardFixture.id, authorKind: 'user', authorId: 'user', sessionId: null, kind: 'comment', body: '커멘트', createdAt: '2026-09-30T03:00:00Z' };
  const fetch = jest.spyOn(global, 'fetch').mockResolvedValueOnce(response({ ...detail, comments: [comment] })).mockResolvedValueOnce(response(comment));
  const api = createApiClient('https://cards.test');
  expect((await api.getCard(cardFixture.id)).comments).toEqual([comment]);
  expect(await api.addCardComment(cardFixture.id, { body: '커멘트', idempotencyKey: 'comment-key' })).toEqual(comment);
  const [url, init] = fetch.mock.calls[1];
  expect(url).toBe('https://cards.test/api/cards/card%2F1/comments');
  expect(init?.method).toBe('POST');
  expect(JSON.parse(init?.body as string)).toEqual({ body: '커멘트', idempotencyKey: 'comment-key' });
});

test('항목 커멘트는 itemId만 추가하고 기존 idempotency 계약을 유지한다', async () => {
  const comment = { id: 'comment-item', cardId: cardFixture.id, authorKind: 'user', authorId: 'user',
    sessionId: null, kind: 'comment', itemId: 4, body: '확인할 부분', createdAt: '' };
  const fetch = jest.spyOn(global, 'fetch').mockResolvedValue(response(comment));
  const api = createApiClient('https://cards.test');

  await expect(api.addCardComment(cardFixture.id, { body: '확인할 부분', itemId: 4, idempotencyKey: 'item-comment' }))
    .resolves.toEqual(comment);
  expect(JSON.parse(fetch.mock.calls[0][1]?.body as string)).toEqual({
    body: '확인할 부분', itemId: 4, idempotencyKey: 'item-comment',
  });
});

test('후손 세션과 마지막 활동을 앱 세션으로 매핑한다', async () => {
  const lastActivity = { kind: 'thinking', text: '생각 중', at: '2026-12-04T00:00:00Z' };
  jest.spyOn(global, 'fetch').mockResolvedValue(response({ ...detail, descendantSessions: [{ ...session, sessionId: 'child', callerSessionId: 'session-1', lastActivity }] }));
  const result = await createApiClient('https://cards.test').getCard('card/1');
  expect(result.descendantSessions![0]).toMatchObject({ agentSessionId: 'child', callerSessionId: 'session-1', lastActivity });
});

test('detached history stays separate and detach posts without a body',async()=>{
  const fetch=jest.spyOn(global,'fetch').mockResolvedValueOnce(response({...detail,sessions:[],detachedSessions:[session]}))
    .mockResolvedValueOnce(response({card:cardFixture,detached:[],stopUnconfirmed:['session-1']}));
  const api=createApiClient('https://cards.test');
  const loaded=await api.getCard(cardFixture.id);
  expect(loaded).toMatchObject({sessions:[],detachedSessions:[{agentSessionId:'session-1'}],detachAgents:null});
  expect((await api.detachCardAgents(cardFixture.id)).stopUnconfirmed).toEqual(['session-1']);
  expect(fetch.mock.calls[1][0]).toBe('https://cards.test/api/cards/card%2F1/detach-agents');
  expect(fetch.mock.calls[1][1]?.method).toBe('POST');
  expect(fetch.mock.calls[1][1]?.body).toBeUndefined();
});
