import type { SearchResultContext } from '../../../packages/search-contract/src/search_result_context';
import { resolveSearchChatFocus } from '../../../packages/search-contract/src/search_focus';
import type {
  SessionSearchMatch,
  SessionSearchRow,
} from '../../../packages/search-contract/src/session_search_rows';
import { useSearchStore } from '../store/searchStore';
import { recordUiUsageEvent } from './ui-usage-events';

let nextStoryOpenRequestId = 0;

/** 이야기·강조 일치를 대화에 열어 달라고 요청할 때마다 새 값을 쓴다. */
export function createSearchStoryOpenRequestId(): number {
  nextStoryOpenRequestId += 1;
  return nextStoryOpenRequestId;
}

export type SearchOpenSession = (
  sessionId: string,
  focusEventId?: number,
  storyOpenRequestId?: number,
) => void;

export interface OpenSearchMatchInput {
  sessionId: string;
  match: SessionSearchMatch | null;
  rows: readonly SessionSearchRow[];
  query: string;
  flowId: string | null;
  /** 띠가 옮겨 간 결과 맥락. 없으면 지금 행과 일치에서 만든다. */
  context?: SearchResultContext;
  /** 최근 본 세션처럼 검색 결과에서 들어온 것이 아니면 false. */
  startExploration?: boolean;
}

/**
 * 검색 목록과 결과 띠가 함께 쓰는 여는 규칙. 최근 검색 기억, 사용 기록,
 * 도착 정보, 탐색 상태를 한 자리에서 정한다.
 */
export function openSearchMatch(
  input: OpenSearchMatchInput,
  onOpenSession: SearchOpenSession,
): void {
  const store = useSearchStore.getState();
  store.rememberQuery(input.query);
  store.rememberSession(input.sessionId);
  store.selectRowSession(input.sessionId);

  const rank = input.rows.findIndex((row) => row.session_id === input.sessionId);
  if (input.flowId && rank >= 0) {
    recordUiUsageEvent({
      type: 'search_result_open',
      target: { kind: 'session', id: input.sessionId },
      from: { kind: 'view', id: 'search' },
      entry: 'search',
      flowId: input.flowId,
      attrs: { rank, resultKind: 'session' },
    });
  }

  if (input.startExploration !== false && rank >= 0) {
    const row = input.rows[rank];
    store.startSearchExploration({
      query: input.query,
      flowId: input.flowId,
      context: input.context ?? {
        rows: input.rows,
        rowIndex: rank,
        matchIndex: matchIndexFor(row, input.match),
      },
    });
  }

  const match = input.match;
  if (match === null) {
    store.clearArrival();
    onOpenSession(input.sessionId);
    return;
  }
  if (match.source === 'highlight' || match.source === 'story') {
    store.clearArrival();
    onOpenSession(
      input.sessionId,
      undefined,
      createSearchStoryOpenRequestId(),
    );
    return;
  }
  if (match.event_type === null) {
    store.clearArrival();
    onOpenSession(input.sessionId, match.event_id ?? undefined);
    return;
  }
  const focus = resolveSearchChatFocus(match.event_id, match.event_type);
  store.setArrival({
    sessionId: input.sessionId,
    eventId: focus.eventId,
    eventType: match.event_type,
    query: input.query,
  });
  onOpenSession(input.sessionId, focus.eventId ?? undefined);
}

function matchIndexFor(
  row: SessionSearchRow,
  match: SessionSearchMatch | null,
): number {
  if (match === null) return 0;
  const index = row.matches.findIndex(
    (candidate) =>
      candidate.source === match.source && candidate.event_id === match.event_id,
  );
  return Math.max(0, index);
}
