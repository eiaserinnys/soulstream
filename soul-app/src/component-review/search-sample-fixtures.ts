import { createApiRequestContext } from '../api/clientCore';
import { createSearchEndpoints } from '../api/searchEndpoints';
import { entryShellFolders, entryShellSessions } from './fixtures';

type EvidenceSample = {
  source: string;
  event_id: number | null;
  excerpt: string;
  event_type: string | null;
};

function projection(
  sessionId: string,
  title: string | null,
  excerpt: string,
  folderIndex: number,
  status: string,
  details: {
    card?: { number: number; title: string; status: string };
    agentName?: string;
    reviewRequired?: boolean;
    eventType?: string;
    evidence?: EvidenceSample[];
  } = {},
) {
  const folder = entryShellFolders[folderIndex];
  const eventType = details.eventType ?? 'assistant_message';
  return {
    session_id: sessionId, title, excerpt, folder_id: folder.id, node_id: 'public-node', status, backend: 'codex',
    updated_at: '2026-11-30T02:00:00Z', folder_name: folder.name, parent_session_id: null,
    card_number: details.card?.number ?? null,
    card_title: details.card?.title ?? null,
    card_status: details.card?.status ?? null,
    agent_name: details.agentName ?? null,
    review_required: details.reviewRequired === true,
    best_match: {
      event_id: 11, match_source: 'message', excerpt, event_type: eventType,
    },
    evidence: details.evidence ?? [{
      source: 'message', event_id: 11, excerpt, event_type: eventType,
    }],
  };
}

function matchPayload() {
  const folder = entryShellFolders[1];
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
      projection('public-search-untitled', null, '이름이 없는 세션의 sample 발췌', 1, 'completed', {
        card: { number: 1421, title: '공개 예시 카드', status: 'completed' },
      }),
      projection('public-search-review', '검토가 필요한 공개 세션', '검토 대기 sample 발췌', 1, 'running', {
        reviewRequired: true,
        agentName: '로젤린',
      }),
    ],
    results: ([
      ['public-shell-session-1', 21, 'assistant_message', 'message'],
      ['public-shell-session-2', 22, 'thinking_delta', 'message'],
      ['public-shell-session-3', 23, 'tool_result', 'message'],
      ['public-shell-session-4', 24, 'assistant_message', 'turn_summary'],
      ['public-shell-session-5', 25, 'tool_use', 'message'],
    ] as const).map(([session_id, event_id, event_type, match_source]) => ({
      session_id, event_id, event_type, match_source, preview: '공개 예시 본문의 sample 주변 글', score: 1,
    })),
    navigation_results: [{
      kind: 'folder', id: folder.id, title: folder.name, folder_id: folder.id, project_page_id: folder.projectPageId,
    }],
  };
}

function titleLayoutPayload() {
  const sample = matchPayload();
  return {
    ...sample,
    session_results: [
      projection('public-search-title-empty', null, '검색어 sample이 들어간 긴 발췌입니다. 제목이 충분한 공간을 차지하는지 확인하기 위한 대화 내용입니다.', 1, 'completed'),
      projection('public-search-title-long', '검색 결과에서 한 줄 말줄임으로 표시해야 하는 아주 길고 자세한 세션 제목입니다', '검색어 sample이 들어간 다른 세션의 발췌입니다.', 0, 'completed'),
    ],
    results: sample.results.slice(0, 1),
  };
}

export function searchSampleApi() {
  const search = typeof window === 'undefined' ? '' : window.location?.search ?? '';
  if (new URLSearchParams(search).get('searchSample') !== '1') return {};
  const titleLayout = new URLSearchParams(search).get('searchTitleSample') === '1';
  const { searchSessionMessages } = createSearchEndpoints({
    ...createApiRequestContext(''),
    authFetch: async (url: string) => {
      const query = new URL(url, 'https://review.invalid').searchParams.get('q') ?? '';
      return new Response(JSON.stringify(query.includes('sample') ? (titleLayout ? titleLayoutPayload() : matchPayload()) : {}),
        { headers: { 'Content-Type': 'application/json' } });
    },
  });
  return {
    searchSessionMessages,
    searchSessions: async ({ query }: { query: string }) => {
      const sessions = query.includes('sample') && !titleLayout ? entryShellSessions.slice(0, 2) : [];
      return { sessions, total: sessions.length, hasMore: false, nextCursor: null };
    },
  };
}
