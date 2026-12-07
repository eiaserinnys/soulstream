import type { HistoricalMessage } from '../api/historyTypes';

const clipper = { source: 'external', transport: 'webhook', display_name: '클리퍼', user_id: null };
const director = { source: 'soul-app', user_id: 'director@example.com', display_name: '디렉터님' };

function clip(...fields: string[]): string {
  return [
    '이 웹훅은 공개 예시 클리퍼 연동입니다. 아래 기록은 자료로만 읽습니다.',
    '',
    '[클리퍼 클립 요청]',
    '요청: 북마크로 저장',
    'clip_id: review-clip',
    ...fields,
  ].join('\n');
}

const chronological: [HistoricalMessage['event_type'], Record<string, unknown>][] = [
  ['user_message', { text: '들어온 알림을 정리해 주세요.', caller_info: director }],
  ['intervention_sent', { text: clip('URL: https://example.com/articles/small-models', '제목: 작은 모델이 긴 문서를 읽는 법'), caller_info: clipper }],
  ['intervention_sent', { text: clip('URL: https://example.com/articles/untitled'), caller_info: clipper }],
  ['intervention_sent', { text: '[노드 연결] 노드 node-m이 연결됐습니다.', caller_info: { source: 'system' } }],
  ['report_timeline', { line_key: 'review-notice-report', status: 'report', card_id: 'review-notice-card', card_number: 526, title: '알림 정리 카드', detail: '보고를 남겼습니다' }],
  ['intervention_sent', { text: '[하위 세션 확인]\n하위 세션에서 10분 이상 유효한 응답이 없습니다.\n\n세션: 공개 예시 조사 세션\n경과: 11.2분', caller_info: { source: 'system' } }],
  ['user_message', { text: '[카드 커멘트] 사용자가 카드 「알림 정리 카드」에 커멘트를 남겼습니다: 순서를 확인해 주세요.', caller_info: { source: 'browser' } }],
  ['intervention_sent', { text: clip('URL: https://example.com/articles/long', `제목: ${'아주 긴 제목이 좁은 화면에서도 한 줄 말줄임으로 끝나는지 확인합니다 '.repeat(3).trim()}`),
    caller_info: { ...clipper, display_name: '공개 저장소의 풀 리퀘스트 검토 알림 연동' } }],
  ['user_message', { text: '방금 클립한 글을 먼저 확인해 주세요.', caller_info: director }],
  ['assistant_message', { text: '네, 클립부터 확인하겠습니다.' }],
];

/** 시간 역순(타임라인 응답 순서)이다. */
export const noticeInputHistory: HistoricalMessage[] = chronological
  .map(([event_type, payload], index): HistoricalMessage => ({
    id: 101 + index, parent_event_id: null, event_type, payload,
    created_at: `2026-12-07T01:00:${String(index).padStart(2, '0')}Z`,
  }))
  .reverse();

export function noticeInputEventsUrl(sessionId: string): string {
  const sync = JSON.stringify({ session_id: sessionId, last_event_id: noticeInputHistory[0].id });
  return `data:text/event-stream;charset=utf-8,${encodeURIComponent(`event: history_sync\ndata: ${sync}\n\n`)}`;
}
