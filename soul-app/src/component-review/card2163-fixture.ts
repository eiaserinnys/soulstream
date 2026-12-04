import { mapCardSession } from '../api/cardEndpoints';
import type { CardDetail, CardDto, CardDetailWire } from '../api/cardTypes';

const at = (minute: string) => `2026-12-04T00:${minute}:00Z`;
const session = (sessionId: string, agentName: string, callerSessionId: string | null, status: string, minute: string, text: string, kind: 'text' | 'tool' = 'text') => mapCardSession({
  sessionId, agentName, displayName: agentName, agentId: sessionId, callerSessionId, status, nodeId: 'eiaserinnys', modelLabel: 'Codex - 6.2 Sol',
  createdAt: at(minute), updatedAt: at(minute), lastActivity: { kind, text, at: at(minute) },
} as CardDetailWire['sessions'][number]);

export function card2163Detail(card: CardDto): CardDetail {
  const assigned = session('history-main', '서소영', null, 'running', '01', '원문 대사와 화면을 다시 대조하고 있습니다.');
  const done = session('history-done', '세라피엘', 'history-main', 'completed', '03', '휴대폰 폭에서 두 검증 표를 확인했습니다.');
  const child = session('history-child', '로젤린', 'history-main', 'running', '04', 'Bash 작업 파일에서 긴 결과를 확인하는 중입니다.', 'tool');
  const grandchild = session('history-grandchild', '길이가 아주 긴 에이전트 이름 세라피엘', 'history-child', 'running', '05', '고친 화면을 휴대폰 폭에서 다시 확인하고 있습니다.');
  const orphan = session('history-orphan', '독립 세션', 'other', 'running', '06', '별도 작업 중입니다.');
  const milestone = { id: 'history-milestone', text: '고친 내용을 다시 확인하는 중', ask: null, turn: 'agent' as const, at: at('07') };
  return { card: { ...card, assigneeSessionId: assigned.agentSessionId, request: '카드 작업 이력과 세션 상태를 확인해 주세요.', createdAt: at('00'), now: null },
    sessions: [assigned, done, child], descendantSessions: [grandchild, orphan], questions: [],
    comments: [{ id: 'history-comment', cardId: card.id, authorKind: 'user', authorId: 'user', sessionId: null, kind: 'comment', body: '보고서를 확인하고 다시 살펴봐 주세요.', createdAt: at('02') }],
    reports: [{ id: 'history-report', cardId: card.id, title: '작업 결과', format: 'markdown', body: '화면과 동작을 확인했습니다.', createdAt: at('12') }],
    nowHistory: [milestone, ...['14', '16', '17', '18', '19'].map((minute, index) => ({
      ...milestone, id: `tail-${minute}`, text: `마지막 작업 ${index + 1}`, at: at(minute),
    }))], progress: card2163Progress(card.id) };
}

export function card2163Progress(cardId: string) {
  const milestone = { id: 'history-milestone', text: '고친 내용을 다시 확인하는 중', ask: null, turn: 'agent' as const, at: at('07') };
  const longProgress = [
    '# **통과야.** 작업 이력을 확인했습니다.',
    '- __대상:__ PR `2612`\n- [검수 범위](https://example.com)와 nl_내러티브\n1. 폰과 태블릿 경과 미리보기',
    '전문을 펼친 채 다른 글과 링크를 차례로 읽었습니다.',
    '[검수 자료](https://example.com)를 열어 원문과 대조했습니다.',
  ].join('\n\n');
  const texts = [longProgress, '[짧은 검수 자료](https://example.com)를 확인했습니다.', '진행 상황을 기록했습니다.',
    longProgress, '가장 최근 경과를 기록했습니다.'];
  return { cardId, sessionIds: ['history-main'], bundles: [{ milestone, entries: ['08', '09', '10', '13', '15'].map((minute, index) => ({
    sessionId: 'history-main', eventId: index + 1, startedAt: at(minute), at: at(minute),
    text: texts[index]!, truncated: index === 0,
  })) }] };
}
