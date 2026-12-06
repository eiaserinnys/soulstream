import { useOptionalLayoutContinuity } from '../../navigation/LayoutContinuityContext';
import { FrameLoading } from '../FrameLoading';
import { useTranslation } from 'react-i18next';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  TouchableWithoutFeedback,
  View,
  useWindowDimensions,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { createApiClient } from '../../api/client';
import { useSettingsStore } from '../../store/settingsStore';
import { getSessionDisplayName } from '../../lib/session-display-name';
import { useUIStore } from '../../store/uiStore';
import { useSessionStore } from '../../store/sessionStore';
import { useCardStore } from '../../store/cardStore';
import { createPlannerVisualRoles, useDeviceType, useTokens, type DesignTokens } from '../../theme';
import { ChatPane, ChatPaneMinimumBottomPaddingContext } from '../split/ChatPane';
import { TabletPaneHeader } from '../split/TabletPaneHeader';
import { AppGlassCard } from '../AppGlassCard';
import { CardDetailContent } from './CardDetailSheet';
import { GlassButton } from '../GlassSurface';
import { FolderWorkspace } from './FolderWorkspace';
import { retryPlannerSessionWorkspace } from '../../lib/planner-folder-workspace';
import { coordinateFolderWorkspaceClose } from '../../lib/planner-folder-title-save';
import { createSurfaceRoles } from '../../theme/surfaceRoles';
import { DUO_SIDE_BAND_WIDTH, useDuoSideBand, useDuoTopBand } from '../../navigation/duoSideBand';
import { useRegisterDuoRailOverride, type PhoneRailAction } from '../../navigation/phoneRailActions';
import { DuoSideBandContext } from '../../navigation/tabContract';
import {
  FOLDER_WORKSPACE_BACKDROP_COLOR,
  getCardDetailPaneWidth,
  getFolderWorkspaceOverlayWidth,
  shouldUseSinglePanel,
} from '../../lib/folder-workspace-layout';

const ANIMATION_MS = 240;

export function FolderWorkspaceReadOverlay({ host = 'root', parentWidth }: {
  host?: 'root' | 'board';
  /** 오버레이가 놓이는 컨테이너의 폭. 생략하면 화면 폭을 쓴다. */
  parentWidth?: number;
}) {
  const expanded = useUIStore((state) => state.cardBoardExpanded);
  return expanded === (host === 'board')
    ? <FolderWorkspaceOverlayContent host={host} parentWidth={parentWidth} />
    : null;
}

export function DuoTopBandRailScope({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  return enabled
    ? <DuoSideBandContext.Provider value={true}>{children}</DuoSideBandContext.Provider>
    : <>{children}</>;
}

export function CardDetailPane({ api, cardId, detailWidth, hideRightBorder = false, active = true, onClose, onOpenSession, headerLeading }: {
  api: ReturnType<typeof createApiClient> | null;
  cardId: string;
  detailWidth?: number;
  hideRightBorder?: boolean;
  active?: boolean;
  onClose(): void;
  onOpenSession?(id: string): void; headerLeading?: React.ReactNode;
}) {
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  return <View testID="task-workspace-task-pane" style={[styles.folderPane, detailWidth === undefined ? { flex: 1, borderRightWidth: 0 } : { width: detailWidth }, hideRightBorder ? { borderRightWidth: 0 } : null]}>
    <CardDetailContent key={cardId} api={api} cardId={cardId} inline visible={active} onClose={onClose} onOpenSession={onOpenSession} headerLeading={headerLeading} timelineSurface={createSurfaceRoles(t).glassCard.fallbackColor} />
  </View>;
}

export function CardConversationPane({ active, sessionId, onClose, hideChat = false, ownsSessionConnection = true, chatHeaderLeading, back, cardChat = false, cardId }: {
  active: boolean;
  sessionId?: string | null;
  onClose?: () => void;
  hideChat?: boolean;
  ownsSessionConnection?: boolean;
  chatHeaderLeading?: React.ReactNode;
  back?: React.ReactNode;
  cardChat?: boolean;
  cardId?: string | null;
}) {
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const detail = useCardStore(state => cardId ? state.details[cardId] : undefined);
  const cardSessionCount = detail ? new Set([detail.card.assigneeSessionId, ...detail.sessions.map(session => session.agentSessionId)].filter(Boolean)).size : undefined;
  return <View testID="task-workspace-chat-pane" style={styles.chatPane}>
    {hideChat ? null : <ChatPane active={active} sessionId={sessionId} onClose={onClose}
      ownsSessionConnection={ownsSessionConnection} headerLeading={back ?? chatHeaderLeading} presentation={cardChat ? 'manuscript' : 'default'} cardSessionCount={cardSessionCount} />}
  </View>;
}

/** 카드/폴더 상세 열. 2열에서는 폭을 받고, 단일 열에서는 남는 폭을 다 쓴다. */
export function FolderWorkspaceDetailPane({ api, cardId, pageId, sessionId, active, width, hideRightBorder = false, onClose, onOpenSession, onOpenFolder, headerLeading }: {
  api: ReturnType<typeof createApiClient> | null;
  cardId: string | null;
  pageId: string | null;
  sessionId: string | null;
  active: boolean;
  width?: number;
  hideRightBorder?: boolean;
  onClose(): void;
  onOpenSession?(id: string): void;
  onOpenFolder?(folderId: string, projectPageId: string): void; headerLeading?: React.ReactNode;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const duo = useDuoSideBand();
  const styles = useMemo(() => makeStyles(t), [t]);
  const resolution = useUIStore((state) => state.sessionFolderResolution);
  const focusEventId = useUIStore((state) => state.focusEventId);
  const storyOpenRequestId = useUIStore((state) => state.storyOpenRequestId);
  const session = useSessionStore((state) => (
    sessionId ? state.sessions[sessionId] : undefined
  ));

  if (cardId) {
    return <CardDetailPane api={api} cardId={cardId} detailWidth={width} hideRightBorder={hideRightBorder} active={active}
      onClose={onClose} onOpenSession={onOpenSession} headerLeading={headerLeading} />;
  }

  return (
    <View testID="task-workspace-task-pane" style={[styles.folderPane, width === undefined ? { flex: 1, borderRightWidth: 0 } : { width }, hideRightBorder ? { borderRightWidth: 0 } : null]}>
      {pageId ? (
        <FolderWorkspace
          api={api}
          folderPageId={pageId}
          active={active}
          onOpenSession={onOpenSession}
          onClose={onClose}
          onOpenFolder={onOpenFolder}
        />
      ) : (
        <>
          <TabletPaneHeader testID="workspace-read-header" style={styles.headerRow} twoLine={{
            title: <Text testID="workspace-read-title" style={styles.title} numberOfLines={3} lineBreakStrategyIOS="hangul-word">
              {sessionId
                ? getSessionDisplayName(session, sessionId)
                : translate('ui:chat.selectSession')}
            </Text>,
            actions: !duo ? <TouchableOpacity
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={translate('app-cards:folder.closeSessionPanel')}
              style={styles.closeButton}
            >
              <Ionicons name="close" size={t.iconSize.navigation} color={t.colors.textMuted} />
            </TouchableOpacity> : null,
          }} />
          <ScrollView contentContainerStyle={styles.folderContent}>
            {resolution?.status === 'loading' ? (
              <FrameLoading testID="session-task-loading" text={translate('app-cards:folder.linkChecking')} inline />
            ) : resolution?.status === 'error' ? (
              <View testID="session-task-error" style={styles.errorState}>
                <Text style={styles.sessionOnlyHint}>
                  {resolution.message ?? translate('app-cards:folder.linkError')}
                </Text>
                {sessionId && resolution.retryable ? (
                  <TouchableOpacity
                    testID="session-task-retry"
                    accessibilityRole="button"
                    accessibilityLabel={translate('app-cards:folder.retryLink')}
                    style={styles.retryButton}
                    onPress={() => retryPlannerSessionWorkspace(
                      sessionId,
                      focusEventId,
                      storyOpenRequestId,
                    )}
                  >
                    <Text style={styles.retryText}>{translate('cards:retry')}</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            ) : (
              <Text testID="session-task-unlinked" style={styles.sessionOnlyHint}>
                {translate('app-cards:folder.unlinked')}
              </Text>
            )}
          </ScrollView>
        </>
      )}
    </View>
  );
}

/**
 * 좁은 오버레이용 단일 열. 상세를 먼저 보여 주고 세션을 열면 대화로 넘어간다.
 * 헤더의 뒤로 버튼으로 상세에 돌아오며, 카드/폴더가 바뀌면 상세로 리셋한다.
 */
export function FolderWorkspaceSinglePanel({ api, cardId, pageId, sessionId, active, initialStep = !cardId && !pageId && sessionId ? 'chat' : 'detail', overlayWidth, ownsSessionConnection = true, onClose, onOpenSession, onOpenFolder, headerLeading, onBackToDetail, restoreStep = true }: {
  api: ReturnType<typeof createApiClient> | null;
  cardId: string | null;
  pageId: string | null;
  sessionId: string | null;
  active: boolean;
  initialStep?: 'detail' | 'chat';
  overlayWidth?: number;
  ownsSessionConnection?: boolean;
  onClose(): void;
  onOpenSession?(id: string): void;
  onOpenFolder?(folderId: string, projectPageId: string): void; headerLeading?: React.ReactNode; onBackToDetail?(): void; restoreStep?: boolean;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const duo = useDuoSideBand();
  const styles = useMemo(() => makeStyles(t), [t]);
  const resolution = useUIStore((state) => state.sessionFolderResolution);
  const continuity = useOptionalLayoutContinuity();
  const memoryKey = JSON.stringify(['folder-overlay', pageId ?? cardId ?? sessionId]);
  const [step, setStep] = useState<'detail' | 'chat'>(() => initialStep === 'chat' ? 'chat' : (restoreStep ? (continuity?.getViewState<'detail' | 'chat'>(memoryKey) ?? 'detail') : 'detail'));
  useEffect(() => { if (restoreStep) continuity?.setViewState(memoryKey, step); }, [continuity, memoryKey, step, restoreStep]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(sessionId);
  const stepKey = cardId || pageId
    ? `${cardId ?? ''}:${pageId ?? ''}:${initialStep}`
    : `session:${sessionId ?? ''}:${initialStep}`;
  const lastStepKey = useRef(stepKey);
  useEffect(() => {
    setSelectedSessionId(sessionId);
    if (lastStepKey.current !== stepKey) {
      lastStepKey.current = stepKey;
      const nextStep = initialStep === 'chat' ? 'chat' : (restoreStep ? (continuity?.getViewState<'detail' | 'chat'>(memoryKey) ?? 'detail') : 'detail');
      if (restoreStep) continuity?.setViewState(memoryKey, nextStep);
      setStep(nextStep);
    }
  }, [continuity, initialStep, memoryKey, sessionId, stepKey, restoreStep]);
  const openSession = (id: string) => {
    if (restoreStep) continuity?.setViewState(memoryKey, 'chat');
    setSelectedSessionId(id);
    onOpenSession?.(id);
    setStep('chat');
  };
  const canReturnToDetail = Boolean(cardId || pageId);
  const returnToDetail = () => {
    setStep('detail'); onBackToDetail?.();
    if (restoreStep) continuity?.setViewState(memoryKey, 'detail');
    useUIStore.setState({ overlaySessionExplicit: false, initialCardSessionId: null });
  };
  const chatActions: PhoneRailAction[] = canReturnToDetail
    ? [{ id: 'back', label: translate('app-cards:folder.backToDetail'), icon: 'chevron-back', onPress: returnToDetail }]
    : [{ id: 'close', label: translate('app-cards:folder.closeChat'), icon: 'close', onPress: onClose }];
  useRegisterDuoRailOverride('folder-chat', duo && active && (step === 'chat' || (!cardId && !pageId && !!sessionId)), chatActions);
  const backButton = (
    <GlassButton
      testID="folder-workspace-step-back"
      iconOnly
      size="compact"
      borderRadius={t.foundation.radius.capsule}
      accessibilityLabel={translate('app-cards:folder.backToDetail')}
      onPress={returnToDetail}
    >
      <Ionicons
        name="chevron-back"
        size={t.foundation.typography.body.fontSize}
        color={t.colors.textPrimary}
      />
    </GlassButton>
  );
  // 폴더·카드에 연결되지 않은 단독 세션은 상세 안내 화면 없이 대화를 바로 보여 준다.
  const unlinkedSession = !resolution || resolution.status === 'unlinked';
  if (!cardId && !pageId && sessionId && unlinkedSession) {
    return (
      <View testID="folder-workspace-single-panel" style={styles.singlePanel}>
        <CardConversationPane active={active} sessionId={sessionId} onClose={onClose} ownsSessionConnection={ownsSessionConnection} />
      </View>
    );
  }
  return (
    <View testID="folder-workspace-single-panel" style={styles.singlePanel}>
      {canReturnToDetail ? <View style={{ flex: 1, minHeight: 0, display: step === 'detail' ? 'flex' : 'none' }}>
        <FolderWorkspaceDetailPane
          api={api}
          cardId={cardId}
          pageId={pageId}
          sessionId={sessionId}
          active={active && step === 'detail'}
          hideRightBorder
          onClose={onClose}
          onOpenSession={openSession}
          onOpenFolder={onOpenFolder} headerLeading={headerLeading}
        />
      </View> : step === 'detail' ? <FolderWorkspaceDetailPane
        api={api}
        cardId={cardId}
        pageId={pageId}
        sessionId={sessionId}
        active={active}
        hideRightBorder
        onClose={onClose}
        onOpenSession={openSession}
        onOpenFolder={onOpenFolder}
      /> : null}
      {step === 'chat' ? <CardConversationPane
        active={active}
        cardChat={!!cardId}
        cardId={cardId}
        sessionId={selectedSessionId}
        onClose={onClose}
        ownsSessionConnection={ownsSessionConnection}
        back={canReturnToDetail ? backButton : undefined}
      /> : null}
    </View>
  );
}

export function CardDetailChatPanes({ api, cardId, active, detailWidth, onClose, onOpenSession, sessionId, onCloseChat, hideChat = false, ownsSessionConnection = true, headerLeading, showChat = true }: {
  api: ReturnType<typeof createApiClient> | null;
  cardId: string;
  active: boolean;
  detailWidth?: number;
  onClose(): void;
  onOpenSession?(id: string): void;
  sessionId?: string | null;
  onCloseChat?: () => void;
  hideChat?: boolean;
  ownsSessionConnection?: boolean; headerLeading?: React.ReactNode; showChat?: boolean;
}) {
  return <>
    <CardDetailPane api={api} cardId={cardId} detailWidth={detailWidth} active={active} onClose={onClose} onOpenSession={onOpenSession} headerLeading={headerLeading} />
    {showChat ? <CardConversationPane active={active} cardChat cardId={cardId} sessionId={sessionId} onClose={onCloseChat} hideChat={hideChat} ownsSessionConnection={ownsSessionConnection} /> : null}
  </>;
}

export function CardPanelOverlayFrame({ visible, width, onClose, onHidden, returnFocus, testID = 'task-workspace', direction = 'row', chatPaneMinimumBottomPadding, sheetTop = 0, sheetRight = 0, children }: {
  visible: boolean;
  width: number;
  onClose(): void;
  onHidden?: () => void;
  returnFocus?: React.RefObject<HTMLElement | null>;
  testID?: string;
  direction?: 'row' | 'column';
  chatPaneMinimumBottomPadding?: number;
  sheetTop?: number;
  sheetRight?: number;
  children: React.ReactNode;
}) {
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const progress = useRef(new Animated.Value(0)).current;
  const sheet = useRef<View>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!visible || Platform.OS !== 'web') return;
    const opener = returnFocus?.current ?? document.activeElement as HTMLElement | null;
    const element = sheet.current as unknown as HTMLElement | null;
    const frame = requestAnimationFrame(() => element?.querySelector<HTMLElement>('button, [role="button"]')?.focus());
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || element?.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      closeRef.current();
    };
    document.addEventListener('keydown', key);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', key);
      requestAnimationFrame(() => opener?.focus({ preventScroll: true }));
    };
  }, [visible]);
  useEffect(() => {
    Animated.timing(progress, {
      toValue: visible ? 1 : 0,
      duration: ANIMATION_MS,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: Platform.OS !== 'web',
    }).start(({ finished }) => {
      if (finished && !visible) onHidden?.();
    });
  }, [onHidden, progress, visible]);

  const translateX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [width + sheetRight, 0],
  });
  return <View pointerEvents={visible ? 'auto' : 'none'} style={styles.overlayLayer} testID={`${testID}-overlay`}>
    <Animated.View style={[styles.backdrop, { opacity: progress }]}>
      <TouchableWithoutFeedback onPress={onClose}>
        <View testID={`${testID}-backdrop-close`} style={StyleSheet.absoluteFill} />
      </TouchableWithoutFeedback>
    </Animated.View>
    <Animated.View ref={sheet} testID={`${testID}-sheet`} role={visible ? 'dialog' : undefined} aria-modal={visible} accessibilityViewIsModal={visible} onAccessibilityEscape={onClose} style={[styles.sheet, { width, right: sheetRight, top: sheetTop, transform: [{ translateX }] },
      visible ? null : styles.sheetHidden]}>
      <AppGlassCard role="glassSoft" testID={`${testID}-sheet-surface`}
        style={[styles.sheetSurface, direction === 'column' ? styles.sheetSurfaceColumn : null]}>
        <ChatPaneMinimumBottomPaddingContext.Provider value={chatPaneMinimumBottomPadding}>
          {children}
        </ChatPaneMinimumBottomPaddingContext.Provider>
      </AppGlassCard>
    </Animated.View>
  </View>;
}

function FolderWorkspaceOverlayContent({ host, parentWidth }: { host: 'root' | 'board'; parentWidth?: number }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const duo = useDuoSideBand();
  const duoTopBand = useDuoTopBand();
  const device = useDeviceType();
  const { width: screenWidth } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const visible = useUIStore((state) => state.folderOverlayVisible);
  const cardId = useUIStore((state) => state.selectedCardId);
  const initialCardSessionId = useUIStore((state) => state.initialCardSessionId);
  const cardSessionSelectionHandled = useUIStore((state) => state.cardSessionSelectionHandled);
  const detail = useCardStore((state) => cardId ? state.details[cardId] : undefined);
  const pageId = useUIStore((state) => state.selectedFolderPageId);
  const sessionId = useUIStore((state) => state.activeSessionId);
  const overlaySessionExplicit = useUIStore((state) => state.overlaySessionExplicit);
  const initialStep: 'detail' | 'chat' =
    initialCardSessionId || (overlaySessionExplicit && Boolean(sessionId)) || (!cardId && !pageId && Boolean(sessionId))
      ? 'chat'
      : 'detail';
  const close = useUIStore((state) => state.closeFolderOverlay);
  const setActiveSessionId = useUIStore((state) => state.setActiveSessionId);
  const initializeCardSessionSelection = useUIStore((state) => state.initializeCardSessionSelection);
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const api = useMemo(() => serverUrl ? createApiClient(serverUrl) : null, [serverUrl]);
  // 레일 모드에서는 화면 폭에서 좌우 안전 여백을 뺀 폭이 실제 시트 가용 폭이다.
  const safeParentWidth = Math.max(0, parentWidth ?? (screenWidth - insets.left - insets.right));
  const overlayWidth = getFolderWorkspaceOverlayWidth(safeParentWidth);
  const singlePanel = shouldUseSinglePanel(overlayWidth, device === 'phone');
  const railBand = duoTopBand && host === 'root' && device !== 'phone';
  useRegisterDuoRailOverride('unlinked-chat', duo && visible && !singlePanel && !cardId && !pageId && !!sessionId,
    [{ id: 'close', label: translate('app-cards:folder.closeChat'), icon: 'close', onPress: close }]);
  const sheetRight = railBand ? DUO_SIDE_BAND_WIDTH - t.tabletShell.outerInset : 0;
  const sheetWidth = railBand
    ? safeParentWidth - 2 * t.tabletShell.outerInset - sheetRight
    : singlePanel
      ? overlayWidth
      : overlayWidth + (cardId ? StyleSheet.hairlineWidth * 2 : 0);
  const folderPaneWidth = singlePanel
    ? undefined
    : cardId
      ? getCardDetailPaneWidth(overlayWidth)
      : resolveFolderPaneWidth(overlayWidth, t.tabletShell.folderPane);
  const requestClose = () => coordinateFolderWorkspaceClose(pageId, close);
  const openFolder = (folderId: string, projectPageId: string) => {
    useUIStore.getState().setActiveSection({ kind: 'project', folderId, projectPageId });
    useUIStore.getState().openFolderOverlay(projectPageId);
  };

  useEffect(() => {
    if (!visible || !cardId || !detail || cardSessionSelectionHandled) return;
    initializeCardSessionSelection(cardId, initialCardSessionId || null);
  }, [
    visible,
    cardId,
    detail,
    initialCardSessionId,
    cardSessionSelectionHandled,
    initializeCardSessionSelection,
  ]);

  return (
    <CardPanelOverlayFrame
      visible={visible}
      width={sheetWidth}
      sheetRight={sheetRight}
      onClose={requestClose}
      direction={singlePanel ? 'column' : 'row'}
    >
      <DuoTopBandRailScope enabled={railBand}>{singlePanel ? (
        <FolderWorkspaceSinglePanel
          api={api}
          cardId={cardId}
          pageId={pageId}
          sessionId={sessionId}
          active={visible}
          initialStep={initialStep}
          overlayWidth={overlayWidth}
          onClose={close}
          onOpenSession={setActiveSessionId}
          onOpenFolder={openFolder}
        />
      ) : (
        <>
          <FolderWorkspaceDetailPane
            api={api}
            cardId={cardId}
            pageId={pageId}
            sessionId={sessionId}
            active={visible}
            width={folderPaneWidth}
            onClose={close}
            onOpenSession={setActiveSessionId}
            onOpenFolder={openFolder}
          />
          <CardConversationPane active={visible} cardChat={!!cardId} cardId={cardId} />
        </>
      )}</DuoTopBandRailScope>
    </CardPanelOverlayFrame>
  );
}

function makeStyles(t: DesignTokens) {
  const roles = createSurfaceRoles(t);
  const planner = createPlannerVisualRoles(t);
  return StyleSheet.create({
    overlayLayer: {
      ...StyleSheet.absoluteFill,
      zIndex: 1,
      overflow: 'hidden',
    },
    backdrop: {
      ...StyleSheet.absoluteFill,
      backgroundColor: FOLDER_WORKSPACE_BACKDROP_COLOR,
    },
    sheet: {
      position: 'absolute',
      right: 0,
      top: 0,
      bottom: 0,
      borderRadius: t.foundation.radius.root,
      shadowColor: '#000',
      shadowOpacity: 0.28,
      shadowRadius: 18,
      shadowOffset: { width: -4, height: 0 },
      elevation: 16,
    },
    // 닫힌 시트는 폭만큼 오른쪽으로 밀려 오버레이 가장자리 바로 밖에 선다. 그림자를 그대로 두면
    // 왼쪽 번짐(18+4px)이 오버레이 안쪽 패널 가장자리에 어두운 띠와 모서리 네모 조각으로 비친다.
    sheetHidden: { shadowOpacity: 0, elevation: 0 },
    sheetSurface: {
      flex: 1,
      flexDirection: 'row',
    },
    sheetSurfaceColumn: { flexDirection: 'column' },
    folderPane: {
      borderRightWidth: StyleSheet.hairlineWidth,
      borderRightColor: t.colors.borderSubtle,
      backgroundColor: roles.glassCard.tokenStyle.backgroundColor,
    },
    headerRow: {
      marginBottom: t.spacing.sm,
    },
    title: {
      flex: 1,
      color: t.colors.textPrimary,
      ...planner.typography.navigation,
    },
    closeButton: {
      width: planner.actionColumn,
      height: planner.actionColumn,
      alignItems: 'center',
      justifyContent: 'center',
    },
    folderContent: { padding: planner.pageInset, gap: t.spacing.lg },
    sessionOnlyHint: { color: t.colors.textTertiary, ...planner.typography.meta },
    errorState: { gap: t.spacing.sm, alignItems: 'flex-start' },
    retryButton: {
      minWidth: planner.actionColumn,
      minHeight: planner.actionColumn,
      justifyContent: 'center',
    },
    retryText: { color: t.colors.accent, ...planner.typography.label },
    chatPane: { flex: 1, minWidth: 0 },
    singlePanel: { flex: 1, minWidth: 0 },
  });
}

export function resolveFolderPaneWidth(
  overlayWidth: number,
  metrics: DesignTokens['tabletShell']['folderPane'],
): number {
  return Math.max(
    metrics.minWidth,
    Math.min(metrics.maxWidth, Math.round(overlayWidth * metrics.fraction)),
  );
}
