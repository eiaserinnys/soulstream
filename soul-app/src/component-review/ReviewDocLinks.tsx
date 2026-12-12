import { ScrollView, View } from 'react-native';
import type { CardDetail } from '../api/cardTypes';
import { EventRenderer } from '../components/events/EventRenderer';
import { CardTimeline } from '../components/planner/CardTimeline';
import { ContentLinkProvider } from '../navigation/ContentLinkProvider';
import { cardFixture } from '../test-support/cards';
import { useTokens } from '../theme';

export function ReviewDocLinks() {
  const t = useTokens();
  const at = '2026-12-05T01:52:00Z';
  const minute = (value: number) => `2026-12-05T01:${value}:00Z`;
  const unit = '/home/user/service-root/workspace/.local/tmp/card2189/card2189-script-rewrite';
  const card = cardFixture({ id: 'review-doc-links', request: `[원본 요청서](${unit}/request.md)대로 다시 짜 주세요.`, status: 'running',
    assigneeSessionId: 'review-assignee', assigneeAgentId: null, createdAt: at });
  const detail: CardDetail = { card, sessions: [], reports: [], questions: [], comments: [{
    id: 'review-comment', cardId: card.id, authorKind: 'agent', authorId: null, sessionId: 'review-commenter', kind: 'comment',
    body: '[검토 메모](docs/review-note.md)를 남겼습니다.', createdAt: minute(54),
  }, {
    id: 'review-comment-path', cardId: card.id, authorKind: 'agent', authorId: null, sessionId: 'review-path-commenter', kind: 'comment',
    body: `[감수 기록](${unit}/review-note.md)을 남겼습니다.`, createdAt: minute(56),
  }], progress: {
    cardId: card.id, sessionIds: ['review-writer', 'review-short'], bundles: [{ milestone: null, entries: [{
      sessionId: 'review-short', eventId: 2, startedAt: at, at: minute(53), truncated: false,
      text: '[짧은 메모](docs/short-note.md)를 덧붙였습니다.',
    }, {
      sessionId: 'review-writer', eventId: 1, startedAt: at, at: minute(55), truncated: false,
      text: '두 시청자 세션의 비판을 받아들여 [script_v3.md](/home/user/workspace/.local/artifacts/script_v3.md)로 대본을 전면 개편했습니다.\n\n'
        + '[없는 파일](docs/missing.md) · [권한 없는 파일](docs/denied.md) · [다시 읽을 파일](docs/retry.md)\n\n'
        + '[시청자 반응을 모두 반영해 처음부터 다시 짠 마흔여덟 초 분량의 타이트한 대본 최종 검토본](docs/viewer-feedback-complete-rewrite-forty-eight-seconds-tight-script-final-review-candidate.md) · [바깥 문서](https://example.com/docs)\n\n'
        + '검토를 마치면 다음 판을 올리겠습니다.',
    }] }],
  } };
  return <ContentLinkProvider><View style={{ flex: 1, backgroundColor: t.colors.background }}>
    <ScrollView testID="doc-link-review" contentContainerStyle={{ padding: t.foundation.pageInset, gap: t.uiSpacing.lg }}>
      <CardTimeline detail={detail} onChooseAnswer={() => {}} />
      <View testID="doc-link-review-chat">
        <EventRenderer sessionId="review-chat" event={{ id: 'review-chat-reply', type: 'assistant_message',
          data: { text: '정리한 내용은 [대화 대본](docs/chat-script.md)에 있습니다.' } }} />
      </View>
    </ScrollView>
  </View></ContentLinkProvider>;
}
