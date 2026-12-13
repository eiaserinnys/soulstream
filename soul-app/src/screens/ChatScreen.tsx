import { useTranslation } from 'react-i18next';
import React, { useCallback, useMemo, useRef } from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useIsFocused } from '@react-navigation/native';
import type { FeedStackParamList } from '../navigation/TabNavigator';
import { usePhoneConversationKeyboard } from '../navigation/usePhoneConversationKeyboard';
import { useSessionStore } from '../store/sessionStore';
import { StatusDot } from '../components/chat/StatusDot';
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
  openPhoneChat,
  openPhoneFeed,
  openPreviousPhonePanel,
  openPhoneSearch,
} from '../navigation/phoneSessionNavigation';
import { SearchResultBand } from '../components/search/SearchResultBand';
import { usePhonePanelHistory } from '../navigation/phonePanelHistory';
import { useSearchStore } from '../store/searchStore';
import { useDuoSideBand } from '../navigation/duoSideBand';
import { useRegisterDuoRailOverride } from '../navigation/phoneRailActions';
import { PanelHeaderButton, TabletPaneHeader } from '../components/split/TabletPaneHeader';
import { usePhoneRailMode } from '../navigation/tabContract';

type Props = NativeStackScreenProps<FeedStackParamList, 'Chat'>;

export function ChatScreen({ route, navigation }: Props) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const railMode = usePhoneRailMode();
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
  const resolveReturnTab = () =>
    route.params?.returnTab ?? panelHistory.getReturnTab();
  React.useEffect(() => {
    if (sessionId === undefined) return;
    const exploration = useSearchStore.getState().searchExploration;
    const explorationSessionId = exploration?.context.rows[
      exploration.context.rowIndex
    ]?.session_id;
    if (explorationSessionId === undefined || explorationSessionId === sessionId) return;
    useSearchStore.getState().endSearchExploration();
    useSearchStore.getState().clearArrival();
  }, [sessionId]);
  React.useEffect(() => () => {
    useSearchStore.getState().endSearchExploration();
  }, []);
  const [details, setDetails] = React.useState<{ sessionId: string; visible: boolean } | null>(null);
  const showDetails = details !== null && details.sessionId === sessionId && details.visible;
  React.useEffect(() => { panelHistory.recordChatOpen(route.params?.returnTab); }, [panelHistory, route.params?.returnTab]);
  React.useEffect(() => {
    if (sessionId) useSearchStore.getState().rememberSession(sessionId);
  }, [sessionId]);
  const focusEventId = route.params?.focusEventId ?? null;
  const focusTargetRef = useRef({ sessionId, eventId: focusEventId });
  focusTargetRef.current = { sessionId, eventId: focusEventId };
  const handleFocusEventHandled = useCallback((handledSessionId: string) => {
    const current = focusTargetRef.current;
    if (current.sessionId !== handledSessionId || current.eventId == null) return;
    navigation.setParams({ focusEventId: undefined });
  }, [navigation]);
  const handleCloseSearchBand = useCallback(() => {
    useSearchStore.getState().endSearchExploration();
    useSearchStore.getState().clearArrival();
    if (focusTargetRef.current.eventId != null) {
      navigation.setParams({ focusEventId: undefined });
    }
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
    { id: 'back', label: translate('app-shell:chatScreen.back'), icon: 'chevron-back', onPress: () => openPreviousPhonePanel(navigation, resolveReturnTab()) },
    ...(sessionId ? [
      ...(cardChat ? [{ id: 'work-details', label: translate('sessions:workDetails'), icon: 'list-outline' as const, selected: showDetails, onPress: () => setDetails({ sessionId, visible: !showDetails }) }] : []),
      { id: 'story', label: translate('app-shell:chatScreen.previousStory'), icon: 'book-outline' as const,
        selected: storyExpanded && storyAvailable, disabled: !storyAvailable, onPress: handleToggleStory },
      { id: 'files', label: translate('sessions:sessionFiles'), icon: 'folder-open-outline' as const, onPress: () => navigation.navigate('SessionFiles', { sessionId }) },
      { id: 'menu', kind: 'menu' as const, label: translate('app-shell:chatScreen.sessionMenu'), icon: 'ellipsis-horizontal' as const, onPress: () => menus.openSessionMenu({ sessionId }) },
    ] : []),
  ]);


  if (!sessionId) {
    return (
      <SafeAreaView edges={railMode ? ['top', 'left'] : ['top', 'left', 'right']} style={styles.container}>
        <TabletPaneHeader testID="phone-chat-header" twoLine={{ title: <Text testID="phone-chat-title" numberOfLines={3} lineBreakStrategyIOS="hangul-word" style={{ ...t.foundation.typography.navigation, color: t.colors.textPrimary }}>{translate('app-shell:chatScreen.chat')}</Text> }} />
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
    <SafeAreaView edges={railMode ? ['top', 'left'] : ['top', 'left', 'right']} style={styles.container}>
      <TabletPaneHeader testID={duo ? 'duo-chat-title' : 'phone-chat-header'} twoLine={{
        leading: !duo ? <PanelHeaderButton icon="chevron-back"
            testID="chat-back-button"
            accessibilityLabel={translate('app-shell:chatScreen.backToPreviousPanel')}
            accessibilityHint={translate('app-shell:chatScreen.returnsToTheScreenYouWereViewing')}
            onPress={() => openPreviousPhonePanel(navigation, resolveReturnTab())}
          /> : null,
        chips: session?.status ? <StatusDot status={session.status} /> : null,
        actions: !duo ? <>        {cardChat ? <PanelHeaderButton icon="list-outline" color={showDetails ? t.colors.secondaryActionText : t.colors.textSecondary} accessibilityLabel={translate('sessions:workDetails')} accessibilityState={{ selected: showDetails }} style={showDetails ? { backgroundColor: t.colors.secondaryAction, borderColor: t.colors.textMuted } : undefined}
          onPress={() => setDetails({ sessionId, visible: !showDetails })} /> : null}
        <PanelHeaderButton icon="folder-open-outline" color={t.colors.textSecondary} accessibilityLabel={translate('sessions:sessionFiles')}
          onPress={() => navigation.navigate('SessionFiles', { sessionId })} />
        <PanelHeaderButton icon="ellipsis-horizontal" color={t.colors.textSecondary}
          onPress={() => menus.openSessionMenu({ sessionId })}
          accessibilityLabel={translate('app-shell:chatScreen.sessionMenu')}
        /></> : null,
        title: <Text testID="phone-chat-title" numberOfLines={3} lineBreakStrategyIOS="hangul-word" ellipsizeMode="tail" style={{ ...t.foundation.typography.navigation, color: t.colors.textPrimary }}>{getSessionDisplayName(session, sessionId)}</Text>,
      }} />
      <SearchResultBand
        sessionId={sessionId}
        onBackToList={() => openPreviousPhonePanel(navigation, resolveReturnTab())}
        onClose={handleCloseSearchBand}
        onOpenSession={(targetSessionId, eventId, storyOpenRequestId) => {
          openPhoneChat(navigation, targetSessionId, eventId, storyOpenRequestId);
        }}
      />
      {cardChat ? <CardManuscriptFrame>{chat}</CardManuscriptFrame> : chat}
      <SessionSuccessionHost
        api={api}
        request={menus.sessionSuccession}
        onClose={menus.closeSessionSuccession}
        onCreated={(createdSessionId) => navigation.navigate('Chat', {
          sessionId: createdSessionId, returnTab: route.params?.returnTab,
        })}
      />
    </SafeAreaView>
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
  });
}
