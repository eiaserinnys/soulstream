import React, { createContext, useContext, useMemo, useRef, useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { View, Text, StyleSheet, Platform, findNodeHandle } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useUIStore } from '../../store/uiStore';
import { useSessionStore } from '../../store/sessionStore';
import { StatusDot } from '../chat/StatusDot';
import { ChatBody } from '../chat/ChatBody';
import { CardManuscriptFrame } from '../chat/CardManuscriptFrame';
import { getSessionDisplayName } from '../../lib/session-display-name';
import { useTokens, type DesignTokens } from '../../theme';
import { createSurfaceRoles } from '../../theme/surfaceRoles';
import { PanelHeaderButton, TabletPaneHeader } from './TabletPaneHeader';
import { resolveChatPaneMinimumBottomPadding } from './tabletShellInsets';
import { useDuoSideBand } from '../../navigation/duoSideBand';
import { useRegisterDuoRailOverride } from '../../navigation/phoneRailActions';
import { SessionFilesContent, FilesTitle, RefreshButton } from '../../screens/SessionFilesScreen';
import { LiquidGlassButton } from '../LiquidGlassButton';
import { createApiClient } from '../../api/client';
import { useSettingsStore } from '../../store/settingsStore';
import { usePlannerContextMenus } from '../../hooks/usePlannerContextMenus';
import { SessionSuccessionHost } from '../planner/SessionSuccessionHost';
import { openPlannerSessionWorkspace } from '../../lib/planner-folder-workspace';

/** A containing card panel may provide the bottom clearance it actually reserves. */
export const ChatPaneMinimumBottomPaddingContext = createContext<number | undefined>(undefined);

/**
 * 우측 채팅 패널 — 상단 인라인 헤더(상태 도트 + 세션 이름) + ChatBody.
 */
export function ChatPane({ active = true, sessionId: sessionIdOverride, onClose, ownsSessionConnection = true, headerLeading, headerActions, focusEventId: focusEventIdOverride, storyOpenRequestId: storyOpenRequestIdOverride, presentation = 'default', cardSessionCount, compactHeader = false }: {
  active?: boolean; sessionId?: string | null; onClose?: () => void; ownsSessionConnection?: boolean;
  /** 헤더 왼쪽에 붙는 슬롯. 좁은 단일 열에서 상세로 돌아가는 버튼이 들어온다. */
  headerLeading?: React.ReactNode;
  /** 헤더 단추들 앞에 붙는 슬롯. 검색대의 「근거 n/m」이 들어온다. */
  headerActions?: React.ReactNode;
  /** sessionId를 직접 넘겨 연 대화에서만 쓰는 선택 인자. */
  focusEventId?: number | null;
  storyOpenRequestId?: number | null;
  presentation?: 'default' | 'manuscript';
  cardSessionCount?: number;
  /** 검색대처럼 옆 칸과 머리 높이를 맞춰야 하는 한 줄 머리를 쓴다. */
  compactHeader?: boolean;
}) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const duo = useDuoSideBand();
  const [filesOpen, setFilesOpen] = useState(false);
  const [filesHeader, setFilesHeader] = useState<React.ComponentProps<typeof FilesTitle>['header']>(null);
  const styles = useMemo(() => makeStyles(t), [t]);
  const insets = useSafeAreaInsets();
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const api = useMemo(() => serverUrl ? createApiClient(serverUrl) : null, [serverUrl]);
  const menus = usePlannerContextMenus(api);
  const sessionMenuAnchor = useRef<View>(null);
  const panelMinimumBottomPadding = useContext(ChatPaneMinimumBottomPaddingContext);
  const minimumBottomPadding = resolveChatPaneMinimumBottomPadding(
    panelMinimumBottomPadding,
    insets.bottom,
    t.tabletShell.outerInset,
  );

  const independentSession = sessionIdOverride !== undefined;
  const activeSessionId = useUIStore((s) => independentSession ? null : s.activeSessionId);
  const sessionId = sessionIdOverride === undefined ? activeSessionId : sessionIdOverride;
  const [details, setDetails] = useState<{ sessionId: string; visible: boolean } | null>(null);
  const showDetails = details !== null && details.sessionId === sessionId && details.visible;
  useEffect(() => { setFilesOpen(false); }, [sessionId]);
  useRegisterDuoRailOverride('chat-pane-files', duo && active && filesOpen, [
    { id: 'back', label: translate('app-planner:split.backToChat'), icon: 'chevron-back', onPress: () => setFilesOpen(false) },
    { id: 'refresh', label: translate('sessions:refreshFiles'), icon: 'refresh', disabled: !filesHeader || filesHeader.disabled, onPress: () => { if (filesHeader && !filesHeader.disabled) filesHeader.refresh(); } },
  ]);
  const storeFocusEventId = useUIStore((s) => s.focusEventId);
  const storeStoryOpenRequestId = useUIStore((s) => s.storyOpenRequestId);
  const focusEventId = independentSession
    ? focusEventIdOverride ?? null
    : storeFocusEventId;
  const storyOpenRequestId = independentSession
    ? storyOpenRequestIdOverride ?? null
    : storeStoryOpenRequestId;
  const clearFocusEventId = useUIStore((s) => s.clearFocusEventId);
  const clearStoryOpenRequestId = useUIStore((s) => s.clearStoryOpenRequestId);
  const session = useSessionStore((s) =>
    sessionId ? s.sessions[sessionId] : undefined
  );
  const chat = <ChatBody sessionId={sessionId ?? undefined} presentation={presentation}
    showWorkDetails={presentation === 'manuscript' ? showDetails : undefined} active={active}
    ownsSessionConnection={ownsSessionConnection} minimumBottomPadding={minimumBottomPadding}
    focusEventId={focusEventId ?? undefined} storyOpenRequestId={storyOpenRequestId ?? undefined}
    onFocusEventHandled={independentSession ? undefined : clearFocusEventId}
    onStoryOpenRequestHandled={independentSession ? undefined : clearStoryOpenRequestId} />;

  const headerTitle = sessionId ? <Text testID="tablet-chat-title" style={styles.title} numberOfLines={compactHeader ? 1 : 3} lineBreakStrategyIOS="hangul-word" ellipsizeMode="tail">{getSessionDisplayName(session, sessionId)}</Text>
    : <Text style={styles.titleEmpty}>{translate('folders:mobile.chat')}</Text>;
  const headerActionButtons = sessionId ? <>            {headerActions}{presentation === 'manuscript' ? <PanelHeaderButton icon="list-outline" color={showDetails ? t.colors.secondaryActionText : t.colors.textSecondary} accessibilityLabel={translate('sessions:workDetails')} accessibilityState={{ selected: showDetails }} style={showDetails ? { backgroundColor: t.colors.secondaryAction, borderColor: t.colors.textMuted } : undefined} onPress={() => setDetails({ sessionId, visible: !showDetails })} /> : null}
            <PanelHeaderButton icon="folder-open-outline" color={t.colors.textSecondary} accessibilityLabel={translate('sessions:sessionFiles')} onPress={() => setFilesOpen(true)} />
            <View ref={sessionMenuAnchor} collapsable={false}>
              <PanelHeaderButton icon="ellipsis-horizontal" color={t.colors.textSecondary} accessibilityLabel={translate('app-shell:chatScreen.sessionMenu')} onPress={() => menus.openSessionMenu({
                sessionId,
                anchor: Platform.OS === 'ios' ? findNodeHandle(sessionMenuAnchor.current) ?? undefined : undefined,
              })} />
            </View>
            {!duo ? <PanelHeaderButton icon="close" color={t.colors.textMuted}
              testID="tablet-chat-close"
              onPress={onClose ?? (() => useUIStore.getState().setActiveSessionId(null))}
              accessibilityLabel={translate('app-cards:folder.closeChat')}
            /> : null}
          </> : null;

  return (
    <View style={styles.container}>
      {filesOpen && sessionId ? <TabletPaneHeader testID="tablet-chat-header" style={styles.headerSurface}>
        <LiquidGlassButton iconOnly variant="plain" accessibilityLabel={translate('app-planner:split.backToChat')} onPress={() => setFilesOpen(false)}><Ionicons name="arrow-back" size={t.iconSize.navigation} color={t.colors.textPrimary} /></LiquidGlassButton>
        <FilesTitle header={filesHeader} /><View style={styles.spacer} /><RefreshButton header={filesHeader} />
      </TabletPaneHeader> : compactHeader ? <TabletPaneHeader testID="tablet-chat-header" style={styles.headerSurface}>
        {!duo ? headerLeading : null}
        {session?.status ? <StatusDot status={session.status} /> : null}
        <View style={styles.compactTitle}>{headerTitle}</View>
        {headerActionButtons}
      </TabletPaneHeader> : <TabletPaneHeader testID="tablet-chat-header" style={styles.headerSurface} twoLine={{
        leading: !duo ? headerLeading : null,
        chips: session?.status ? <StatusDot status={session.status} /> : null,
        actions: headerActionButtons,
        title: headerTitle,
      }} />}

      {filesOpen && sessionId ? <SessionFilesContent sessionId={sessionId} active={active} onHeader={setFilesHeader} /> : presentation === 'manuscript' && !sessionId ? <View style={styles.empty}><Text style={styles.titleEmpty}>{cardSessionCount === 0 ? translate('sessions:noStartedSessions') : translate('sessions:chooseSession')}</Text></View> : <View style={{ flex: 1 }}>
        {presentation === 'manuscript' ? <CardManuscriptFrame>{chat}</CardManuscriptFrame> : chat}
      </View>}
      <SessionSuccessionHost
        api={api}
        request={menus.sessionSuccession}
        onClose={menus.closeSessionSuccession}
        onCreated={(createdSessionId) => { void openPlannerSessionWorkspace(createdSessionId); }}
      />
    </View>
  );
}

function makeStyles(t: DesignTokens) {
  const c = t.colors;
  const roles = createSurfaceRoles(t);
  return StyleSheet.create({
    container: { flex: 1, ...roles.canvas.tokenStyle },
    empty: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    headerSurface: {
      ...roles.glassDense.tokenStyle,
      borderWidth: 0,
      borderRadius: 0,
    },
    title: {
      color: c.textPrimary,
      ...t.foundation.typography.navigation,
      flexShrink: 1,
    },
    titleEmpty: {
      color: c.textMuted,
      fontSize: t.fontSize.rowTitle,
      fontWeight: '500',
    },
    compactTitle: { flex: 1, minWidth: 0 },
    spacer: { flex: 1 },
  });
}
