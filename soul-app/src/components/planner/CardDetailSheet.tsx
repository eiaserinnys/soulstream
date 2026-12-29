import { useOptionalLayoutContinuity } from '../../navigation/LayoutContinuityContext';
import { useContinuityScroll } from '../../hooks/useContinuityScroll';
import {CardTransitionSettings} from './CardTransitionSettings';
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ApiClient } from '../../api/client';
import type { CardStatus } from '../../../../packages/wire-schema/generated/typescript/index';
import type { CardCheckItem } from '../../api/cardTypes';
import { cardOperationId, useCardActions } from '../../hooks/useCardActions';
import { useCardTransition } from '../../hooks/useCardTransition';
import { useCardComments } from '../../hooks/useCardComments';
import { useCardDetail } from '../../hooks/useCardDetail';
import { refreshCard, useCardStore, watchCard } from '../../store/cardStore';
import { useCardItems } from '../../hooks/useCardItems';
import { useUIStore } from '../../store/uiStore';
import { useSessionStore } from '../../store/sessionStore';
import { useSettingsStore } from '../../store/settingsStore';
import { useAuthStore } from '../../store/authStore';
import { useAgentPortraitResolver } from '../../store/agentPortraitStore';
import { resolveRemoteImageSource } from '../../lib/remote-image';
import { RemoteImage } from '../RemoteImage';
import { resolveSessionCardAvatar, resolveSessionAgentLabel } from '../sessionCardDisplay';
import { useDeviceType, useTokens } from '../../theme';
import { NavigationContext, NavigationRouteContext } from '@react-navigation/native';
import { CardCommentComposer, CardComposerNotice, type CardCommentComposerHandle } from './CardCommentComposer';
import { makeFolderWorkspaceStyles } from './FolderWorkspace.styles';
import { AppKeyboardAvoidingView } from '../AppKeyboardAvoidingView';
import { CompactTouchTarget } from '../CompactTouchTarget';
import { PanelHeaderButton, TabletPaneHeader } from '../split/TabletPaneHeader';
import { FolderSessionHistory } from './FolderSessionHistory';
import { CardAssignmentSheet } from './CardAssignmentSheet';
import { CardStatusChip } from './CardRow';
import { CardStatusMenu } from './CardStatusMenu';
import { CardTimeline, type CardQuestionHandlers } from './CardTimeline';
import { CardProgressError } from './CardProgressError';
import { answerCardQuestionChoice, cardQuestionPlaceholder, setCardQuestionTarget, useCardQuestionTarget,
  useCardQuestionTargetLifetime } from './CardQuestionBlock';
import { cardDetailStyles } from './CardDetail.styles';
import { FrameLoading } from '../FrameLoading';
import { CardCheckItems } from './CardCheckItems';
import { CardDecideBar, type CardDecideBarHandle, type CardDecisionKind } from './CardDecideBar';
import { useDetailDeskAdvance } from '../cardDesk/CardDeskAdvance';
import { CardEvidenceStrip } from './CardEvidenceStrip';
import { cardQuestionViewFromDetail } from './card-question-viewmodel';
import { CardDependencies } from './CardDependencies';
import { CardNotes } from './CardNotes';
import { SettingsSegmentedControl } from '../settings/SettingsSegmentedControl';
import { resolveChatComposerBottomGap, resolveChatPaneMinimumBottomPadding } from '../split/tabletShellInsets';
import { ChatPaneMinimumBottomPaddingContext } from '../split/ChatPane';
import { summarizeCardItems } from '../../lib/card-check-item-summary';
import { CARD_REQUEST_DONE_OPTION } from '../../lib/card-request-done';
import { useDuoSideBand } from '../../navigation/duoSideBand';
import { useOptionalPersistentSessionHost } from '../../navigation/PersistentSessionContext';
import { useRegisterDuoRailOverride, type PhoneRailAction } from '../../navigation/phoneRailActions';
import type { CardDetailTab, CardDetailVisitState } from './CardDetail.types';
type CardDetailContentProps = {
  api: ApiClient | null;
  cardId: string;
  onClose(): void;
  onOpenSession?(id: string): void;
  inline?: boolean;
  visible?: boolean;
  headerLeading?: React.ReactNode;
  timelineSurface?: string;
  onProcessed?(kind: CardDecisionKind): void;
};
export function CardDetailSheet({ api, cardId, onClose, onOpenSession }: {
  api: ApiClient | null; cardId: string | null; onClose(): void; onOpenSession?(id: string): void;
}) {
  const tablet = useDeviceType() !== 'phone';
  const navigation = React.useContext(NavigationContext);
  useEffect(() => {
    if (!cardId) return;
    if (tablet) useUIStore.getState().openCardOverlay(cardId);
    else navigation?.navigate('CardDetail', { cardId });
    onClose();
  }, [tablet, cardId, navigation, onClose]);
  return null;
}
export function CardDetailContent(props: CardDetailContentProps) {
  const { api, cardId, onClose: close, onOpenSession, inline = false, visible = true, onProcessed } = props;
  const duo = useDuoSideBand();
  const t = useTokens();
  const { t: translate } = useTranslation();
  const styles = useMemo(() => cardDetailStyles(t), [t]);
  const folderStyles = useMemo(() => makeFolderWorkspaceStyles(t), [t]);
  const { detail, error, refresh } = useCardDetail(api, cardId);
  const { run, pending } = useCardActions(api);
  const itemActions = useCardItems(api, cardId);
  const statusAction = useCardTransition(api, cardId);
  const comments = useCardComments(api, cardId);
  const insets = useSafeAreaInsets();
  const panelMinimumBottomPadding = useContext(ChatPaneMinimumBottomPaddingContext);
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const deviceType = useDeviceType();
  const phone = deviceType === 'phone';
  const tablet = inline || !phone;
  const [assignmentOpen, setAssignmentOpen] = useState(false);
  const [statusMenuOpen, setStatusMenuOpen] = useState(false);
  const composer = useRef<CardCommentComposerHandle>(null);
  const decideBar = useRef<CardDecideBarHandle>(null);
  const [composerBusy, setComposerBusy] = useState(false);
  const [composing, setComposing] = useState(false);
  const { planAdvance, composingRef, answerAdvance, inCardDesk } = useDetailDeskAdvance(cardId, composing);
  useEffect(() => { setComposing(false); }, [cardId]);
  useEffect(() => visible ? watchCard(cardId) : undefined, [cardId, visible]);
  const unfoldComposer = () => { setComposing(true); requestAnimationFrame(() => composer.current?.focus()); };
  const chooseAnswer = React.useCallback((answer: string) => {
    setComposing(true);
    requestAnimationFrame(() => { composer.current?.chooseAnswer(answer); composer.current?.focus(); });
  }, []);
  const questionTarget = useCardQuestionTarget(cardId);
  useCardQuestionTargetLifetime(cardId);
  const scroll = useRef<ScrollView>(null);
  const scrollOffsetRef = useRef(0);
  const followTimeline = useRef(true);
  const stopFollowing = useCallback(() => { followTimeline.current = false; }, []);
  const scrollGeometry = useRef({ offset: 0, content: 0, viewport: 0 });
  const prevKeyboardOverlapRef = useRef(0);
  const [frameWidth, setFrameWidth] = useState(windowWidth);
  const [dockHeight, setDockHeight] = useState(0);
  const [keyboardOverlap, setKeyboardOverlap] = useState(0);
  const continuity = useOptionalLayoutContinuity();
  const visitKey = continuity?.getCardVisitKey(cardId);
  const viewKey = JSON.stringify(['card-view', cardId, visitKey]);
  const onClose = () => { continuity?.endCardVisit(cardId); close(); };
  const savedView = continuity?.getViewState<{ tab: CardDetailTab; visit: CardDetailVisitState | null; targetItemId?: number }>(viewKey);
  const [tabChoice, setTabChoice] = useState<{ cardId: string; value: CardDetailTab } | null>(() => savedView ? { cardId, value: savedView.tab } : null);
  const [visitState, setVisitState] = useState<CardDetailVisitState | null>(savedView?.visit ?? null);
  const [targetChoice, setTargetChoice] = useState<{ cardId: string; itemId: number } | null>(() => savedView?.targetItemId !== undefined ? { cardId, itemId: savedView.targetItemId } : null);
  const [unreadChoice, setUnreadChoice] = useState<{ cardId: string; value: boolean } | null>(null);
  const [noticeChoice, setNoticeChoice] = useState<{ cardId: string; value: boolean } | null>(null);
  const assignmentAttempt=useRef<{key:string;value:string}|null>(null);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const card = detail?.card;
  const cardItems = itemActions.items;
  const firstVisit = detail?.card.id === cardId ? {
    cardId,
    initialTab: 'comments' as const,
    initiallyConfirmedIds: (detail.card.items ?? []).filter((item) => item.display === 'confirmed').map((item) => item.id),
    newlyConfirmedIds: [],
  } : null;
  if (firstVisit && visitState?.cardId !== cardId) setVisitState(savedView?.visit ?? firstVisit);
  const currentVisit = visitState?.cardId === cardId ? visitState : firstVisit;
  const initialTab = currentVisit?.initialTab ?? 'comments';
  const tab = tabChoice?.cardId === cardId ? tabChoice.value : savedView?.tab ?? initialTab;
  useEffect(() => {
    const delta = keyboardOverlap - prevKeyboardOverlapRef.current;
    prevKeyboardOverlapRef.current = keyboardOverlap;
    if (delta <= 0) return;
    const frame = requestAnimationFrame(() => {
      if (tab === 'comments') {
        if (followTimeline.current) scroll.current?.scrollToEnd({ animated: false });
      } else scroll.current?.scrollTo({ y: Math.max(0, scrollOffsetRef.current + delta), animated: false });
    });
    return () => cancelAnimationFrame(frame);
  }, [keyboardOverlap, tab]);
  const itemSummary = useMemo(() => summarizeCardItems(cardItems, itemActions.pendingConfirmations),
    [cardItems, itemActions.pendingConfirmations]);
  const targetItemId = targetChoice?.cardId === cardId ? targetChoice.itemId : targetChoice ? savedView?.targetItemId : undefined;
  const targetItem = cardItems.find(item => item.id === targetItemId) ?? null;
  const commentUnread = unreadChoice?.cardId === cardId && unreadChoice.value;
  const sendNotice = noticeChoice?.cardId === cardId && noticeChoice.value;
  const allConfirmed = itemSummary.total > 0 && itemSummary.unconfirmed.length === 0 && detail?.card.status !== 'done';
  const needsReview = itemSummary.needsReview;
  const tabletLandscape = tablet && windowWidth > windowHeight;
  const startable = card?.status === 'todo' || card?.status === 'queued' || card?.status === 'on_hold';
  const startPhase = statusAction.execution?.phase;
  const actionLabel = translate(startPhase === 'pending' ? 'cards:starting' : startPhase ? (startPhase === 'delayed' ? 'cards:checkAgain' : 'cards:retry') : startable ? 'cards:start' : 'cards:complete');
  const timelineStamp = detail ? `${detail.questions.length}:${detail.reports.length}:${detail.comments?.filter((comment) => comment.kind !== 'note').length ?? 0}` : '';
  const scrollMemory = useContinuityScroll(JSON.stringify(['card', cardId]), y => scroll.current?.scrollTo({ y, animated: false }), !!detail);
  const scrollStamp = useRef(scrollMemory.hasPosition ? timelineStamp : '');
  const initialScroll = useRef(true);
  const questionPosition = useRef<{ cardId: string; timeline: number | null; question: number | null; pending: boolean }>({ cardId, timeline: null, question: null, pending: false });
  if (questionPosition.current.cardId !== cardId) { questionPosition.current = { cardId, timeline: null, question: null, pending: false }; initialScroll.current = true; }
  const positionQuestion = () => {
    const position = questionPosition.current;
    if (!position.pending || position.timeline === null || position.question === null) return;
    scrollMemory.onScrollBeginDrag();
    followTimeline.current = false;
    requestAnimationFrame(() => scroll.current?.scrollTo({ y: position.timeline! + position.question!, animated: false }));
    position.pending = false;
  };
  useEffect(() => {
    if (detail) continuity?.setViewState(viewKey, { tab, visit: currentVisit, targetItemId: targetItem?.id });
  }, [continuity, viewKey, detail, tab, currentVisit, targetItem]);
  const assigned = useSessionStore((state) => card?.assigneeSessionId ? state.sessions[card.assigneeSessionId] : undefined)
    ?? detail?.sessions.find((session) => session.agentSessionId === card?.assigneeSessionId);
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const jwt = useAuthStore((state) => state.jwt);
  const portraits = useAgentPortraitResolver();
  const agent = assigned ?? { agentSessionId: card?.assigneeKind === 'session' && card.assigneeSessionId ? card.assigneeSessionId : card?.id ?? '',
    agentId: card?.assigneeAgentId, agentPortraitUrl: null };
  const nodeId = assigned?.nodeId ?? card?.nodeId;
  const identity = { ...agent, agentPortraitUrl: portraits.forSession(agent.agentPortraitUrl, agent.agentId) || null };
  const avatar = resolveSessionCardAvatar(identity, serverUrl);
  const confirmAnswerAdvance = useCallback(async (advance: (() => void) | null) => {
    if (!advance || !api) return null;
    const refreshed = await refreshCard(api, cardId).catch(() => null);
    return refreshed && !refreshed.questions.some(question => question.answer === null && !question.withdrawnAt)
      ? advance : null;
  }, [api, cardId]);
  const planAnswerAdvance = useCallback((questionId: string) => {
    const questions = useCardStore.getState().details[cardId]?.questions;
    return questions?.some(question => question.id !== questionId && question.answer === null && !question.withdrawnAt)
      ? null : planAdvance();
  }, [cardId, planAdvance]);
  const questionHandlers = React.useMemo<CardQuestionHandlers>(() => ({ portraitUri: avatar.uri ?? null,
    onChoose: (questionId, label) => {
      if (!api) return; const advance = planAnswerAdvance(questionId);
      void answerCardQuestionChoice(cardId, questionId, label,
        () => run(() => api.answerCardQuestion(cardId, questionId, { mode: 'choice', option: label, idempotencyKey: cardOperationId() }))).then(async ok => { if (ok) { const next = await confirmAnswerAdvance(advance); onProcessed?.('answer'); next?.(); } });
    },
    onAskBack: questionId => setCardQuestionTarget(cardId, { kind: 'ask', questionId }, true),
    onDone: questionId => {
      if (!api) return; const advance = planAnswerAdvance(questionId);
      void run(() => api.answerCardQuestion(cardId, questionId, { mode: 'choice', option: CARD_REQUEST_DONE_OPTION, idempotencyKey: cardOperationId() })).then(async ok => { if (ok) { const next = await confirmAnswerAdvance(advance); onProcessed?.('answer'); next?.(); } });
    } }), [api, avatar.uri, cardId, run, onProcessed, planAnswerAdvance, confirmAnswerAdvance]);
  const locked = pending || statusAction.pending || comments.pending || composerBusy;
  const openQuestions = (detail?.questions ?? []).filter(item => item.answer === null && !item.withdrawnAt);
  const question = openQuestions[0];
  const dockBottom = keyboardOverlap > 0
    ? t.uiSpacing.sm
    : tablet
      ? resolveChatComposerBottomGap(
        resolveChatPaneMinimumBottomPadding(panelMinimumBottomPadding, insets.bottom, t.tabletShell.outerInset),
        t.spacing.sm,
      )
      : insets.bottom + t.uiSpacing.sm;
  const setTab = (next: CardDetailTab) => {
    setTabChoice({ cardId, value: next });
    if (next === 'comments') {
      followTimeline.current = true;
      setUnreadChoice({ cardId, value: false });
      setNoticeChoice({ cardId, value: false });
    }
  };
  const questionFocus = useUIStore(state => state.pendingCardQuestionFocus);
  useEffect(() => {
    if (!visible || dockHeight === 0 || questionFocus !== cardId || detail?.card.id !== cardId) return;
    useUIStore.getState().clearCardQuestionFocus();
    initialScroll.current = false;
    scrollStamp.current = '';
    scrollMemory.onScrollBeginDrag();
    setTab('comments');
    if (question) { questionPosition.current.pending = true; followTimeline.current = false; requestAnimationFrame(positionQuestion); }
    else requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: false }));
  }, [visible, dockHeight, questionFocus, cardId, detail?.card.id]);
  const setItemTarget = (item: CardCheckItem) => {
    setTargetChoice({ cardId, itemId: item.id });
    unfoldComposer();
  };
  const setRecentConfirmation = (itemId: number, confirmed: boolean) => {
    setVisitState((current) => {
      if (current?.cardId !== cardId) return current;
      const exists = current.newlyConfirmedIds.includes(itemId);
      if (exists === confirmed) return current;
      return {
        ...current,
        newlyConfirmedIds: confirmed
          ? [...current.newlyConfirmedIds, itemId]
          : current.newlyConfirmedIds.filter((id) => id !== itemId),
      };
    });
  };
  const onOverlapChange = useCallback((overlap: number) => setKeyboardOverlap(overlap), []);
  useEffect(() => {
    if (!sendNotice) return;
    const timeout = setTimeout(() => setNoticeChoice((current) => current?.cardId === cardId ? { cardId, value: false } : current), 6000);
    return () => clearTimeout(timeout);
  }, [cardId, sendNotice]);
  useEffect(() => {
    if (!detail || detail.card.id !== cardId) return;
    if (tab === 'comments' && questionPosition.current.pending) { followTimeline.current = false; requestAnimationFrame(positionQuestion); return; }
    if (initialScroll.current && tab === 'comments' && question) {
      initialScroll.current = false;
      questionPosition.current.pending = true;
      followTimeline.current = false;
      requestAnimationFrame(positionQuestion);
      return;
    }
    if (initialScroll.current && scrollMemory.hasPosition) {
      initialScroll.current = false;
      followTimeline.current = false;
      scrollStamp.current = timelineStamp;
      return;
    }
    initialScroll.current = false;
    if (tab !== 'comments') {
      requestAnimationFrame(() => scroll.current?.scrollTo({ y: 0, animated: false }));
      return;
    }
    followTimeline.current = true;
    requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: false }));
  }, [cardId, tab, detail?.card.id]);
  const status = async (next: CardStatus, reason?: string) => {
    if (!api || !card) return Promise.resolve(false);
    const ok = await statusAction.transition(card, next, reason);
    if (ok && next === 'done' && active.current) onClose();
    return ok;
  };
  const navigation = useContext(NavigationContext) as { push?(name: string, params: object): void; navigate?(name: string, params: object): void } | null;
  const persistentHost = useOptionalPersistentSessionHost();
  const route = useContext(NavigationRouteContext);
  // 기존 카드 열기 경로: CardDetail 화면 안(폰 화면, 태블릿 알림·링크 모달)에서는 그 위에 CardDetail을 쌓고,
  // 그 밖의 태블릿은 영구 세션 덮개나 일반 덮개를 연다. 모달 뒤에 가려진 덮개만 바꾸지 않는다.
  const openDependencyCard = (id: string) => {
    if (route?.name === 'CardDetail') (navigation?.push ?? navigation?.navigate)?.call(navigation, 'CardDetail', { cardId: id });
    else if (tablet && persistentHost?.store.getState().selectedCardId === cardId) persistentHost.store.getState().openCardOverlay(id);
    else if (tablet) useUIStore.getState().openCardOverlay(id);
    else (navigation?.push ?? navigation?.navigate)?.call(navigation, 'CardDetail', { cardId: id });
  };
  const openSession = (id: string) => {
    if (onOpenSession) onOpenSession(id);
    else useUIStore.getState().openSessionAtEvent(id);
  };
  const sessionSummaries = useMemo(() => [...(detail?.sessions ?? []), ...(detail?.detachedSessions ?? [])].map((session) => ({
    ...session,
    folderId: session.folderId ?? null, displayName: session.displayName ?? null,
    nodeId: session.nodeId ?? null, sessionType: session.sessionType ?? null,
    agentId: session.agentId ?? null, predecessorSessionId: null,
    reviewState: session.reviewState ?? 'not_required',
  })), [detail?.sessions, detail?.detachedSessions]);
  const sessionIds = [...new Set([...(card?.assigneeSessionId ? [card.assigneeSessionId] : []), ...sessionSummaries.map((session) => session.agentSessionId)])];
  const tabOptions = [
    { value: 'comments' as const, label: translate('cards:commentTab'), dot: commentUnread },
    { value: 'items' as const, label: translate('cards:checkItemsTab'), count: needsReview || undefined, countBadge: true },
    { value: 'sessions' as const, label: translate('cards:sessionTab'), count: tabletLandscape && detail ? sessionIds.length : undefined },
    { value: 'notes' as const, label: translate('cards:notes'), count: tabletLandscape && detail ? (detail.notes?.length ?? 0) : undefined },
  ];
  const sectionActions: PhoneRailAction[] = [
    ...(tab !== 'comments' ? [{ id: 'tab-comments', kind: 'view' as const, label: translate('cards:commentTab'), icon: 'chatbubble-outline' as const,
      dot: commentUnread, onPress: () => setTab('comments') }] : []),
    ...(tab !== 'items' ? [{ id: 'tab-items', kind: 'view' as const, label: translate('cards:checkItemsTab'), icon: 'checkbox-outline' as const,
      badgeCount: needsReview, onPress: () => setTab('items') }] : []),
    ...(tab !== 'sessions' ? [{ id: 'tab-sessions', kind: 'view' as const, label: translate('cards:sessionTab'), icon: 'terminal-outline' as const,
      onPress: () => setTab('sessions') }] : []),
    ...(tab !== 'notes' ? [{ id: 'tab-notes', kind: 'view' as const, label: translate('cards:notes'), icon: 'document-text-outline' as const,
      onPress: () => setTab('notes') }] : []),
  ];
  const railActions: PhoneRailAction[] = [
    { id: 'close', label: translate(inline ? 'persistent:close' : 'app-shell:tabNavigation.back'), icon: inline ? 'close' : 'chevron-back', onPress: onClose },
    ...sectionActions,
  ];
  useRegisterDuoRailOverride(`card-${cardId}`, duo && visible, railActions);
  const selectedItem = targetItem;
  return <><AppKeyboardAvoidingView testID="card-detail-container" behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    onOverlapChange={onOverlapChange} style={folderStyles.container}>
    <CardTransitionSettings api={api} action={statusAction}/>
    <View testID="card-detail-frame" style={styles.frame} onLayout={(event) => {
      const next = event.nativeEvent.layout.width;
      setFrameWidth((current) => current === next ? current : next);
    }}>
      <View testID="card-detail-header" style={styles.header}>
        <TabletPaneHeader style={styles.panelHeader} twoLine={{
          leading: !duo || props.headerLeading ? <>
          {!duo ? <PanelHeaderButton icon="chevron-back" iconTestID="card-detail-back-icon" accessibilityLabel={translate('app-shell:tabNavigation.back')} onPress={onClose} /> : null}
          {props.headerLeading}
          </> : null,
          chips: card ? <CompactTouchTarget accessibilityRole="button" accessibilityLabel={translate('app-cards:detail.changeStatus')} disabled={locked || !api} frameStyle={duo && !props.headerLeading ? { alignItems: 'flex-start' } : undefined} onPress={() => setStatusMenuOpen(true)}><CardStatusChip card={card} detail surface={inCardDesk ? t.persistentSession.paper : undefined} testID="card-detail-status" /></CompactTouchTarget> : null,
          title:
          <View testID="card-detail-title-surface" style={styles.titleHitSurface}>
            <Text testID="card-detail-title" lineBreakStrategyIOS="hangul-word" numberOfLines={3}
              style={styles.title}>
              {card ? card.title : translate('app-cards:detail.card')}
            </Text>
          </View>,
          actions: card ? <>
            <PanelHeaderButton icon="ellipsis-horizontal" color={t.colors.textSecondary} variant="secondary"
              accessibilityLabel={translate('cards:statusMenu')} disabled={!api} busy={locked} surfaceTestID="card-detail-status-menu-visual"
              onPress={() => setStatusMenuOpen(true)} />
            <PanelHeaderButton icon={startPhase || startable ? 'play' : 'checkmark'} color={allConfirmed ? t.colors.accentText : t.colors.textSecondary}
              variant={allConfirmed ? 'primary' : 'secondary'} accessibilityLabel={actionLabel}
              disabled={!api} busy={locked || startPhase === 'pending'} surfaceTestID="card-detail-complete-visual"
              onPress={() => { if (startPhase || startable) void status('running'); else decideBar.current?.complete(); }} />
          </> : null,
        }} />
        {card ? <View style={styles.headerRow}>
          <View testID="card-detail-chips" style={styles.chips}>
          {!card.assigneeSessionId?<>
          <CompactTouchTarget accessibilityRole="button" accessibilityLabel={translate('app-cards:detail.changeFolder')} disabled={locked || !api} onPress={()=>setAssignmentOpen(true)} surfaceStyle={styles.chip}><Text style={styles.chipText} numberOfLines={1}>{useSessionStore.getState().catalog.folders.find(f=>f.id===card.folderId)?.name??card.folderId}</Text></CompactTouchTarget>
          <CompactTouchTarget accessibilityRole="button" accessibilityLabel={translate('app-cards:detail.changeAssignee')} disabled={locked || !api} onPress={() => setAssignmentOpen(true)} surfaceStyle={styles.chip}>{avatar.uri ? <RemoteImage source={resolveRemoteImageSource(avatar.uri, serverUrl, jwt)} style={styles.chipAvatar} /> : <Text style={styles.chipText}>{avatar.fallbackChar}</Text>}
            <Text style={styles.chipText} numberOfLines={1}>{card.assigneeKind === 'human' ? card.assigneeUserId : resolveSessionAgentLabel(identity)}</Text></CompactTouchTarget>
          <CompactTouchTarget accessibilityRole="button" accessibilityLabel={translate('app-cards:detail.changeNode')} disabled={locked || !api} onPress={() => setAssignmentOpen(true)} surfaceStyle={styles.chip}><Text style={styles.chipText} numberOfLines={1}>{nodeId ?? translate('cards:noNode')}</Text></CompactTouchTarget>
          <CompactTouchTarget accessibilityRole="button" accessibilityLabel={translate('app-cards:detail.changeModel')} disabled={locked || !api} onPress={() => setAssignmentOpen(true)} surfaceStyle={styles.chip}><Text style={styles.chipText} numberOfLines={1}>{assigned?.modelPreset ?? card.modelPreset ?? translate('cards:defaultModel')}</Text></CompactTouchTarget>
          </>:null}
          </View>
        </View> : null}
        {statusAction.execution && statusAction.execution.phase !== 'pending' ? <Text style={styles.error}>{statusAction.execution.phase === 'delayed' ? translate('cards:executionDelayed') : statusAction.execution.message}</Text> : null}
      </View>
      {card?.dependsOn?.length && keyboardOverlap === 0 ? <CardDependencies dependencies={card.dependsOn} onOpenCard={openDependencyCard} /> : null}
      {!duo ? <View style={styles.tabsWrap}>
        <SettingsSegmentedControl<CardDetailTab> id="card-detail" variant="detail" value={tab} options={tabOptions} onChange={setTab} />
      </View> : null}
      <View style={styles.bodyFrame}>
        {detail && tab === 'sessions' ? <View testID="card-sessions" style={{ flex: 1, marginBottom: dockBottom + dockHeight + t.uiSpacing.sm }}>
          <FolderSessionHistory scrollMemoryKey={JSON.stringify(['card', cardId])} api={api} small virtualized sessionIds={sessionIds} sessionSummaries={sessionSummaries} detachedSessions={detail.detachedSessions} onOpenSession={openSession}
            contentContainerStyle={[styles.content, { paddingBottom: t.uiSpacing.xxl }]} />
        </View> : <ScrollView testID="card-detail-scroll" ref={scroll} style={{ marginBottom: dockBottom + dockHeight + t.uiSpacing.sm }}
          contentContainerStyle={[styles.content, { paddingBottom: t.uiSpacing.xxl }]}
          keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
          onScroll={event => {
            const {contentOffset, contentSize, layoutMeasurement} = event.nativeEvent;
            scrollOffsetRef.current = contentOffset.y;
            if (tab === 'comments') {
              const previous = scrollGeometry.current;
              if (!questionPosition.current.pending && contentSize.height - layoutMeasurement.height - contentOffset.y <= 1) {
                if (contentSize.height >= previous.content) followTimeline.current = true;
              } else if (contentSize.height === previous.content && layoutMeasurement.height === previous.viewport && contentOffset.y < previous.offset - 1) followTimeline.current = false;
              scrollGeometry.current = {offset: contentOffset.y, content: contentSize.height, viewport: layoutMeasurement.height};
            }
            scrollMemory.onScroll(event);
          }} onScrollBeginDrag={() => { questionPosition.current.pending = false; scrollMemory.onScrollBeginDrag(); }}
          onLayout={event => {
            scrollMemory.onLayout(event);
            if (tab === 'comments' && followTimeline.current && !questionPosition.current.pending) {
              scrollMemory.onScrollBeginDrag();
              requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: false }));
            }
          }} scrollEventThrottle={16}
          onContentSizeChange={(width, height) => {
            const restored = scrollMemory.onContentSizeChange(width, height);
            if (restored) scrollStamp.current = timelineStamp;
            if (questionPosition.current.pending) positionQuestion();
            if (tab === 'comments' && followTimeline.current && !questionPosition.current.pending) {
              scrollStamp.current = timelineStamp;
              requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: false }));
            }
          }}>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          {detail && tab === 'items' ? <CardCheckItems key={cardId} cardId={detail.card.id} items={cardItems}
            pendingConfirmations={itemActions.pendingConfirmations} onConfirm={itemActions.confirm}
            initiallyConfirmedIds={currentVisit?.initiallyConfirmedIds ?? []}
            newlyConfirmedIds={currentVisit?.newlyConfirmedIds ?? []}
            onRecentConfirmation={setRecentConfirmation}
            onSetTarget={setItemTarget} paneWidth={frameWidth} /> : null}
          {detail && tab === 'comments' ? <>
            <CardTimeline detail={detail} surfaceColor={props.timelineSurface} onOpenSession={openSession} onChooseAnswer={chooseAnswer} questionHandlers={questionHandlers} onToggleExpanded={stopFollowing} focusQuestionId={question?.id}
              onTimelineLayout={y => { questionPosition.current.timeline = y; positionQuestion(); }} onQuestionLayout={y => { questionPosition.current.question = y; positionQuestion(); }} />
          </> : null}
          {detail && tab === 'notes' ? <CardNotes brief={detail.card.brief} notes={detail.notes ?? []} sessions={detail.sessions} assigneeSessionId={detail.card.assigneeSessionId} /> : null}
          {detail && tab === 'items' && cardItems.length === 0 ? <Text style={styles.empty}>{translate('app-cards:detail.noItems')}</Text> : null}
        </ScrollView>}
        {!detail ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { bottom: dockBottom + dockHeight + t.uiSpacing.sm }]}><FrameLoading testID="card-detail-loading" accessibilityLabel={translate('ui:common.loading')} /></View> : null}
        <View testID="card-detail-dock" style={[styles.dock, { bottom: dockBottom }]} onLayout={(event) => {
          const next = event.nativeEvent.layout.height;
          setDockHeight((current) => current === next ? current : next);
        }}>
          {tab === 'comments' && detail?.progressError ? <CardProgressError onRetry={() => void refresh().catch(() => undefined)} /> : null}
          {sendNotice ? <CompactTouchTarget testID="card-comment-send-notice" surfaceTestID="card-comment-send-notice-surface"
            accessibilityRole="button" accessibilityLabel={translate('cards:viewInComments')} frameStyle={styles.sendNotice}
            surfaceStyle={[styles.sendNoticeSurface, { backgroundColor: t.colors.warningBg, borderColor: t.colors.warning }]}
            onPress={() => setTab('comments')}>
            <Text style={styles.sendNoticeText}>{translate('cards:sent')}</Text>
            <Text style={styles.link}>{translate('cards:viewInComments')}</Text>
          </CompactTouchTarget> : null}
          {detail && tab === 'comments' && keyboardOverlap === 0 ? <CardEvidenceStrip cardId={cardId} items={cardItems} pendingConfirmations={itemActions.pendingConfirmations} tablet={tablet} /> : null}
          {card ? <CardDecideBar key={cardId} ref={decideBar} api={api} card={card} sessions={detail?.sessions} composing={composing} onProcessed={onProcessed} planAdvance={planAdvance}
            question={question && detail ? cardQuestionViewFromDetail(question, detail.comments ?? [], card.title, Boolean(card.assigneeSessionId ?? question.sessionId)) : null}
            onInstruct={unfoldComposer} onAnswerFreely={() => { setCardQuestionTarget(cardId, null, true); unfoldComposer(); }}
            onAskBack={() => { if (question) setCardQuestionTarget(cardId, { kind: 'ask', questionId: question.id }); unfoldComposer(); }}
            onChoose={answer => { if (question) questionHandlers.onChoose(question.id, answer); }} /> : null}
          {composing && !selectedItem && !questionTarget.target ? <CardComposerNotice testID="card-composer-fold" text={translate('persistent:thread.instruct')} onRelease={() => setComposing(false)} /> : null}
          {composing ? <CardCommentComposer key={`composer:${cardId}`} ref={composer} api={api} cardId={cardId} sessionId={card?.assigneeSessionId} nodeId={nodeId}
            question={question} showAnswerTarget={openQuestions.length > 1} cardLoaded={!!card} locked={locked} sending={comments.pending || pending} onBusyChange={setComposerBusy}
            sendComment={comments.send} runMutation={(mutation, onAccepted) => {
              const advance = !questionTarget.target && !selectedItem && question ? planAnswerAdvance(question.id) : null;
              return run(mutation, onAccepted).then(async ok => { answerAdvance.current = ok ? await confirmAnswerAdvance(advance) : null; return ok; });
            }} embedded targetItem={selectedItem}
            questionTarget={selectedItem ? null : questionTarget.target} onReleaseQuestionTarget={() => setCardQuestionTarget(cardId, null)}
            focusRequest={questionTarget.focus} questionTargetKey={cardId}
            placeholder={selectedItem ? translate('cards:comment') : cardQuestionPlaceholder(questionTarget.target, Boolean(question))}
            onInputFocusChange={focused => { if (focused && tab === 'comments' && followTimeline.current) requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: true })); }}
            onReleaseTarget={() => setTargetChoice(null)} onTargetSent={() => setTargetChoice(null)}
            onSent={() => {
              setComposing(false); composingRef.current = false;
              onProcessed?.(question && !questionTarget.target && !selectedItem ? 'answer' : 'instruction');
              answerAdvance.current?.(); answerAdvance.current = null;
              if (tab === 'comments') {
                followTimeline.current = true;
                requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: true }));
              } else {
                setUnreadChoice({ cardId, value: true });
                setNoticeChoice({ cardId, value: true });
              }
            }} /> : null}
        </View>
      </View>
    </View>
    {assignmentOpen && card && !card.assigneeSessionId ? <CardAssignmentSheet api={api} mode="edit" value={{ folderId: card.folderId, nodeId: card.nodeId,
      agentId: card.assigneeAgentId, modelPreset: card.modelPreset }} onClose={() => setAssignmentOpen(false)} onSave={async (next) => {
        if (!api) return;
        const serialized=JSON.stringify(next);
        if(!assignmentAttempt.current||assignmentAttempt.current.value!==serialized)assignmentAttempt.current={key:cardOperationId(),value:serialized};
        const ok=await run(()=>api.saveCardExecutionSettings(card.id,next,card.version,assignmentAttempt.current!.key));
        if(!ok)throw new Error(translate('app-cards:detail.settingsSaveFailed'));
      }} /> : null}
  </AppKeyboardAvoidingView>
    {statusMenuOpen && card ? <CardStatusMenu api={api} card={card} showDetach onClose={() => setStatusMenuOpen(false)} /> : null}
  </>;
}
