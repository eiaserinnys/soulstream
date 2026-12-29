import { LONG_BAND_SESSION_ID, bandDialogueMessages } from './band-search-fixtures';
import type { ApiClient } from '../api/client';
import type { CardStatus } from '../../../packages/wire-schema/generated/typescript/index';
import type { CardCheckItem, CardDto, CardPatch } from '../api/cardTypes';
import type { CatalogFolder, Session, SessionEvent } from '../api/types';
import type { PlannerFolder } from '../api/plannerTypes';
import { reviewSessionEventsUrl } from './chat-fixtures';
import { exhaustiveList } from '../../../packages/soul-ui/src/shared/exhaustive';
import { buildAttachmentReviewApi } from './attachment-review-api';

const time = '2026-10-01T00:00:00Z';
const rejectedTodayResetAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
export const folders: CatalogFolder[] = [
  { id: 'public-project', name: '공개 예시 프로젝트', parentFolderId: null, sortOrder: 0,
    projectPageId: null, settings: {}, archived: false, status: 'open', version: 1 },
  { id: 'public-child', name: '길이가 긴 폴더 이름의 줄바꿈과 말줄임을 확인하는 공개 예시',
    parentFolderId: 'public-project', sortOrder: 1, projectPageId: null,
    settings: {}, archived: false, status: 'open', version: 1 },
];
export const sessions: Session[] = [
  { agentSessionId: 'public-running', displayName: '현재 실행 중인 공개 예시 세션',
    status: 'running', agentName: '예시 에이전트', backend: 'codex', modelLabel: '예시 모델',
    createdAt: time, updatedAt: time },
  { agentSessionId: 'public-review', displayName: '결과를 확인할 공개 예시 세션',
    status: 'completed', agentName: '예시 에이전트', reviewRequired: true,
    reviewState: 'needs_review', createdAt: time, updatedAt: time },
  { agentSessionId: 'public-idle', displayName: '대기 중인 공개 예시 세션',
    status: 'idle', agentName: '예시 에이전트', createdAt: time, updatedAt: time },
  { agentSessionId: 'public-antigravity', displayName: 'Antigravity 공개 예시 세션',
    status: 'idle', agentName: '예시 에이전트', backend: 'antigravity', createdAt: time, updatedAt: time },
  { agentSessionId: 'public-error', displayName: '오류가 표시된 공개 예시 세션',
    status: 'error', agentName: '예시 에이전트', createdAt: time, updatedAt: time },
  { agentSessionId: 'public-attention', displayName: '사용자 응답이 필요한 공개 예시 세션',
    status: 'running', agentName: '예시 에이전트', createdAt: time, updatedAt: time,
    pendingAttentions: [{ id: 'public-question', sourceEventId: 1, sessionId: 'public-attention',
      kind: 'input_request', requestedAt: time, title: '공개 질문 예시', body: '확인해주세요.',
      requiresDetail: false }] },
];
export const reviewComposerAttachment = {
  path: '/component-review/attachment-only.txt',
  name: '검수용 첨부.txt',
};
export const entryShellFolders: CatalogFolder[] = Array.from({ length: 20 }, (_, index) => ({
  ...folders[0], id: `public-shell-folder-${index}`,
  name: `공개 예시 폴더 ${String(index + 1).padStart(2, '0')}`,
  projectPageId: `public-shell-page-${index}`, sortOrder: index,
}));
export const entryShellCardId = 'public-shell-card-owner';
export const entryShellSessions: Session[] = Array.from({ length: 20 }, (_, index) => ({
  ...sessions[0],
  agentSessionId: `public-shell-session-${index}`,
  displayName: [
    '담당 카드에 연결된 공개 세션',
    '카드 작업에 소속된 공개 세션',
    '폴더에 연결된 공개 세션',
    '폴더 없는 공개 세션',
  ][index] ?? `공개 예시 세션 ${index + 1}`,
  folderId: index === 3 ? null : entryShellFolders[index === 1 ? 0 : index].id,
  ...(index === 1 ? { cardId: entryShellCardId, callerSessionId: 'public-shell-session-0' } : {}),
}));
export const entryShellCatalogSessions = Object.fromEntries(entryShellSessions.map((session) => [
  session.agentSessionId,
  { folderId: session.folderId ?? null, displayName: session.displayName },
]));
export function makeCard(status: CardStatus): CardDto {
  return { id: 'public-' + status, folderId: folders[0].id,
    title: '현재 카드 행을 검수하는 공개 예시', request: '공개 fixture로 표시와 동작을 확인합니다.',
    brief: '', attachments: [], status, positionKey: 'a', queuePositionKey: null,
    blockedKind: status === 'blocked' ? 'question' : null, blockedDetail: null,
    assigneeKind: 'agent', assigneeAgentId: 'public-agent', assigneeSessionId: null,
    assigneeUserId: null, nodeId: null, modelPreset: '예시 모델',
    archived: false, version: 1, createdAt: time, updatedAt: time,completedAt:status==='done'?new Date().toISOString():null };
}
export const initialCards = exhaustiveList<CardStatus>()(['todo', 'queued', 'running', 'blocked', 'awaiting_verification', 'supervisor_review', 'review', 'on_hold', 'done', 'cancelled']).map(makeCard);
/** 데일리 보드 캡처용 운영 형태 카드. 여러 열에 카드가 세 장 이상이고 제목이 길며 진행 표시가 있다. */
export type BoardFixture = 'ops' | 'review-last';
function boardFixtureItem(id: number, title: string, display: CardCheckItem['display']): CardCheckItem {
  return { id, title, state: display === 'doing' ? 'doing' : 'done',
    result: display === 'doing' ? null : '확인한 결과를 적었습니다.',
    evidence: [], caveat: null, rev: 1,
    confirmed: display === 'confirmed' ? { at: time, rev: 1 } : null,
    fixOpen: 0, reopened: null, from: null, createdAt: time,
    reportedAt: display === 'doing' ? null : time, display };
}
function boardFixtureCard(status: CardStatus, index: number, title: string, items: CardCheckItem[]): CardDto {
  return { ...makeCard(status), id: `public-board-${status}-${index}`, title,
    request: '운영 형태의 긴 지시문입니다. 카드 열이 사이드바 아래로 이어져도 제목과 본문의 줄 수가 유지되는지 확인합니다.',
    latestActivity: { kind: 'report', format: 'markdown', createdAt: time,
      body: '보고 본문입니다. 진행 표시와 함께 카드의 높이가 정해집니다.\n두 번째 줄도 같은 폭에서 확인합니다.' },
    assigneeSessionId: 'public-shell-session-0',
    now: { text: '지금 확인할 내용입니다. 본문이 한 줄로 줄어 제목과 「볼 것」 줄 사이의 간격을 확인합니다.',
      turn: 'user' as const, ask: '확인 항목 결과와 다음 진행을 함께 봐 주세요.', updatedAt: time,
      sessionId: 'public-shell-session-0' },
    items, positionKey: String.fromCharCode(96 + index) };
}
const boardFixtureTitles: Record<string, [string, CardCheckItem['display']][]> = {
  todo: [
    ['새 드래프트 카드: 듀오 바깥 화면에서 사이드바 아래로 이어지는 카드 열의 제목과 본문을 확인합니다', 'todo'],
    ['드래프트 카드 둘: 카드가 잘리지 않고 화면 오른쪽 끝까지 이어지는지 확인하는 긴 제목', 'todo'],
    ['드래프트 카드 셋: 열 간격과 카드 높이가 그대로인지 확인합니다', 'todo'],
  ],
  queued: [
    ['대기 카드 하나: 다음 실행 순서를 기다리는 카드의 긴 제목이 줄바꿈으로 표시됩니다', 'doing'],
    ['대기 카드 둘: 사이드바가 덮는 영역까지 카드가 보이는지 확인합니다', 'doing'],
    ['대기 카드 셋: 큐 위치 표시와 카드 높이가 유지되는지 확인합니다', 'doing'],
  ],
  running: [
    ['실행 중 카드 하나: 듀오 바깥 화면의 카드 열이 사이드바 아래로 이어지는 동안 진행 표시를 확인합니다', 'doing'],
    ['실행 중 카드 둘: 보고 본문이 두 줄로 표시되고 카드 높이가 유지되는지 확인하는 긴 제목', 'reported'],
    ['실행 중 카드 셋: 확인 항목 진행 표시가 카드 폭 안에서 줄바꿈되는지 확인합니다', 'doing'],
  ],
  awaiting_verification: [
    ['검증 대기 카드 하나: 담당이 스스로 다시 확인하는 카드가 실행 중과 막힘 사이에 표시되는지 확인합니다', 'doing'],
    ['검증 대기 카드 둘: 기다리는 대상과 다시 확인할 시각이 카드 본문 한 줄에 들어가는지 보는 긴 제목', 'reported'],
    ['검증 대기 카드 셋: 확인 항목 진행 표시와 카드 높이가 그대로인지 확인합니다', 'doing'],
  ],
  supervisor_review: [
    ['감독 검수 카드: 감독자의 확인을 기다립니다', 'reported'],
  ],
  review: [
    ['검수 대기 카드 하나: 사이드바 왼쪽 경계에서 열이 멈추는지 확인하는 운영 형태의 긴 제목', 'reported'],
    ['검수 대기 카드 둘: 확인 항목이 여러 개일 때 진행 표시와 카드 높이를 확인합니다', 'reported'],
    ['검수 대기 카드 셋: 결과 본문과 확인 항목이 함께 표시되는 카드입니다', 'confirmed'],
  ],
  on_hold: [
    ['보류 카드 하나: 검수 대기 다음 열이 사이드바 아래로 이어지는지 확인하는 긴 제목', 'doing'],
    ['보류 카드 둘: 보류 사유가 있는 카드의 표시와 높이를 확인합니다', 'reported'],
    ['보류 카드 셋: 마지막 카드의 아래쪽 여백까지 확인합니다', 'doing'],
  ],
};
export function boardFixtureCards(fixture: BoardFixture): CardDto[] {
  const statuses: CardStatus[] = fixture === 'review-last' ? ['todo', 'queued', 'running', 'review'] : ['todo', 'queued', 'running', 'awaiting_verification', 'supervisor_review', 'review', 'on_hold'];
  return statuses.flatMap((status) => (boardFixtureTitles[status] ?? [])
    .map(([title, display], index) => boardFixtureCard(status, index + 1, title,
      [boardFixtureItem(1, '확인 항목 하나: 결과와 진행 표시를 함께 봅니다', display),
        boardFixtureItem(2, '확인 항목 둘: 확인과 볼 것 표시가 함께 나옵니다', index % 2 ? 'confirmed' : 'reported')])));
}
export const folderTabReviewFolders: CatalogFolder[] = folders.map(folder => ({ ...folder, projectPageId: folder.id }));

export const starredFolders: PlannerFolder[] = folders.map((folder) => ({
  page: { id: folder.id, title: folder.name, version: 1,
    archived: false, metadata: {}, createdAt: time, updatedAt: time },
  blocks: [], folderId: folder.id, folderSummary: null, status: 'open', assignee: '',
  contextCount: 0, progress: null, projectPageId: null, sessions: [], sessionIds: [],
}));
export type AssignmentScenario = 'unassigned' | 'partial' | 'agent' | 'assigned' | 'live';
export type FixtureState = 'normal' | 'empty' | 'error' | 'loading';
export type FolderSessionPageScenario = 'many' | 'short';
export type ReviewCardMutation =
  | { method: 'updateCard'; id: string; patch: CardPatch; expectedVersion: number; idempotencyKey: string }
  | { method: 'setCardStatus'; id: string; status: CardStatus; expectedVersion: number; idempotencyKey: string }
  | { method: 'executeCard'; id: string; expectedVersion: number; idempotencyKey: string };
export const fixtureOptions = [
  { value: 'normal', label: '기본' }, { value: 'empty', label: '빈 목록' },
  { value: 'error', label: '조회 실패' }, { value: 'loading', label: '로딩' },
] as const;

export function createReviewApi(state: FixtureState = 'normal', options: { assignment?:AssignmentScenario; pendingExecution?:boolean; home?: boolean; entryShell?: boolean; emptyReview?: boolean; emptyCards?: boolean; failWrites?: boolean; completed?: 'none' | 'only'; manyCompleted?:boolean; progressCases?: boolean;
  /** 완료 조회 실패 재현. initial은 첫 조회가, refresh는 불러온 뒤 첫 갱신이 한 번 실패하고 그 뒤는 성공한다. */
  completedError?: 'initial' | 'refresh';
  directCardTouch?: boolean;
  board?: BoardFixture;
  folderSessionPages?: FolderSessionPageScenario;
  onFolderSessionPageRequest?(pageId: string, cursor: string | null, releaseResponse?: () => void): void;
  onCardMutation?(mutation: ReviewCardMutation): void;
  onCreateCard?(body: Parameters<ApiClient['createCard']>[0]): void } = {}) {
  const cards = new Map((options.emptyCards || options.board ? [] : initialCards).map((card) => [card.id, { ...card }]));
  if (options.board) for (const card of boardFixtureCards(options.board)) cards.set(card.id, { ...card });
  const detached = new Map<string, number>();
  const failedDirectReads = new Set<string>();
  if (options.directCardTouch) for (const [id, title] of [
    ['public-direct-done', '완료 카드 실제 본문·담당 홀드'],
    ['public-direct-error-close', '상태 조회 실패 후 닫기'],
    ['public-direct-error-retry', '상태 조회 실패 후 다시 조회'],
  ]) cards.set(id, { ...makeCard('done'), id, title, folderId: entryShellFolders[2].id,
    version: id === 'public-direct-done' ? 1 : 21 });
  if (options.entryShell) {
    const card = {
      ...makeCard('running'),
      id: entryShellCardId,
      folderId: entryShellFolders[0].id,
      title: '피드 선택으로 열리는 공개 연결 카드',
      request: '담당 세션과 소속 세션을 각각 선택해 채팅 대상을 확인합니다.',
      assigneeKind: 'session' as const,
      assigneeSessionId: entryShellSessions[0].agentSessionId,
      nodeId: 'public-node',
      modelPreset: 'public-model',
    };
    cards.set(card.id, card);
  }
  const folderSessionPageSize = options.folderSessionPages === 'many' ? 20 : 2;
  const folderSessionCount = options.folderSessionPages === 'many' ? 60
    : options.folderSessionPages === 'short' ? 6 : 0;
  const folderSessions: Session[] = Array.from({ length: folderSessionCount }, (_, index) => {
    const id = `public-folder-${options.folderSessionPages}-${String(index + 1).padStart(2, '0')}`;
    return {
      agentSessionId: id,
      displayName: `공개 폴더 세션 ${String(index + 1).padStart(2, '0')}`,
      status: 'completed',
      createdAt: new Date(Date.parse(time) - index * 60_000).toISOString(),
      updatedAt: new Date(Date.parse(time) - index * 60_000).toISOString(),
      folderId: folders[0].id,
      nodeId: 'public-node',
      agentId: 'public-agent',
      agentName: '예시 에이전트',
      backend: 'codex',
    };
  });
  const reviewSessions = [...sessions, ...entryShellSessions, ...folderSessions];
  const entryShellFolderFor = (id: string) => options.entryShell
    ? entryShellFolders.find((folder) => folder.id === id)
    : undefined;
  if(options.manyCompleted)for(let index=0;index<1000;index++)cards.set(`completed-${index}`,{...makeCard('done'),id:`completed-${index}`,title:index%10===0?'검색할 긴 완료 카드 제목입니다. 같은 폭과 본문을 유지합니다.':'완료 카드 '+index,completedAt:new Date(Date.now()-index*10*60*1000).toISOString()});
  if (options.home) for (let index = 1; index <= 4; index++) cards.set(`public-review-${index}`, { ...makeCard('review'), id: `public-review-${index}`, title: `검수할 공개 예시 ${index}`, latestActivity: { kind: 'report', body: '같은 제목과 본문으로 카드 크기와 읽기 흐름을 확인합니다.', format: 'markdown', createdAt: time } });
  if (options.home) {
    const card = cards.get('public-review-1')!;
    cards.set(card.id, { ...card, assigneeKind: 'session', assigneeSessionId: 'public-running', items: [boardFixtureItem(1, '작업 이력과 세션 확인', 'doing')] });
  }
  if(options.assignment)for(const [id,card] of cards){
    const assigned=options.assignment==='assigned'||options.assignment==='live';
    cards.set(id,{...card,status:options.assignment==='live'?'running':card.status,
      assigneeKind:assigned?'session':options.assignment==='agent'?'agent':null,
      assigneeAgentId:options.assignment==='agent'?'public-agent':null,
      assigneeSessionId:assigned?'public-running':null,
      nodeId:assigned||options.assignment==='partial'?'public-node':null,modelPreset:assigned?'public-model':null});
  }
  if (options.emptyReview) for (const [id, card] of cards) if (card.status === 'review') cards.delete(id);
  if (options.completed) for (const [id, card] of cards) {
    if (options.completed === 'none' ? card.status === 'done' : card.status !== 'done') cards.delete(id);
  }
  if (options.folderSessionPages === 'short') cards.clear();
  let firstPageCalls = 0;
  const read = async <T,>(value: T): Promise<T> => {
    if (state === 'error') throw new Error('공개 예시: 목록을 불러오지 못했습니다.');
    if (state === 'loading') return new Promise(() => {});
    return value;
  };
  const api: Pick<ApiClient, 'sessionEventsUrl' | 'getTimeline' | 'uploadAttachment' | 'getPage' | 'getPlannerFolder' | 'getFolderSnapshot' | 'getPlannerFolderSessions' | 'getPlannerFolderSubfolders' | 'getFolderBoardItems' | 'listCards' | 'listCompletedCards' | 'getCard' | 'detachCardAgents' | 'getCardProgress' | 'createCard' | 'executeCard' | 'updateCard' | 'getCardExecution' | 'saveCardExecutionSettings' | 'getSessionsByIds' | 'setCardStatus' | 'getStarredFolders' | 'listNodes' | 'listNodeAgents' | 'listModelPresets'> = {
    sessionEventsUrl: reviewSessionEventsUrl,
    getTimeline: async (id, params) => {
      const history = bandDialogueMessages(id);
      if (history) {
        const anchorSample = typeof window === 'undefined'
          ? null
          : new URLSearchParams(window.location?.search ?? '').get('anchorSample');
        const longSession = id === LONG_BAND_SESSION_ID;
        const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
        if (params?.around !== undefined) {
          if (longSession && anchorSample === 'not-found') {
            throw new Error('공개 예시: 앵커 표적을 찾지 못했습니다.');
          }
          if (longSession && anchorSample === 'around-hang') return new Promise<never>(() => {});
          const newestId = history[0].id;
          const upper = Math.min(newestId, params.around + 49);
          const lower = Math.max(1, params.around - 50);
          let messages = history.filter(message => message.id >= lower && message.id <= upper);
          if (messages.length === 0) throw new Error('공개 예시: 앵커 표적이 없습니다.');
          // 창의 새 쪽 끝 tool_start 의 짝 result 가 창 밖이면 서버가 보충한다.
          const edge = messages[0];
          const edgeToolId = edge.payload.tool_use_id;
          if (edge.event_type === 'tool_start' && typeof edgeToolId === 'string') {
            const pair = history.find(message => message.id === edge.id + 1
              && message.event_type === 'tool_result'
              && message.payload.tool_use_id === edgeToolId);
            if (pair) messages = [pair, ...messages];
          }
          return read({
            messages,
            next_cursor: lower > 1 ? String(lower) : null,
            newer_cursor: upper < newestId ? String(upper) : null,
          });
        }
        if (params?.after !== undefined) {
          if (longSession && anchorSample === 'after-hang') return new Promise<never>(() => {});
          if (longSession && anchorSample === 'after-slow') await delay(2500);
          if (longSession && anchorSample === 'after-error') {
            throw new Error('공개 예시: 새 쪽 메시지를 불러오지 못했습니다.');
          }
          const remaining = history.filter(message => message.id > Number(params.after));
          const messages = remaining.slice(-100);
          const newestId = history[0].id;
          const newestInPage = messages[0]?.id;
          return read({
            messages,
            next_cursor: null,
            newer_cursor: newestInPage !== undefined && newestInPage < newestId
              ? String(newestInPage)
              : null,
          });
        }
        const before = params?.before;
        const remaining = history.filter(message => !before || message.id < Number(before));
        const messages = remaining.slice(0, 100);
        return read({ messages, next_cursor: remaining.length > 100 ? String(messages[99].id) : null });
      }
      const sample = typeof window === 'undefined'
        ? null
        : new URLSearchParams(window.location?.search ?? '').get('timelineSample');
      if (sample === 'thawing') return read({ messages: [], next_cursor: null, code: 'SESSION_ARCHIVE_THAWING', retryAfterMs: 4000 });
      if (sample === 'unavailable') return read({ messages: [], next_cursor: null, archive: { state: 'unavailable' } });
      return read({ messages: [], next_cursor: null });
    },
    // Mock upload only: the sample asset is served by the review export.
    uploadAttachment: async (_sessionId, nodeId, file) => ({ path: file.uri, filename: file.name, node_id: nodeId }),
    getPage:async id=>read({page:{...starredFolders[0].page,id,title:entryShellFolders.find((folder) => folder.projectPageId === id)?.name ?? starredFolders[0].page.title},blocks:[],stateVector:''}),
    getPlannerFolder:async (id,query)=>{
      const folder = entryShellFolderFor(id) ?? { ...folders[0], id, projectPageId: 'public-page' };
      const pageId = folder.projectPageId ?? 'public-page';
      return read({folder,page:{...starredFolders[0].page,id:pageId,title:folder.name},blocks:[],cards:[...cards.values()].filter(card=>card.folderId===id&&(query?.includeCompleted!==false||card.status!=='done')),subfolders:{items:[],nextCursor:null},sessions:{items:[],nextCursor:null}});
    },
    getFolderSnapshot:async (id,query)=>read({folder:entryShellFolderFor(id) ?? folders[0],cards:[...cards.values()].filter(card=>card.folderId===id&&(query?.includeCompleted!==false||card.status!=='done'))}),
    getPlannerFolderSessions:async(pageId,cursor)=>{
      let releaseResponse:(()=>void)|undefined;
      const gatedResponse=options.folderSessionPages==='many'&&cursor==='1'
        ?new Promise<void>(resolve=>{releaseResponse=resolve;})
        :null;
      options.onFolderSessionPageRequest?.(pageId,cursor??null,releaseResponse);
      const pageIndex=cursor===undefined?0:Number(cursor);
      const start=pageIndex*folderSessionPageSize;
      const items=folderSessions.slice(start,start+folderSessionPageSize)
        .map(session=>({agentSessionId:session.agentSessionId}));
      const result={items,nextCursor:start+folderSessionPageSize<folderSessions.length?String(pageIndex+1):null};
      if(gatedResponse)await gatedResponse;
      else if(options.folderSessionPages)await new Promise(resolve=>setTimeout(resolve,120));
      return read(result);
    },
    getPlannerFolderSubfolders:async()=>read({items:[],nextCursor:null}),
    getFolderBoardItems:async()=>read([]),
    listCards: async (folderId,query) => read({ cards: state === 'empty' ? [] : [...cards.values()].filter((card) => (!folderId || card.folderId === folderId)&&(query?.includeCompleted!==false||card.status!=='done')) }),
    listCompletedCards:async params=>{
      // 쪽 넘김(cursor)은 세지 않고 첫 쪽 조회만 센다. 첫 조회, 그다음이 갱신이다.
      if(!params.cursor)firstPageCalls+=1;
      if(options.completedError&&!params.cursor&&firstPageCalls===(options.completedError==='initial'?1:2))throw new Error('공개 예시: 완료 카드를 불러오지 못했습니다.');
      const filtered=state==='empty'?[]:[...cards.values()].filter(card=>card.status==='done'&&(!params.folderId||card.folderId===params.folderId)&&(!params.completedFrom||card.completedAt!>=params.completedFrom)&&(!params.completedBefore||card.completedAt!<params.completedBefore)&&(`${card.title} ${card.request}`.toLocaleLowerCase().includes((params.q??'').toLocaleLowerCase()))).sort((a,b)=>(b.completedAt??'').localeCompare(a.completedAt??'')||b.id.localeCompare(a.id));
      const offset=Number(params.cursor??0),limit=params.limit??60;
      return read({cards:filtered.slice(offset,offset+limit),nextCursor:offset+limit<filtered.length?String(offset+limit):null});
    },
    getCardProgress: async (id) => read(id === 'public-review-1' ? {
      cardId: id, sessionIds: ['public-session'], bundles: [
        { milestone: { id: 'sample-now-1', at: '2026-10-01T01:00:00Z', text: '요청을 확인하고 있습니다.', ask: null, turn: 'agent' }, entries: [
          { sessionId: 'public-session', eventId: 1, startedAt: '2026-10-01T01:01:00Z', at: '2026-10-01T01:02:00Z', text: '작업 대상을 살펴보았습니다.', truncated: false },
        ] },
        { milestone: { id: 'sample-now-2', at: '2026-10-01T01:10:00Z', text: '화면을 확인하고 있습니다.', ask: null, turn: 'agent' }, entries: [
          { sessionId: 'public-session', eventId: 2, startedAt: '2026-10-01T01:11:00Z', at: '2026-10-01T01:12:00Z', text: '폰과 아이패드 화면을 확인했습니다.', truncated: false },
          { sessionId: 'public-session', eventId: 3, startedAt: '2026-10-01T01:11:00Z', at: '2026-10-01T01:13:00Z', text: '긴 경과 첫 줄\n둘째 줄\n셋째 줄\n넷째 줄\n다섯째 줄', truncated: false },
        ] },
        ...(options.progressCases ? [
          { milestone: { id: 'sample-ask', at: '2026-10-01T01:20:00Z', text: '', ask: '이정표 질문으로 보여 주세요.', turn: 'agent' }, entries: [
            { sessionId: 'public-session', eventId: 4, startedAt: '2026-10-01T01:20:00Z', at: '2026-10-01T01:21:00Z', text: '질문 이정표의 경과', truncated: false },
          ] },
          { milestone: { id: 'sample-blank', at: '2026-10-01T01:30:00Z', text: '', ask: '', turn: 'agent' }, entries: [
            { sessionId: 'public-session', eventId: 5, startedAt: '2026-10-01T01:30:00Z', at: '2026-10-01T01:31:00Z', text: '빈 이정표의 경과', truncated: false },
          ] },
        ] : []),
      ],
    } : { cardId: id, sessionIds: [], bundles: [] }),
    detachCardAgents: async id => {
      await new Promise(resolve => setTimeout(resolve, 600));
      if (options.failWrites) throw Object.assign(new Error('Refused'), {status: 403});
      const card = { ...cards.get(id)!, assigneeKind: null, assigneeSessionId: null, assigneeAgentId: null, status: 'todo' as const, version: cards.get(id)!.version + 1 };
      cards.set(id, card);
      const pending = detached.has(id) ? [] : [sessions[0].agentSessionId];
      detached.set(id, pending.length);
      return {card, detached: [], stopUnconfirmed: pending};
    },
    getCard: async (id) => {
      if (options.directCardTouch && id.startsWith('public-direct-error-') && !failedDirectReads.has(id)) {
        failedDirectReads.add(id);
        throw new Error('공개 예시: 상태 선택 후 첫 카드 조회 실패');
      }
      const card = cards.get(id);
      if (!card) throw new Error('알 수 없는 공개 예시 카드');
      return { card, ...(options.home ? {
        detachAgents: detached.has(id) ? {attached:0,toStop:0,stopUnconfirmed:detached.get(id)!} : {attached:2,toStop:2,stopUnconfirmed:0},
        detachedSessions: detached.has(id) ? [sessions[1],sessions[0]] : [sessions[1]],
      } : {}), reports: card.status === 'review' || card.status === 'done' ? [{ id: `report-${id}`, cardId: id, title: '공개 보고', format: 'markdown', body: '변경을 확인해 주세요.', createdAt: time }] : [], comments: [{id:'public-comment',cardId:id,authorKind:'user',authorId:'public-user',sessionId:null,kind:'comment',body:'요청과 결과를 확인합니다.',createdAt:time}], questions: card.blockedKind === 'question' ? [{ id: 'public-question', cardId: id, sessionId: 'public-session', text: '공개 질문입니다.', options: null, answer: null, askedAt: time }] : [], sessions:options.entryShell
        ? reviewSessions.filter((session) => session.agentSessionId === card.assigneeSessionId || session.cardId === id)
        : card.assigneeSessionId?[{...sessions[0],status:options.assignment==='live'?'running':'completed',cardId:id,nodeId:'public-node',agentId:'public-agent'}]:[] };
    },
    createCard: async (body) => {
      options.onCreateCard?.(body);
      if (options.failWrites) throw new Error('공개 예시: 저장 실패');
      const card = { ...makeCard(body.queue ? 'queued' : 'todo'), id: `public-draft-${cards.size}`, title: body.title, request: body.request, folderId: body.folderId,
        assigneeKind: body.assignee?.kind ?? null, assigneeAgentId: body.assignee?.agentId ?? null,
        assigneeSessionId: body.assignee?.sessionId ?? null, assigneeUserId: body.assignee?.userId ?? null,
        nodeId: body.nodeId ?? null, modelPreset: body.modelPreset ?? null, attachments: body.attachments ?? [] };
      cards.set(card.id, card); return { card, folderId: card.folderId };
    },
    setCardStatus: async (id, status, expectedVersion, idempotencyKey) => {
      options.onCardMutation?.({ method: 'setCardStatus', id, status, expectedVersion, idempotencyKey });
      if (options.failWrites) throw new Error('공개 예시: 저장 실패');
      const current = cards.get(id);
      if (!current) throw new Error('알 수 없는 공개 예시 카드');
      if (current.version !== expectedVersion) throw new Error('공개 예시: 버전 충돌');
      const card = { ...current, status, version: current.version + 1,completedAt:status==='done'?new Date().toISOString():null };
      cards.set(id, card);
      return { folderId: card.folderId, card };
    },
    updateCard: async (id, patch, expectedVersion, idempotencyKey) => {
      options.onCardMutation?.({ method: 'updateCard', id, patch: { ...patch }, expectedVersion, idempotencyKey });
      if (options.failWrites) throw new Error('공개 예시: 저장 실패');
      const current = cards.get(id);
      if (!current) throw new Error('알 수 없는 공개 예시 카드');
      if (current.version !== expectedVersion) throw new Error('공개 예시: 버전 충돌');
      const card = { ...current, ...patch, version: current.version + 1 };
      cards.set(id, card);
      return { folderId: card.folderId, card };
    },
    getSessionsByIds:async(sessionIds)=>read(reviewSessions.filter(session=>sessionIds.includes(session.agentSessionId))),
    saveCardExecutionSettings:async(id,value,expectedVersion)=>{
      if(options.failWrites)throw new Error('공개 예시: 저장 실패');
      const current=cards.get(id)!;
      if(current.assigneeSessionId||current.version!==expectedVersion)throw new Error('공개 예시: 설정 변경 불가');
      const card={...current,...value,assigneeAgentId:value.agentId,version:current.version+1};cards.set(id,card);return {card,folderId:card.folderId};
    },
    executeCard:async(id,expectedVersion,key)=>{
      options.onCardMutation?.({ method: 'executeCard', id, expectedVersion, idempotencyKey: key });
      if(options.failWrites)throw new Error('공개 예시: 실행 실패. 기존 상태를 유지합니다.');
      const current=cards.get(id)!;const already=current.status==='running'&&!!current.assigneeSessionId;
      const card={...current,status:'running' as const,assigneeKind:'session' as const,assigneeSessionId:'public-running',version:current.version+1};cards.set(id,card);
      return {card,folderId:card.folderId,execution:{requestId:key,sessionId:'public-running',state:options.pendingExecution?'pending' as const:already?'already_running' as const:'started' as const}};
    },
    getCardExecution:async(id,key)=>({card:cards.get(id)!,folderId:cards.get(id)!.folderId,execution:{requestId:key,sessionId:'public-running',state:options.pendingExecution?'pending':'started'}}),
    getStarredFolders: async () => read({ items: state === 'empty' ? [] : starredFolders, nextCursor: null }),
    listNodes: async () => read({ nodes: state === 'empty' ? [] : [{ nodeId: 'public-node' }, { nodeId: 'public-other-node' }] }),
    listNodeAgents: async () => read({ agents: state === 'empty' ? [] : [
      { id: 'public-agent', name: '공개 예시 에이전트', default_preset: 'public-model' },
      { id: 'public-other-agent', name: '다른 예시 에이전트', default_preset: 'public-model' },
      { id: 'public-exhausted-agent', name: '소진 모델 예시 에이전트', default_preset: 'public-exhausted-model' },
      { id: 'public-exhausted-long-agent', name: '긴 소진 모델 예시 에이전트', default_preset: 'public-exhausted-long-model' },
    ] }),
    listModelPresets: async () => read({ model_presets: state === 'empty' ? [] : [
    { id: "gemini-3.8-uniform", label: "Gemini - 3.8 Flash", backend: "antigravity", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false, weekly_headroom: { status: "ok" as const, headroom: 1.4, remaining_percent: 99.7, window_remaining_percent: 98.3, resets_at: "2026-10-20T16:54:02Z", observed_at: "2026-10-14T00:00:00Z", quota_label: "7일" } },
    { id: "gemini-4-argon", label: "Gemini - 4 Argon", backend: "antigravity", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false, weekly_headroom: { status: "ok" as const, headroom: 1.4, remaining_percent: 99.7, window_remaining_percent: 98.3, resets_at: "2026-10-20T16:54:02Z", observed_at: "2026-10-14T00:00:00Z", quota_label: "7일" } },
      { id: 'public-model', label: '사용 가능한 예시 모델', backend: 'codex', available: true,
        reason: null, reason_label: null, resets_at: null, usage_warning: false },
      { id: 'public-exhausted-model', label: '사용량 소진 예시 모델', backend: 'codex', available: true,
        reason: 'quota_exhausted', reason_window: 'seven_day', quota_label: '7일', reason_label: '7일 사용량 제한', resets_at: new Date(2030, 10, 28, 12, 20).toISOString(), usage_warning: false },
      { id: 'public-exhausted-long-model', label: 'Codex - 6.1 Quebec', backend: 'codex', available: true,
        reason: 'quota_exhausted', reason_window: 'seven_day', quota_label: '7일', reason_label: '7일 사용량 제한', resets_at: new Date(2030, 10, 28, 12, 20).toISOString(), usage_warning: false },
      { id: 'public-rejected-model', label: '거부 중 예시 모델', backend: 'codex', available: false,
        reason: 'limit_rejected', reason_window: 'five_hour', reason_label: '5시간 한도 거부 중', resets_at: rejectedTodayResetAt, usage_warning: false },
      { id: 'public-rejected-weekly-model', label: 'Claude - Model A', backend: 'claude', available: false,
        reason: 'limit_rejected', reason_window: 'seven_day', reason_label: '7일 한도 거부 중', resets_at: '2030-01-02T03:04:00.000Z', usage_warning: false },
      { id: 'public-unavailable-model', label: '사용 불가 예시 모델', backend: 'codex', available: false,
        reason: 'env_unresolved', reason_label: '키 미설정', resets_at: null, usage_warning: false },
    ] }),
  };
  const query = typeof window === 'undefined' ? null : new URLSearchParams(window.location?.search ?? '');
  if (query?.get('section') === 'cardDesk' && query.has('evidence')) {
    const attachments = buildAttachmentReviewApi(api as ApiClient);
    return { ...api, readAttachmentMedia: (_id: string, context: Parameters<ApiClient['readAttachmentMedia']>[1]) => attachments.readAttachmentMedia('review-attachment-video', context) } as ApiClient;
  }
  return api as ApiClient;
}
export function message(type: SessionEvent['type'], text: string): SessionEvent {
  return { id: 'public-' + type, type, data: { text } };
}
export const guidance = '이 프로젝트는 공개 fixture만 사용합니다.\n현재 앱의 표시와 상호작용을 확인합니다.\n'.repeat(6);
