import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Text, View, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { ApiClient } from '../../api/client';
import type { CardCheckItem } from '../../api/cardTypes';
import type { PersistentReportEntry } from '../../../../packages/wire-schema/src/persistent_report';
import { useCardActions } from '../../hooks/useCardActions';
import { FrameLoading } from '../FrameLoading';
import { useCardComments } from '../../hooks/useCardComments';
import { useCardDetail } from '../../hooks/useCardDetail';
import { useCardItems } from '../../hooks/useCardItems';
import { useOpenContentLink } from '../../hooks/useOpenContentLink';
import { useTokens } from '../../theme';
import { CardCheckItems } from '../planner/CardCheckItems';
import { CardCommentComposer, type CardCommentComposerHandle } from '../planner/CardCommentComposer';
import { CardNowPanel } from '../planner/CardNowPanel';
import { cardDetailStyles } from '../planner/CardDetail.styles';
import { CardTimeline } from '../planner/CardTimeline';
import { cardQuestionPlaceholder, setCardQuestionTarget, useCardQuestionTarget,
  useCardQuestionTargetLifetime } from '../planner/CardQuestionBlock';
import { cardQuestionViewFromDetail, type CardQuestionView } from '../planner/card-question-viewmodel';
import { SheetErrorNotice, sheetErrorDetail } from '../planner/SheetErrorNotice';
import { GlassButton } from '../GlassSurface';
import { ReportComposerFocusContext } from './useReportComposerScroll';

type Lookup = { key: string; number: number; cardId: string | null; loading: boolean; error?: string };

export function PersistentReportCardExpansion({ api, entry, onQuestionView }: {
  api: ApiClient | null;
  entry: PersistentReportEntry;
  /** 카드 상세가 불러와지면 계약 1.4절 「상세에서」 보기를 펼친 장에 알린다. */
  onQuestionView?(view: CardQuestionView | null): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const onInputFocusChange = useContext(ReportComposerFocusContext);
  const styles = useMemo(() => cardDetailStyles(t), [t]);
  const { width } = useWindowDimensions();
  const number = entry.card_numbers.length === 1 ? entry.card_numbers[0] : null;
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [targetItem, setTargetItem] = useState<CardCheckItem | null>(null);
  const [composerBusy, setComposerBusy] = useState(false);
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const [detailRefreshing, setDetailRefreshing] = useState(false);
  const composer = useRef<CardCommentComposerHandle>(null);
  const openLink = useOpenContentLink();
  const questionTargetKey = entry.card_id ?? entry.key;
  const questionTarget = useCardQuestionTarget(questionTargetKey);
  useCardQuestionTargetLifetime(questionTargetKey);

  useEffect(() => {
    if (entry.card_id || number === null || !api) {
      setLookup(null);
      return;
    }
    let cancelled = false;
    setLookup({ key: entry.key, number, cardId: null, loading: true });
    void api.listCards(undefined, { includeCompleted: true }).then(({ cards }) => {
      if (cancelled) return;
      setLookup({ key: entry.key, number, cardId: cards.find(card => card.number === number)?.id ?? null, loading: false });
    }).catch(cause => {
      if (cancelled) return;
      setLookup({ key: entry.key, number, cardId: null, loading: false,
        error: cause instanceof Error ? cause.message : String(cause) });
    });
    return () => { cancelled = true; };
  }, [api, entry.card_id, entry.key, number, lookupAttempt]);

  const currentLookup = lookup?.key === entry.key && lookup.number === number ? lookup : null;
  const cardId = entry.card_id ?? currentLookup?.cardId ?? null;
  const { detail, error, refresh } = useCardDetail(api, cardId);
  const itemActions = useCardItems(api, cardId ?? '');
  const comments = useCardComments(api, cardId ?? '');
  const actions = useCardActions(api);
  const question = [...(detail?.questions ?? [])].reverse().find(item => item.answer === null && !item.withdrawnAt);
  // 펼친 장의 질문 보기는 카드 상세가 있으면 「상세에서」 함수로 만든다(계약 1.4절 마지막 줄).
  const detailQuestionView = useMemo(() => {
    if (!detail || !entry.question_id) return null;
    const item = detail.questions.find(candidate => candidate.id === entry.question_id);
    return item ? cardQuestionViewFromDetail(item, detail.comments ?? [], detail.card.title) : null;
  }, [detail, entry.question_id]);
  const onQuestionViewRef = useRef(onQuestionView);
  onQuestionViewRef.current = onQuestionView;
  useEffect(() => {
    onQuestionViewRef.current?.(detailQuestionView);
    return () => onQuestionViewRef.current?.(null);
  }, [detailQuestionView]);
  const latestComments = useMemo(() => (detail?.comments ?? []).filter(comment => comment.kind !== 'note')
    .slice().sort((left, right) => left.createdAt.localeCompare(right.createdAt)).slice(-2), [detail?.comments]);
  const timelineDetail = useMemo(() => detail ? { ...detail, comments: latestComments } : null, [detail, latestComments]);
  const onBusyChange = useCallback((busy: boolean) => setComposerBusy(busy), []);
  const onChooseAnswer = useCallback((answer: string) => composer.current?.chooseAnswer(answer), []);
  const focusComposer = useCallback(() => composer.current?.focus(), []);
  const handleOpenCard = useCallback(() => {
    if (!cardId) return;
    void openLink(`/?card=${encodeURIComponent(cardId)}`);
  }, [cardId, openLink]);
  const handleRetry = useCallback(async () => {
    if (!api) return;
    if (!entry.card_id && number !== null && currentLookup?.error) {
      setLookupAttempt(attempt => attempt + 1);
      return;
    }
    setDetailRefreshing(true);
    try { await refresh(); } catch { /* The hook retains the latest error for the notice. */ }
    finally { setDetailRefreshing(false); }
  }, [api, currentLookup?.error, entry.card_id, number, refresh]);

  if (!api) return <Text style={styles.error}>{translate('persistent:thread.cardError')}</Text>;
  if (number === null && !entry.card_id) return <Text style={styles.error}>{translate('app-sessions:report.cardLinkMissing')}</Text>;
  if (currentLookup?.loading || (!entry.card_id && !currentLookup)) return <FrameLoading testID="persistent-report-card-loading" inline />;
  if (currentLookup?.error || error) return <View testID={`persistent-report-card-error-${entry.key}`} style={{ gap: t.uiSpacing.sm }}>
    <SheetErrorNotice summary={translate('persistent:thread.cardError')} detail={sheetErrorDetail(currentLookup?.error ?? error)} />
    <GlassButton testID="persistent-report-card-retry" variant="paper" busy={detailRefreshing || currentLookup?.loading}
      accessibilityLabel={translate('app-sessions:report.reloadCard')} onPress={() => void handleRetry()}>
      <Text style={{ ...t.foundation.typography.body, color: t.colors.textPrimary }}>{translate('sessions:refreshFiles')}</Text>
    </GlassButton>
  </View>;
  if (!cardId) return <Text style={styles.error}>{translate('app-sessions:report.cardLinkMissing')}</Text>;
  if (!detail || detail.card.id !== cardId) return <FrameLoading testID="persistent-report-card-detail-loading" inline />;

  return <View testID={`persistent-report-card-expansion-${entry.key}`} style={{ gap: t.uiSpacing.lg }}>
    {detail.card.now ? <CardNowPanel now={detail.card.now} history={detail.nowHistory ?? []} hideTurn={detail.card.status === 'done'} /> : null}
    {itemActions.items.length > 0 ? <CardCheckItems cardId={cardId} items={itemActions.items} pendingConfirmations={itemActions.pendingConfirmations}
      initiallyConfirmedIds={[]} newlyConfirmedIds={[]} onConfirm={itemActions.confirm}
      onSetTarget={item => { setTargetItem(item); requestAnimationFrame(focusComposer); }} onRecentConfirmation={() => {}} paneWidth={width} /> : null}
    {timelineDetail && latestComments.length > 0 ? <CardTimeline detail={timelineDetail} onChooseAnswer={onChooseAnswer} commentsOnly /> : null}
    <GlassButton testID="persistent-report-card-open" variant="plain" size="compact" accessibilityLabel={translate('persistent:expansion.openCard')} onPress={handleOpenCard}>
      <Text style={{ ...t.foundation.typography.body, color: t.colors.link }}>{translate('persistent:expansion.openCard')}</Text>
    </GlassButton>
    <CardCommentComposer ref={composer} api={api} cardId={cardId} sessionId={detail.card.assigneeSessionId} nodeId={detail.card.nodeId}
      question={question} cardLoaded locked={actions.pending || comments.pending || composerBusy} sending={actions.pending || comments.pending}
      onBusyChange={onBusyChange} sendComment={comments.send} runMutation={actions.run} embedded
      onInputFocusChange={onInputFocusChange}
      placeholder={targetItem ? translate('persistent:thread.comment') : cardQuestionPlaceholder(questionTarget.target, Boolean(question))} targetItem={targetItem}
      questionTarget={targetItem ? null : questionTarget.target} onReleaseQuestionTarget={() => setCardQuestionTarget(questionTargetKey, null)}
      focusRequest={questionTarget.focus} questionTargetKey={questionTargetKey}
      onReleaseTarget={() => setTargetItem(null)} onTargetSent={() => setTargetItem(null)} />
  </View>;
}
