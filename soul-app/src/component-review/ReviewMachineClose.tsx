// 카드 #2041: 기계 확인으로 닫는 카드의 앱 검수 견본. 운영과 같은 부품을 로컬 표본으로 그리고 서버에는 묻지 않는다.
//   ?section=machineClose&scene=deck|items|create&state=normal|marks|only|long|plain (deck) mixed|plain|done (items)
import { useMemo, useState } from 'react';
import { View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ApiClient } from '../api/client';
import type { CardDetail } from '../api/cardTypes';
import type { PersistentReportEntry } from '../../../packages/wire-schema/src/persistent_report';
import { calculatePersistentSessionLayout } from '../../../packages/soul-ui/src/lib/persistent-session-layout';
import { useDeviceType, useTokens } from '../theme';
import { ContentLinkProvider } from '../navigation/ContentLinkProvider';
import { ChatUiControllerProvider } from '../components/chat-ui/ChatUiControllerProvider';
import { PersistentReportPager } from '../components/persistent/PersistentReportPager';
import { PersistentReportCardExpansion } from '../components/persistent/PersistentReportCardExpansion';
import { usePersistentReport } from '../components/persistent/usePersistentReport';
import { usePersistentReportSend } from '../components/persistent/usePersistentReportSend';
import { usePersistentCardCompletion } from '../components/persistent/usePersistentCardCompletion';
import { minimumReportBubbleHeight } from '../components/persistent/persistentReportStyles';
import { PERSISTENT_SESSION_FRAME as FRAME } from '../components/persistent/persistentSessionFrame';
import { SwayCharacter } from '../components/persistent/SwayCharacter';
import { CardStatusChip } from '../components/planner/CardRow';
import { CardDetailContent } from '../components/planner/CardDetailSheet';
import { CardCreateSheet } from '../components/planner/CardCreateSheet';
import { ChatComposer } from '../components/chat/ChatComposer';
import { persistentReportStatusCard } from '../lib/persistent-report-card';
import { machineCloseCards, machineCloseDecks, machineCloseItemCards, machineCloseQuestion } from './machine-close-fixtures';

const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : new URLSearchParams();
const scene = params.get('scene') ?? 'deck';
const state = params.get('state') ?? 'normal';

function createMachineCloseApi(): ApiClient {
  const api: Pick<ApiClient, 'listCards' | 'getCard' | 'getCardProgress' | 'intervene' | 'getSessionsByIds'> = {
    listCards: async () => ({ cards: machineCloseCards }),
    getCard: async id => {
      const card = machineCloseCards.find(item => item.id === id);
      if (!card || params.get('fail') === '1') throw new Error('공개 예시: 카드를 불러오지 못했습니다.');
      const detail: CardDetail = { card, reports: [], questions: card.id === 'c2044' ? [{ id: 'q2044', cardId: 'c2044', sessionId: 'preview-agent',
        text: machineCloseQuestion.context, options: machineCloseQuestion.options, answer: null, askedAt: machineCloseQuestion.updated_at }] : [], sessions: [], nowHistory: [], comments: [] };
      return detail;
    },
    getCardProgress: async id => ({ cardId: id, sessionIds: [], bundles: [] }),
    intervene: async () => ({ delivered: true, outcome: 'delivered' as const }),
    getSessionsByIds: async () => [],
  };
  return api as unknown as ApiClient;
}

function DeckScene({ api }: { api: ApiClient }) {
  const t = useTokens();
  const phone = useDeviceType() === 'phone';
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const data = machineCloseDecks[state] ?? machineCloseDecks.normal!;
  const report = usePersistentReport('review-machine-close', true, api, data.entries, undefined);
  const reportSend = usePersistentReportSend('review-machine-close', api, report.entries, report.server, 'completed', () => {},
    { begin: report.beginAnsweredHold, confirm: report.holdAnswered, release: report.releaseAnsweredHold });
  const completion = usePersistentCardCompletion(api);
  const [sheet, setSheet] = useState<PersistentReportEntry | null>(null);
  const [closedExpanded, setClosedExpanded] = useState(false);
  const [text, setText] = useState('');
  const column = phone ? width - t.foundation.pageInset * 2 : FRAME.landscape.conversation;
  const left = (width - column) / 2;
  const layout = calculatePersistentSessionLayout({ app: { left: 0, top: 0, width, height },
    header: { left: 0, top: 0, width, height: FRAME.header + insets.top },
    main: { left, top: FRAME.header + insets.top, width: column, height: height - FRAME.header - insets.top },
    baselineBottom: height - insets.bottom - t.uiSpacing.lg, inputRowHeight: t.hitTarget.min,
    rowBottomGap: t.spacing.xs, pointerFine: false, showCharacter: true, phoneConfigured: phone,
    reportBubble: { widthScale: 1, minimumHeight: minimumReportBubbleHeight(t) } });
  const pager = <PersistentReportPager entries={reportSend.entries} index={report.index} api={api} sessionId="review-machine-close" completion={completion}
    onSelect={report.select} onDismiss={async () => {}} onFocusComposer={() => {}} machineClosed={data.closed}
    closedExpanded={closedExpanded} onClosedExpandedChange={setClosedExpanded}
    bubble={Boolean(layout.reportBubble)} maxHeight={layout.reportBubble?.maxHeight ?? layout.reportViewMaxHeight}
    renderCardStatus={entry => { const statusCard = persistentReportStatusCard(entry); return statusCard ? <CardStatusChip card={statusCard} detail /> : null; }}
    renderCardDetails={phone ? undefined : (entry, publish) => <PersistentReportCardExpansion key={entry.key} api={api} entry={entry} onQuestionView={publish} />}
    onOpenCardDetails={phone ? setSheet : undefined} send={reportSend} />;
  if (phone && sheet) return <View style={{ flex: 1, backgroundColor: t.colors.background }}>
    <CardDetailContent visible api={api} cardId={sheet.card_id ?? 'c2047'} onClose={() => setSheet(null)} />
  </View>;
  return <View testID="machine-close-deck" style={{ flex: 1, backgroundColor: t.persistentSession.paper, paddingTop: insets.top, paddingBottom: insets.bottom }}>
    <View style={{ flex: 1, minHeight: 0, width: column, alignSelf: 'center', gap: t.uiSpacing.lg }}>
      {phone || !layout.reportBubble ? pager : null}
    </View>
    <View style={{ width: column, alignSelf: 'center' }}><ChatComposer input={text} onChangeInput={setText} onSend={() => setText('')} onPickAttachment={() => {}}
      uploading={false} sending={false} voiceControls={null} presentation="manuscript" /></View>
    {layout.body ? <View pointerEvents="none" style={{ position: 'absolute', left: layout.body.left, top: layout.body.top, width: layout.body.width, height: layout.body.height }}>
      <SwayCharacter width={layout.body.width} height={layout.body.height} shown motionEnabled={false} active={false} />
    </View> : null}
    {layout.reportBubble ? <View style={{ position: 'absolute', left: layout.reportBubble.left, bottom: height - layout.reportBubble.bottom, width: layout.reportBubble.width }}>{pager}</View> : null}
  </View>;
}

export function ReviewMachineClose() {
  const t = useTokens();
  const api = useMemo(createMachineCloseApi, []);
  const insets = useSafeAreaInsets();
  return <ContentLinkProvider><ChatUiControllerProvider sessionId="review-machine-close" appendGeneratedText={() => ({ ok: true })}>
    {scene === 'create' ? <View style={{ flex: 1, backgroundColor: t.colors.background }}><CardCreateSheet api={null} onClose={() => {}} /></View>
      : scene === 'items' ? <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: t.colors.background }}>
        <CardDetailContent visible api={api} cardId={machineCloseItemCards[state] ?? machineCloseItemCards.mixed!} onClose={() => {}} />
      </View>
        : <DeckScene api={api} />}
  </ChatUiControllerProvider></ContentLinkProvider>;
}
