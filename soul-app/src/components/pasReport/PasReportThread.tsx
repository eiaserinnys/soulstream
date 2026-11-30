import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import type { CardComment, CardDetail, CardQuestion, CardReport } from '../../api/cardTypes';
import { cardItemTargetText, formatCardTime } from '../../lib/card-check-item-summary';
import type { ThreadItem } from '../../../../packages/soul-ui/src/lib/pas-report-thread-core';
import { buildThread } from '../../lib/pas-report-thread-model';
import { useAgentPortraitResolver } from '../../store/agentPortraitStore';
import { withAlpha } from '../../theme/surfaceRoles';
import { useTokens, type DesignTokens } from '../../theme';
import { CompactTouchTarget } from '../CompactTouchTarget';
import { FrameLoading } from '../FrameLoading';
import { GlassButton } from '../GlassSurface';
import { LiquidGlassButton } from '../LiquidGlassButton';
import { CardCheckItems } from '../planner/CardCheckItems';
import { CardQuestionBody } from '../planner/CardQuestionBlock';
import { CardRequestView } from '../planner/CardRequestView';
import { CardProgress } from '../planner/CardProgress';
import { CardProgressError } from '../planner/CardProgressError';
import { CardMilestone } from '../planner/CardMilestone';
import { CardTextMeasure } from '../planner/CardTextMeasure';
import { CardTimeline } from '../planner/CardTimeline';
import { cardQuestionViewFromDetail, type CardQuestionView } from '../planner/card-question-viewmodel';
import type { useScrollFollow } from './useScrollFollow';
import type { PasReportWindowController } from './usePasReportWindow';

type Follow = ReturnType<typeof useScrollFollow>;

export function PasReportThread({ controller, follow, paneWidth }: { controller: PasReportWindowController; follow: Follow; paneWidth: number }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const { detail, loadState, active } = controller;
  if (!active) return <View style={styles.state} testID="pas-report-thread-empty"><Text style={styles.stateText}>{translate('app-cards:pasReport.noAgenda')}</Text></View>;
  if (!detail) {
    return loadState === 'error'
      ? <View style={styles.state} testID="pas-report-thread-error" accessibilityRole="alert">
        <Text style={styles.stateText}>{translate('app-cards:pasReport.cardError')}</Text>
        <GlassButton size="compact" variant="paper" accessibilityLabel={translate('app-cards:pasReport.retryCard')} onPress={controller.retry}>
          <Text style={styles.stateAction}>{translate('persistent:retry')}</Text>
        </GlassButton>
      </View>
      : <View style={styles.state} testID="pas-report-thread-loading"><FrameLoading text={translate('ui:common.loading')} /></View>;
  }
  // 카드마다 새로 선다. 원 요청 펼침 같은 지역 상태가 카드를 오가며 따라가지 않게 한다.
  return <ThreadBody key={detail.card.id} controller={controller} follow={follow} paneWidth={paneWidth} detail={detail} />;
}

function ThreadBody({ controller, follow, paneWidth, detail }: {
  controller: PasReportWindowController; follow: Follow; paneWidth: number; detail: CardDetail;
}) {
  const { t: translate, i18n } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const portraits = useAgentPortraitResolver();
  const thread = useMemo(() => buildThread(detail), [detail, i18n.language]);
  const portraitUri = portraits.forSession(null, detail.card.assigneeAgentId) || null;
  const items = controller.itemActions.items;
  const [visit, setVisit] = useState<{ cardId: string; initial: number[]; newly: number[] } | null>(null);
  if (visit?.cardId !== detail.card.id) {
    setVisit({ cardId: detail.card.id, initial: items.filter(item => item.display === 'confirmed').map(item => item.id), newly: [] });
  }
  const current = visit?.cardId === detail.card.id ? visit : { cardId: detail.card.id, initial: [], newly: [] };
  const setRecent = (itemId: number, confirmed: boolean) => setVisit(saved => saved && ({
    ...saved, newly: confirmed ? [...saved.newly.filter(id => id !== itemId), itemId] : saved.newly.filter(id => id !== itemId),
  }));
  return <View style={styles.threadFrame}>
    <ScrollView testID="pas-report-thread-scroll" ref={follow.scrollRef} {...follow.scrollProps} style={styles.scroll}
      contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
      <View testID="pas-report-timeline" style={styles.timeline}>
        {thread.map((item, index) => <View key={item.id} style={item.kind === 'progress' && index > 0 && thread[index - 1].kind === 'milestone' ? { marginTop: t.uiSpacing.sm - t.uiSpacing.lg } : undefined}><ThreadRow item={item} detail={detail} portraitUri={portraitUri} styles={styles} /></View>)}
      </View>
      {items.length ? <View testID="pas-report-items" style={styles.items}>
        <CardCheckItems key={detail.card.id} cardId={detail.card.id} items={items} pendingConfirmations={controller.itemActions.pendingConfirmations}
          initiallyConfirmedIds={current.initial} newlyConfirmedIds={current.newly} onConfirm={controller.itemActions.confirm}
          onSetTarget={(item, trigger) => controller.setTargetItem(item.id, trigger)} onRecentConfirmation={setRecent} paneWidth={paneWidth} />
      </View> : null}
    </ScrollView>
    {detail.progressError ? <View style={{ paddingHorizontal: t.uiSpacing.lg }}><CardProgressError onRetry={controller.retry} /></View> : null}
    {follow.following ? null : <View pointerEvents="box-none" style={styles.pillSeat}>
      <LiquidGlassButton testID="pas-report-latest-pill" borderRadius={t.foundation.radius.capsule} size="compact" variant="paper"
        accessibilityLabel={translate('persistent:thread.latest')} onPress={follow.jumpToLatest}>
        <Text style={styles.pillText}>{translate('persistent:thread.latest')}</Text>
      </LiquidGlassButton>
    </View>}
  </View>;
}

type Styles = ReturnType<typeof makeStyles>;

const ThreadRow = React.memo(function ThreadRow({ item, detail, portraitUri, styles }: {
  item: ThreadItem<CardComment, CardQuestion, CardReport>; detail: CardDetail; portraitUri: string | null; styles: Styles;
}) {
  switch (item.kind) {
    case 'request': return <RequestRow detail={detail} styles={styles} />;
    case 'milestone': return <CardMilestone item={item} />;
    case 'progress': return <CardProgress entries={item.entries} latest={item.latest} />;
    case 'comments': return <View style={styles.comments}>{item.comments.map(comment =>
      <CommentRow key={comment.id} comment={comment} detail={detail} styles={styles} />)}</View>;
    case 'question': return <QuestionRow question={item.question} detail={detail} portraitUri={portraitUri} styles={styles} />;
    case 'report': return <CardTimeline detail={{ ...detail, card: { ...detail.card, request: '', attachments: [], now: null }, reports: [item.report], questions: [], sessions: [], comments: [], nowHistory: [], statusHistory: [], progress: undefined }} onChooseAnswer={() => {}} />;
  }
});

function RequestRow({ detail, styles }: { detail: CardDetail; styles: Styles }) {
  const { t: translate } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const card = detail.card;
  return <View testID="pas-report-request" style={styles.bubble}>
    <View style={styles.labelRow}><Text style={styles.label}>{translate('app-cards:pasReport.originalRequest')}</Text><Text style={styles.time}>{formatCardTime(card.createdAt)}</Text></View>
    <View><CardTextMeasure text={card.request} onOverflow={setOverflowing} paused={expanded} />
      <CardRequestView request={card.request} attachments={card.attachments} numberOfLines={expanded ? undefined : 3} /></View>
    {overflowing ? <CompactTouchTarget accessibilityRole="button" accessibilityLabel={translate(expanded ? 'cards:requestCollapse' : 'cards:requestShowMore')}
      frameStyle={styles.foldFrame} onPress={() => setExpanded(value => !value)}>
      <Text style={styles.link}>{translate(expanded ? 'cards:collapse' : 'cards:showMore')}</Text>
    </CompactTouchTarget> : null}
  </View>;
}

function CommentRow({ comment, detail, styles }: { comment: CardComment; detail: CardDetail; styles: Styles }) {
  const { t: translate } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const target = comment.itemId != null ? cardItemTargetText(comment.itemId, detail.card.items?.find(row => row.id === comment.itemId)?.title) : null;
  const label = translate(comment.kind === 'spoken' ? 'app-cards:pasReport.spoken' : comment.authorKind === 'user' ? 'cards:user' : 'app-cards:author.assignee');
  return <View testID="pas-report-comment" style={[styles.bubble, comment.authorKind === 'user' && styles.bubbleUser]}>
    <View style={styles.labelRow}><Text style={styles.label}>{label}</Text><Text style={styles.time}>{formatCardTime(comment.createdAt)}</Text></View>
    {target ? <Text numberOfLines={1} style={styles.time}>{target}</Text> : null}
    <View><CardTextMeasure text={comment.body} onOverflow={setOverflowing} paused={expanded} />
      <CardRequestView request={comment.body} numberOfLines={expanded ? undefined : 3} /></View>
    {overflowing ? <CompactTouchTarget accessibilityRole="button" accessibilityLabel={translate(expanded ? 'cards:commentCollapse' : 'cards:commentShowMore')} frameStyle={styles.foldFrame} onPress={() => setExpanded(value => !value)}>
      <Text style={styles.link}>{translate(expanded ? 'cards:collapse' : 'cards:showMore')}</Text>
    </CompactTouchTarget> : null}
  </View>;
}

function QuestionRow({ question, detail, portraitUri, styles }: {
  question: CardQuestion; detail: CardDetail; portraitUri: string | null; styles: Styles;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const view = useMemo(() => cardQuestionViewFromDetail(question, detail.comments ?? [], detail.card.title), [question, detail.comments, detail.card.title]);
  const closed = !view.open;
  // 열린 질문의 선택지는 결재 상자 한 곳에서만 고른다. 여기서는 제목, 배경, 되묻기 글타래와 선택지 설명을 읽기만 한다.
  const body: CardQuestionView = closed ? view : { ...view, options: [] };
  return <View testID={`pas-report-question-${question.id}`} style={styles.bubble}>
    <View style={styles.labelRow}>
      <Text style={styles.label}>{translate(view.kind === 'request' ? 'cards:cardRequest' : 'cards:question')}</Text>
      {question.withdrawnAt ? <Text style={styles.time}>{translate('cards:withdrawn')}</Text> : null}
      <Text style={styles.time}>{formatCardTime(question.askedAt)}</Text>
    </View>
    {view.title ? <Text selectable style={{ ...t.foundation.typography.cardTitle, color: t.colors.textPrimary }}>{view.title}</Text> : null}
    <CardQuestionBody view={body} cardId={detail.card.id} portraitUri={portraitUri} onChoose={() => {}} busy />
    {!closed && view.kind === 'choice' && view.options.length ? <View testID={`pas-report-question-options-${question.id}`} style={styles.optionNotes}>
      {view.options.map(option => <View key={option.label} style={styles.optionNote}>
        <Text selectable style={styles.optionLabel}>{option.label}{option.recommended ? <Text style={styles.recommended}>{`  ${translate('persistent:thread.recommended')}`}</Text> : null}</Text>
        {option.description ? <Text selectable style={styles.optionDescription}>{option.description}</Text> : null}
      </View>)}
    </View> : null}
    {closed && view.answer ? <Text selectable style={styles.answer}><Text style={styles.time}>{`${translate('cards:receivedAnswer')}  `}</Text>{view.answer}</Text> : null}
    {question.withdrawnAt && question.withdrawalReason ? <Text selectable style={styles.time}>{question.withdrawalReason}</Text> : null}
  </View>;
}

function makeStyles(t: DesignTokens) {
  const type = t.foundation.typography;
  return StyleSheet.create({
    state: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: t.uiSpacing.md, padding: t.uiSpacing.xl },
    stateText: { ...type.body, color: t.colors.textSecondary, textAlign: 'center' },
    stateAction: { ...type.body, color: t.colors.textPrimary },
    threadFrame: { flex: 1, minHeight: 0 },
    scroll: { flex: 1, minHeight: 0 },
    content: { paddingHorizontal: t.uiSpacing.lg, paddingTop: t.uiSpacing.lg, paddingBottom: t.uiSpacing.md, gap: t.uiSpacing.lg },
    timeline: { gap: t.uiSpacing.lg },
    items: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.colors.textMuted, paddingTop: t.uiSpacing.md },
    bubble: { gap: t.uiSpacing.sm, borderRadius: t.radius.floor, borderWidth: StyleSheet.hairlineWidth, borderColor: t.persistentSession.line,
      backgroundColor: t.persistentSession.panel, padding: t.uiSpacing.md },
    bubbleUser: { borderColor: t.colors.accent },
    comments: { gap: t.uiSpacing.sm },
    labelRow: { flexDirection: 'row', alignItems: 'center', columnGap: t.uiSpacing.sm },
    label: { ...type.meta, color: t.colors.textPrimary, fontWeight: '700' },
    time: { ...type.meta, color: t.colors.textSecondary, fontVariant: ['tabular-nums'] },
    link: { ...type.meta, color: t.colors.link },
    foldFrame: { alignSelf: 'flex-start', marginVertical: -t.uiSpacing.sm },
    optionNotes: { gap: t.uiSpacing.sm },
    optionNote: { gap: t.uiSpacing.xxs, borderLeftWidth: t.uiSpacing.xs, borderLeftColor: withAlpha(t.colors.textSecondary, 0.55), paddingLeft: t.uiSpacing.md },
    recommended: { ...type.label, color: t.colors.accent },
    optionLabel: { ...type.body, fontWeight: '600', color: t.colors.textPrimary },
    optionDescription: { ...type.body, color: t.colors.textSecondary },
    answer: { ...type.body, color: t.colors.textPrimary },
    pillSeat: { position: 'absolute', right: t.uiSpacing.lg, bottom: t.uiSpacing.md },
    pillText: { ...type.body, color: t.colors.textPrimary },
  });
}
