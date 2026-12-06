import { useTranslation } from 'react-i18next';
import React, { useCallback, useMemo, useRef } from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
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
  openPhoneFeed,
  openPreviousPhonePanel,
  openPhoneSearch,
} from '../navigation/phoneSessionNavigation';
import { usePhonePanelHistory } from '../navigation/phonePanelHistory';
import { useSearchStore } from '../store/searchStore';
import { LiquidGlassButton } from '../components/LiquidGlassButton';
import { useDuoSideBand } from '../navigation/duoSideBand';
import { useRegisterDuoRailOverride } from '../navigation/phoneRailActions';
import { TabletPaneHeader } from '../components/split/TabletPaneHeader';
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
        leading: !duo ?           <LiquidGlassButton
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
          </LiquidGlassButton> : null,
        chips: session?.status ? <StatusDot status={session.status} /> : null,
        actions: !duo ? <>        {cardChat ? <LiquidGlassButton iconOnly variant={showDetails ? 'paper' : 'plain'} accessibilityLabel={translate('sessions:workDetails')} accessibilityState={{ selected: showDetails }} style={showDetails ? { backgroundColor: t.colors.secondaryAction, borderColor: t.colors.textMuted } : undefined} contentStyle={showDetails ? { backgroundColor: t.colors.secondaryAction } : undefined}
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
        </TouchableOpacity></> : null,
        title: <Text testID="phone-chat-title" numberOfLines={3} lineBreakStrategyIOS="hangul-word" ellipsizeMode="tail" style={{ ...t.foundation.typography.navigation, color: t.colors.textPrimary }}>{getSessionDisplayName(session, sessionId)}</Text>,
      }} />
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
    headerMenu: {
      minWidth: t.hitTarget.min,
      minHeight: t.hitTarget.min,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: t.spacing.sm,
      paddingVertical: t.spacing.xs,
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
