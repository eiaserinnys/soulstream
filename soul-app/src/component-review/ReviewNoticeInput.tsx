import { View } from 'react-native';
import type { ReportTimelineRowLine } from '../../../packages/wire-schema/src/persistent_report';
import { ReportTimelineRow } from '../components/chat/ReportTimelineRow';
import { toSessionEvent } from '../components/chat/groupChatEvents';
import { EventRenderer } from '../components/events/EventRenderer';
import { NoticeInputLinesProvider } from '../components/events/NoticeInputLine';
import { useTokens } from '../theme';
import { noticeInputHistory } from './notice-input-fixtures';

export function ReviewNoticeInput() {
  const t = useTokens();
  return <NoticeInputLinesProvider>
    <View testID="review-notice-input" style={{ paddingHorizontal: t.spacing.xl, backgroundColor: t.persistentSession.paper }}>
      {[...noticeInputHistory].reverse().map(message => message.event_type === 'report_timeline'
        ? <ReportTimelineRow key={message.id} presentation="manuscript" line={message.payload as unknown as ReportTimelineRowLine} />
        : <EventRenderer key={message.id} presentation="manuscript" sessionId="review-notice-input" event={toSessionEvent(message)} />)}
    </View>
  </NoticeInputLinesProvider>;
}
