import { createApiRequestContext } from '../api/clientCore';
import { createSearchEndpoints } from '../api/searchEndpoints';
import type { Session } from '../api/types';
import { entryShellFolders, entryShellSessions } from './fixtures';

type EvidenceSample = {
  source: string;
  event_id: number | null;
  excerpt: string;
  event_type: string | null;
};

function projection(
  sessionId: string,
  title: string,
  excerpt: string,
  folderIndex: number,
  status: string,
  details: {
    card?: { number: number; title: string; status: string };
    agentName?: string;
    reviewRequired?: boolean;
    eventType?: string;
    evidence?: EvidenceSample[];
    nameOnly?: boolean;
  } = {},
) {
  const folder = entryShellFolders[folderIndex];
  const eventType = details.eventType ?? 'assistant_message';
  return {
    session_id: sessionId, card_id: details.card ? 'public-search-card' : null,
    card_number: details.card?.number ?? null,
    card_title: details.card?.title ?? null,
    card_status: details.card?.status ?? null,
    title, excerpt, folder_id: folder.id, node_id: 'public-node', status, created_at: '2026-11-29T02:00:00Z',
    backend: 'codex', updated_at: '2026-11-30T02:00:00Z', folder_name: folder.name, parent_session_id: null,
    agent_name: details.agentName ?? null,
    review_required: details.reviewRequired === true,
    best_match: details.nameOnly
      ? { event_id: null, match_source: 'name', excerpt, event_type: null }
      : { event_id: 11, match_source: 'message', excerpt, event_type: eventType },
    evidence: details.nameOnly ? [] : details.evidence ?? [{
      source: 'message', event_id: 11, excerpt, event_type: eventType,
    }],
    session_url: `/?session=${sessionId}&event=11`,
  };
}

function sampleSession(id: string, displayName: string, overrides: Partial<Session> = {}): Session {
  return { ...entryShellSessions[0], agentSessionId: id, displayName, ...overrides };
}

const BAND_SESSION_COUNT = 120;

function bandSessionId(index: number): string {
  return `public-band-${String(index + 1).padStart(3, '0')}`;
}

function bandSessionTitle(index: number): string {
  return `공개 띠 세션 ${index + 1}`;
}

const bandSessions: Session[] = Array.from({ length: BAND_SESSION_COUNT }, (_, index) =>
  sampleSession(bandSessionId(index), bandSessionTitle(index), { folderId: entryShellFolders[0].id }),
);

const sampleSearchSessions: Session[] = [
  ...entryShellSessions,
  ...bandSessions,
  sampleSession('public-search-untitled', '', { folderId: entryShellFolders[1].id }),
  sampleSession('public-search-archived', '보관된 공개 세션', {
    folderId: entryShellFolders[1].id,
    historyArchived: true,
    reviewRequired: true,
  }),
  sampleSession('public-search-long-card', '긴 카드 이름을 가진 공개 세션', {
    folderId: entryShellFolders[0].id,
  }),
  sampleSession('public-search-long-excerpt', '긴 발췌 공개 세션', { folderId: entryShellFolders[1].id }),
  sampleSession('public-search-url', '긴 주소가 있는 공개 세션', { folderId: entryShellFolders[0].id }),
  sampleSession('public-search-late', '늦게 도착한 공개 세션', { folderId: entryShellFolders[1].id }),
];

const LONG_EXCERPT = `${'가'.repeat(120)} sample이 문장 뒤쪽에 있는 발췌`;
const LONG_URL = 'https://example.invalid/very/long/path/with/many/segments/that/keeps/going/and/going/sample.txt';

function matchPayload() {
  return {
    session_results: [
      projection('public-shell-session-0', '담당 카드에 연결된 공개 세션', '검색어 sample이 들어간 공개 예시 발췌', 0, 'running', {
        agentName: '서소영',
        evidence: [
          { source: 'message', event_id: 11, excerpt: '검색어 sample이 들어간 공개 예시 발췌', event_type: 'user_message' },
          { source: 'message', event_id: 12, excerpt: 'sample에 대한 에이전트 응답', event_type: 'assistant_message' },
          { source: 'tool', event_id: 13, excerpt: 'sample 도구 실행 기록', event_type: 'tool_result' },
        ],
      }),
      projection('public-search-untitled', '', '이름이 없는 세션의 sample 발췌', 1, 'completed', {
        card: { number: 1421, title: '공개 예시 카드', status: 'completed' },
      }),
      projection('public-search-review', '검토가 필요한 공개 세션', '검토 대기 sample 발췌', 1, 'running', {
        reviewRequired: true,
        agentName: '로젤린',
      }),
      projection('public-search-archived', '보관된 공개 세션', '보관된 sample 발췌', 1, 'completed'),
      projection('public-search-long-card', '긴 카드 이름이 붙은 공개 세션', '긴 카드 이름을 가진 sample 발췌', 0, 'running', {
        card: { number: 2527, title: '아주 길고 자세한 공개 카드 이름입니다 화면 폭을 넘기도록 이어집니다', status: 'running' },
        agentName: '로젤린',
      }),
      projection('public-search-long-excerpt', '긴 발췌 공개 세션', LONG_EXCERPT, 1, 'completed'),
      projection('public-search-url', '긴 주소가 있는 공개 세션', `${LONG_URL} 경로에서 연 sample 출력`, 0, 'running', {
        agentName: '서소영',
      }),
    ],
    results: [
      result('public-shell-session-1', 21, 'assistant_message', '공개 예시 본문의 sample 주변 글'),
      result('public-shell-session-2', 22, 'thinking_delta', 'sample 생각의 갈래'),
      result('public-shell-session-3', 23, 'tool_result', 'sample 도구 결과'),
      result('public-shell-session-4', 24, 'assistant_message', 'sample 요약 글', 'turn_summary'),
      result('public-shell-session-5', 25, 'tool_use', 'sample 도구 호출'),
      result('public-search-event-only', 31, 'assistant_message', '세션 정보 없이 이벤트만 있는 sample 본문'),
    ],
    search_status: {
      query_expansion: { status: 'skipped', latency_ms: 0 },
      search_latency_ms: 120,
    },
  };
}

function result(
  sessionId: string,
  eventId: number,
  eventType: string,
  preview: string,
  matchSource = 'message',
) {
  return { session_id: sessionId, event_id: eventId, event_type: eventType, match_source: matchSource, preview, score: 1 };
}

function latePayload() {
  const sample = matchPayload();
  return {
    ...sample,
    results: [...sample.results, result('public-search-late', 34, 'assistant_message', '늦게 도착한 sample 결과')],
  };
}

function bandEvidence(index: number): EvidenceSample[] {
  if (index === 0) {
    return [
      { source: 'message', event_id: 41, excerpt: '공개 띠 첫 세션의 sample 대화', event_type: 'user_message' },
      { source: 'message', event_id: 42, excerpt: 'sample에 대한 공개 띠 첫 세션의 응답입니다. 발췌가 길어 두 줄로 접히는지 확인하는 문장이 이어집니다.', event_type: 'assistant_message' },
      { source: 'tool', event_id: 43, excerpt: 'sample 도구 실행 기록 https://example.invalid/very/long/path/with/many/segments/that/keeps/going/and/going/sample.txt', event_type: 'tool_result' },
      { source: 'message', event_id: 44, excerpt: 'sample 생각의 갈래에서 이어진 공개 띠 첫 세션의 발췌', event_type: 'thinking' },
      { source: 'message', event_id: 45, excerpt: 'sample 요약 글에서 가져온 공개 띠 첫 세션의 발췌', event_type: 'assistant_message' },
    ];
  }
  if (index === 2) {
    return [
      { source: 'message', event_id: 61, excerpt: '공개 띠 셋째 세션의 sample 대화', event_type: 'user_message' },
    ];
  }
  return [];
}

function bandPayload() {
  const sample = matchPayload();
  return {
    ...sample,
    session_results: Array.from({ length: BAND_SESSION_COUNT }, (_, index) => {
      const nameOnly = index === 5;
      return projection(
        bandSessionId(index),
        bandSessionTitle(index),
        nameOnly ? '이름으로만 찾은 공개 세션' : `공개 띠 발췌 ${index + 1}에서 찾은 sample`,
        0,
        'completed',
        { nameOnly, evidence: bandEvidence(index) },
      );
    }),
    results: [],
  };
}

function titleLayoutPayload() {
  const sample = matchPayload();
  return {
    ...sample,
    session_results: [
      projection('public-search-title-empty', '', '검색어 sample이 들어간 긴 발췌입니다. 제목이 충분한 공간을 차지하는지 확인하기 위한 대화 내용입니다.', 1, 'completed'),
      projection('public-search-title-long', '검색 결과에서 한 줄 말줄임으로 표시해야 하는 아주 길고 자세한 세션 제목입니다', '검색어 sample이 들어간 다른 세션의 발췌입니다.', 0, 'completed'),
    ],
    results: sample.results.slice(0, 1),
  };
}

const emptyPayload = {
  session_results: [],
  results: [],
  search_status: { query_expansion: { status: 'skipped', latency_ms: 0 }, search_latency_ms: 40 },
};

export function searchSampleApi() {
  const search = typeof window === 'undefined' ? '' : window.location?.search ?? '';
  const params = new URLSearchParams(search);
  const scenario = params.get('searchSample');
  if (
    scenario !== '1'
    && scenario !== 'empty'
    && scenario !== 'error'
    && scenario !== 'late'
    && scenario !== 'loading'
    && scenario !== 'band'
  ) {
    return {};
  }
  const titleLayout = params.get('searchTitleSample') === '1';
  const { searchSessionMessages } = createSearchEndpoints({
    ...createApiRequestContext(''),
    authFetch: async (url: string) => {
      const request = new URL(url, 'https://review.invalid');
      const query = request.searchParams.get('q') ?? '';
      if (scenario === 'loading') {
        return new Promise<Response>(() => undefined);
      }
      if (!query.includes('sample')) {
        return new Response(JSON.stringify({}), { headers: { 'Content-Type': 'application/json' } });
      }
      if (scenario === 'error') {
        return new Response(JSON.stringify({ detail: '공개 예시: 검색 요청 실패' }), {
          status: 500,
          statusText: 'Internal Server Error',
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (scenario === 'empty') {
        return new Response(JSON.stringify(emptyPayload), { headers: { 'Content-Type': 'application/json' } });
      }
      const expanded = request.searchParams.get('session_search_mode') === 'expanded';
      const payload = titleLayout
        ? titleLayoutPayload()
        : scenario === 'band'
          ? bandPayload()
          : scenario === 'late' && expanded
            ? latePayload()
            : matchPayload();
      if (scenario === 'late' && expanded) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      return new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json' } });
    },
  });
  return {
    searchSessionMessages,
    getSessionEvent: async (sessionId: string, eventId: number) => ({
      id: String(eventId),
      type: 'assistant_message' as const,
      data: {
        session_id: sessionId,
        text: `원문 보기 예시 본문 sample ${eventId}`,
      },
    }),
    getSessionsByIds: async (sessionIds: readonly string[]) => {
      if (params.has('holdSessions')) {
        await new Promise(resolve => window.addEventListener('releaseSessions', resolve, { once: true }));
      }
      return sampleSearchSessions.filter((session) => sessionIds.includes(session.agentSessionId))
        .map(session => session.agentSessionId === 'public-shell-session-0' && sessionIds.length === 1
          ? { ...session, cardTitle: '최근 열어 본 카드' }
          : session);
    },
    searchSessions: async ({ query }: { query: string }) => {
      const sessions = query.includes('sample') && !titleLayout && scenario !== 'empty' && scenario !== 'error'
        ? entryShellSessions.slice(0, 2)
        : [];
      return { sessions, total: sessions.length, hasMore: false, nextCursor: null };
    },
  };
}
