import { useTranslation } from 'react-i18next';
import React, { useCallback, useMemo, useRef } from 'react';
import { View, Text, SafeAreaView, StyleSheet, TouchableOpacity, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useIsFocused } from '@react-navigation/native';
import type { FeedStackParamList } from '../navigation/TabNavigator';
import { usePhoneConversationKeyboard } from '../navigation/usePhoneConversationKeyboard';
import { useSessionStore } from '../store/sessionStore';
import { STATUS_DOT_SIZE, StatusDot } from '../components/chat/StatusDot';
import { RootSectionHeaderTitle } from '../components/navigation/RootSectionHeaderTitle';
import { ChatBody } from '../components/chat/ChatBody';
import { CardManuscriptFrame } from '../components/chat/CardManuscriptFrame';
import { getSessionDisplayName } from '../lib/session-display-name';
import { useTokens, type DesignTokens } from '../theme';
import { useSettingsStore } from '../store/settingsStore';
import { createApiClient } from '../api/client';
import { usePlannerContextMenus } from '../hooks/usePlannerContextMenus';
import { SessionSuccessionHost } from '../components/planner/SessionSuccessionHost';
import { createSurfaceRoles } from '../theme/surfaceRoles';
import {
  openPhoneFeed,
  openPreviousPhonePanel,
  openPhoneSearch,
} from '../navigation/phoneSessionNavigation';
import { usePhonePanelHistory } from '../navigation/phonePanelHistory';
import { useSearchStore } from '../store/searchStore';
import { LiquidGlassButton } from '../components/LiquidGlassButton';
import { useDuoSideBand } from '../navigation/duoSideBand';
import { useRegisterDuoRailOverride } from '../navigation/phoneRailActions';
import { DuoSafeTop } from '../navigation/DuoSafeTop';

type Props = NativeStackScreenProps<FeedStackParamList, 'Chat'>;

/**
 * 폰 TabNavigator 안에서 사용되는 채팅 화면.
 * 메시지 본문·입력·SSE 처리는 모두 ChatBody에 위임하고, 이 화면은 react-navigation
 * 헤더(상태 도트 + 세션 이름)만 담당한다.
 *
 * 빌드 26: 키보드 등장 시 탭 바 숨김을 v22 패턴(useFocusEffect + Keyboard 리스너)으로
 * 복원. 빌드 22~25에서 시도한 TabBarWithKeyboardHide(시작 시점 등록)는 iOS 26.3.1 +
 * RN New Arch에서 KeyboardObserver TurboModule 부팅 race로 부팅 크래시를 유발했다.
 *
 * 태블릿 split 레이아웃에서는 ChatPane이 같은 ChatBody를 다른 인라인 헤더로 감싸 쓴다.
 */
export function ChatScreen({ route, navigation }: Props) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const cardTitleWidth = Math.max(0, width - insets.left - insets.right - t.hitTarget.min * 4 - STATUS_DOT_SIZE - t.spacing.sm * 2 - t.spacing.xs);
  const styles = useMemo(() => makeStyles(t), [t]);
  const panelHistory = usePhonePanelHistory();
  const serverUrl = useSettingsStore((state) => state.serverUrl);
  const api = useMemo(() => serverUrl ? createApiClient(serverUrl) : null, [serverUrl]);
  const menus = usePlannerContextMenus(api);
  const isFocused = useIsFocused();
  const duo = useDuoSideBand();

  usePhoneConversationKeyboard(navigation);

  const sessionId = route.params?.sessionId;
  const cardChat = route.params?.cardChat === true;
  const [details, setDetails] = React.useState<{ sessionId: string; visible: boolean } | null>(null);
  const showDetails = details !== null && details.sessionId === sessionId && details.visible;
  React.useEffect(() => { panelHistory.recordChatOpen(route.params?.returnTab); }, [panelHistory, route.params?.returnTab]);
  React.useEffect(() => {
    if (sessionId) useSearchStore.getState().rememberSession(sessionId);
  }, [sessionId]);
  const focusEventId = route.params?.focusEventId ?? null;
  const focusTargetRef = useRef({ sessionId, eventId: focusEventId });
  focusTargetRef.current = { sessionId, eventId: focusEventId };
  const handleFocusEventHandled = useCallback((handledSessionId: string, handledEventId: number) => {
    const current = focusTargetRef.current;
    if (current.sessionId !== handledSessionId || current.eventId !== handledEventId) return;
    navigation.setParams({ focusEventId: undefined });
  }, [navigation]);
  const storyOpenRequestId = route.params?.storyOpenRequestId ?? null;
  const [storyExpanded, setStoryExpanded] = React.useState(false);
  const [storyAvailable, setStoryAvailable] = React.useState(true);
  React.useEffect(() => {
    setStoryExpanded(false);
    setStoryAvailable(true);
  }, [sessionId]);
  const handleToggleStory = useCallback(() => setStoryExpanded(value => !value), []);
  const session = useSessionStore((s) =>
    sessionId ? s.sessions[sessionId] : undefined
  );
  useRegisterDuoRailOverride('chat', duo && isFocused, [
    { id: 'back', label: translate('app-shell:chatScreen.back'), icon: 'chevron-back', onPress: () => openPreviousPhonePanel(navigation, route.params?.returnTab ?? panelHistory.getReturnTab()) },
    ...(sessionId ? [
      ...(cardChat ? [{ id: 'work-details', label: translate('sessions:workDetails'), icon: 'list-outline' as const, selected: showDetails, onPress: () => setDetails({ sessionId, visible: !showDetails }) }] : []),
      { id: 'story', label: translate('app-shell:chatScreen.previousStory'), icon: 'book-outline' as const,
        selected: storyExpanded && storyAvailable, disabled: !storyAvailable, onPress: handleToggleStory },
      { id: 'files', label: translate('sessions:sessionFiles'), icon: 'folder-open-outline' as const, onPress: () => navigation.navigate('SessionFiles', { sessionId }) },
      { id: 'menu', kind: 'menu' as const, label: translate('app-shell:chatScreen.sessionMenu'), icon: 'ellipsis-horizontal' as const, onPress: () => menus.openSessionMenu({ sessionId }) },
    ] : []),
  ]);

  // native title이 제목의 단일 소유자다. 상태 도트는 별도 left action으로 유지한다.
  React.useLayoutEffect(() => {
    if (!sessionId) {
      navigation.setOptions({
        title: translate('app-shell:chatScreen.chat'),
        headerTitle: () => <RootSectionHeaderTitle section="ChatTab" />,
        headerLeft: undefined,
        headerRight: undefined,
      });
      return;
    }
    const name = getSessionDisplayName(session, sessionId);
    navigation.setOptions({
      title: name,
      headerTitle: cardChat ? () => <Text numberOfLines={1} ellipsizeMode="tail"
        style={{ ...t.foundation.typography.navigation, color: t.colors.textPrimary, maxWidth: cardTitleWidth, marginRight: t.uiSpacing.sm }}>{name}</Text> : undefined,
      headerLeft: () => (
        <View style={styles.headerLeft}>
          <LiquidGlassButton
            iconOnly
            testID="chat-back-button"
            accessibilityLabel={translate('app-shell:chatScreen.backToPreviousPanel')}
            accessibilityHint={translate('app-shell:chatScreen.returnsToTheScreenYouWereViewing')}
            contentStyle={styles.headerBackAction}
            onPress={() =>
              openPreviousPhonePanel(navigation, route.params?.returnTab ?? panelHistory.getReturnTab())
            }
          >
            <Ionicons
              name="arrow-back"
              color={t.colors.textPrimary}
              size={t.iconSize.navigation}
            />
          </LiquidGlassButton>
          <StatusDot status={session?.status} />
        </View>
      ),
      headerRight: () => (
        <View style={{ flexDirection: 'row', alignItems: 'center', marginLeft: cardChat ? t.spacing.sm : 0 }}>
        {cardChat ? <LiquidGlassButton iconOnly variant={showDetails ? 'paper' : 'plain'} accessibilityLabel={translate('sessions:workDetails')} accessibilityState={{ selected: showDetails }} style={showDetails ? { backgroundColor: t.colors.secondaryAction, borderColor: t.colors.textMuted } : undefined} contentStyle={showDetails ? { backgroundColor: t.colors.secondaryAction } : undefined}
          onPress={() => setDetails({ sessionId, visible: !showDetails })}><Ionicons name="list-outline" color={t.colors.accent} size={t.iconSize.navigation} /></LiquidGlassButton> : null}
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={translate('sessions:sessionFiles')}
          style={styles.headerMenu} onPress={() => navigation.navigate('SessionFiles', { sessionId })}>
          <Ionicons name="folder-open-outline" color={t.colors.accent} size={t.iconSize.navigation} />
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => menus.openSessionMenu({ sessionId })}
          accessibilityRole="button"
          accessibilityLabel={translate('app-shell:chatScreen.sessionMenu')}
          style={styles.headerMenu}
        >
          <Text style={styles.headerMenuText}>•••</Text>
        </TouchableOpacity>
        </View>
      ),
    });
  }, [cardChat, cardTitleWidth, showDetails, menus.openSessionMenu, navigation, panelHistory, route.params?.returnTab, session, sessionId, styles, t, translate]);

  if (!sessionId) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.emptyState}>
          <Text style={styles.emptyIcon}>💬</Text>
          <Text style={styles.emptyTitle}>{translate('app-shell:chatScreen.chooseASessionFromTheFeed')}</Text>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={translate('app-shell:chatScreen.goToFeed')}
            style={styles.emptyAction}
            onPress={() => openPhoneFeed(navigation)}
          >
            <Text style={styles.emptyActionText}>{translate('app-shell:chatScreen.goToFeed')}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={translate('sessions:sessionSearch')}
            style={[styles.emptyAction, styles.emptySecondaryAction]}
            onPress={() => openPhoneSearch(navigation)}
          >
            <Text style={styles.emptySecondaryActionText}>{translate('sessions:sessionSearch')}</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  const chat = <ChatBody sessionId={sessionId} presentation={cardChat ? 'manuscript' : 'default'}
    showWorkDetails={cardChat ? showDetails : undefined} active={isFocused} focusEventId={focusEventId}
    storyOpenRequestId={storyOpenRequestId} storyExpanded={storyExpanded} onStoryExpandedChange={setStoryExpanded}
    onStoryAvailableChange={setStoryAvailable} onFocusEventHandled={handleFocusEventHandled}
    onStoryOpenRequestHandled={() => navigation.setParams({ storyOpenRequestId: undefined })} />;
  return (
    <DuoSafeTop>
      {duo ? <View testID="duo-chat-title" style={[styles.headerLeft, { paddingHorizontal: t.foundation.pageInset, minHeight: t.hitTarget.min }]}>
        <StatusDot status={session?.status} /><Text numberOfLines={1} style={{ ...t.foundation.typography.navigation, color: t.colors.textPrimary, flexShrink: 1 }}>{getSessionDisplayName(session, sessionId)}</Text>
      </View> : null}
      {cardChat ? <CardManuscriptFrame>{chat}</CardManuscriptFrame> : chat}
      <SessionSuccessionHost
        api={api}
        request={menus.sessionSuccession}
        onClose={menus.closeSessionSuccession}
        onCreated={(createdSessionId) => navigation.navigate('Chat', {
          sessionId: createdSessionId, returnTab: route.params?.returnTab,
        })}
      />
    </DuoSafeTop>
  );
}

function makeStyles(t: DesignTokens) {
  const c = t.colors;
  const roles = createSurfaceRoles(t);
  return StyleSheet.create({
    container: { flex: 1, ...roles.canvas.tokenStyle },
    emptyState: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: t.spacing.xxl,
    },
    emptyIcon: { fontSize: t.iconSize.hero, marginBottom: t.spacing.md },
    emptyTitle: {
      color: c.textPrimary,
      fontSize: t.chatFontSize.screenTitle,
      fontWeight: '600',
      textAlign: 'center',
      marginBottom: t.spacing.lg,
    },
    emptyAction: {
      minWidth: t.hitTarget.min,
      minHeight: t.controlHeight.button,
      justifyContent: 'center',
      paddingHorizontal: t.spacing.lg,
      borderRadius: t.radius.capsule,
      backgroundColor: c.accent,
    },
    emptyActionText: {
      color: c.accentText,
      fontSize: t.chatFontSize.body,
      fontWeight: '700',
    },
    emptySecondaryAction: {
      marginTop: t.spacing.sm,
      backgroundColor: c.secondaryAction,
    },
    emptySecondaryActionText: {
      color: c.secondaryActionText,
      fontSize: t.chatFontSize.body,
      fontWeight: '700',
    },
    headerMenu: {
      minWidth: t.hitTarget.min,
      minHeight: t.hitTarget.min,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: t.spacing.sm,
      paddingVertical: t.spacing.xs,
    },
    headerLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.spacing.xs,
    },
    headerBackAction: {
      minWidth: t.hitTarget.min,
      minHeight: t.hitTarget.min,
      alignItems: 'center',
      justifyContent: 'center',
    },
    headerMenuText: { color: c.accent, fontSize: t.chatFontSize.body, fontWeight: '700' },
  });
}
