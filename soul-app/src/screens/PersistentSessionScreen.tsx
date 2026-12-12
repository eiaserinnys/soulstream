import { useTranslation } from 'react-i18next';
import { useOptionalLayoutContinuity } from '../navigation/LayoutContinuityContext';
import React, { useMemo, useState } from 'react';
import { Alert, BackHandler, PanResponder, Platform, StyleSheet, Text, View, useWindowDimensions, type LayoutRectangle } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { calculatePersistentSessionLayout, type PersistentSessionRect } from '../../../packages/soul-ui/src/lib/persistent-session-layout';
import { nextUsageSummaryNodeId } from '../../../packages/soul-ui/src/lib/usage-summary';
import { createApiClient } from '../api/client';
import { ChatBody } from '../components/chat/ChatBody';
import { NoticeInputLinesProvider } from '../components/events/NoticeInputLine';
import { ChatUiControllerProvider } from '../components/chat-ui/ChatUiControllerProvider';
import type { ChatInputComposerHandle } from '../components/chat/ChatInputComposer';
import { minimumReportBubbleHeight } from '../components/persistent/persistentReportStyles';
import { PersistentCardNotice } from '../components/persistent/PersistentCardNotice';
import { LiquidGlassButton } from '../components/LiquidGlassButton';
import { PersistentSessionCardOverlay } from '../components/persistent/PersistentSessionCardOverlay';
import { PersistentSessionTaskList } from '../components/persistent/PersistentSessionTaskList';
import { SwayCharacter } from '../components/persistent/SwayCharacter';
import { PERSISTENT_SESSION_FRAME as FRAME } from '../components/persistent/persistentSessionFrame';
import { SettingsModal } from '../components/settings/SettingsModal';
import { persistentChatDisplaySettings, savePersistentSessionSettings } from '../components/settings/persistentSessionSettingsActions';
import { useDisplayPreferenceActions } from '../components/settings/useDisplayPreferenceActions';
import { PersistentSessionWeeklyUsage } from '../components/persistent/PersistentSessionWeeklyUsage';
import { useUsageSummary } from '../hooks/useUsageSummary';
import { decodeAuthJwt } from '../auth/jwt-payload';
import { useCardDeskVisibility, usePersistentSessionHost, usePersistentSessionScene } from '../navigation/PersistentSessionContext';
import { usePhoneRailMode } from '../navigation/tabContract';
import { DUO_RAIL_CENTER_FROM_END, DUO_RAIL_END_INSET, DUO_TOP_BAND_RAIL_TOP, DUO_TOP_BAND_STATUS_CENTER_Y, DUO_TOP_BAND_STATUS_RESERVE, getDuoRailTopOffset, splitDuoRailBackAction, useDuoSideBand, useDuoTopBand } from '../navigation/duoSideBand';
import { RAIL_CAPSULE_WIDTH, railCapsuleLength, RailCapsule, RailCapsuleItem } from '../components/navigation/RailCapsule';
import { useActiveDuoRailOverrideEntry, type PhoneRailAction } from '../navigation/phoneRailActions';
import { duoRailLayout } from '../navigation/duoRailLayout';
import { usePasContextMenu } from '../components/persistent/usePasContextMenu';
import { useAuthStore } from '../store/authStore';
import { agentCharacterScope, useAgentCharacterStore } from '../store/agentCharacterStore';
import { useChatStore } from '../store/chatStore';
import { useSettingsStore } from '../store/settingsStore';
import { createSessionVisualRoles, useDeviceType, useTokens } from '../theme';
import { resolvePersistentConversationLeft } from '../lib/persistent-session-column';
import { remoteImageSourceKey, resolveRemoteImageSource } from '../lib/remote-image';
import { CardUnreadDot } from '../components/persistent/CardUnreadDot';
import { groupPersistentSessionTasks } from '../lib/persistent-session-tasks';
export interface PersistentSessionScreenProps {
  active?: boolean;
  chatActive?: boolean;
  onOpenPhoneCard?(cardId: string): void;
  onHome(): void;
}

export function PersistentSessionScreen(props: PersistentSessionScreenProps) {
  const sessionId = usePersistentSessionScene(state => state.session?.session_id) ?? '';
  const inputComposerRef = React.useRef<ChatInputComposerHandle>(null);
  const append = React.useCallback((id: string, text: string) => inputComposerRef.current?.appendGeneratedText(id, text)
    ?? { ok: false as const, reason: 'not_ready' as const }, []);
  return <ChatUiControllerProvider sessionId={sessionId} appendGeneratedText={append}>
    <PersistentSessionContents {...props} inputComposerRef={inputComposerRef} />
  </ChatUiControllerProvider>;
}
function PersistentSessionContents({ active = true, chatActive = active, onOpenPhoneCard, onHome, inputComposerRef }: PersistentSessionScreenProps & { inputComposerRef: React.RefObject<ChatInputComposerHandle | null> }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const device = useDeviceType();
  const phone = device === 'phone';
  const railMode = usePhoneRailMode();
  const duoSideBand = useDuoSideBand();
  const duoTopBand = useDuoTopBand() && !phone;
  const { fontScale, width: windowWidth, height: windowHeight } = useWindowDimensions();
  const railEntry = useActiveDuoRailOverrideEntry();
  const railOverride = railEntry?.mode === 'replace' ? railEntry.actions : null;
  const { backAction: railBack, mainActions: railMain } = splitDuoRailBackAction(railOverride);
  const insets = useSafeAreaInsets();
  const bottomSafeAreaInset = phone || duoSideBand ? 0 : insets.bottom;
  const host = usePersistentSessionHost(); useCardDeskVisibility(active);
  const session = usePersistentSessionScene(state => state.session);
  const hasMultiplePas = usePersistentSessionScene(state => state.sessions.length > 1);
  const scene = usePersistentSessionScene(state => state.scene);
  const selectedCardId = usePersistentSessionScene(state => state.selectedCardId);
  const phoneCardsScene = phone && scene === 'cards';
  const hidePhoneConversation = phoneCardsScene && !selectedCardId;
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const jwt = useAuthStore(state => state.jwt);
  const characterScope = useAgentCharacterStore(state => state.scope);
  const characters = useAgentCharacterStore(state => state.characters);
  React.useEffect(() => {
    if (serverUrl && jwt) void useAgentCharacterStore.getState().load(serverUrl, jwt);
  }, [serverUrl, jwt]);
  const character = serverUrl && jwt && characterScope === agentCharacterScope(serverUrl, jwt) && session?.agent_id
    ? characters.get(session.agent_id) : undefined;
  const characterSource = character ? resolveRemoteImageSource(`${character.base_url}/still.png`, serverUrl, jwt) : null;
  const email = decodeAuthJwt(jwt)?.email;
  const showWeeklyUsage = useSettingsStore(state => state.getPersistentSessionDevicePreference(serverUrl, email).showWeeklyUsage ?? false);
  const usageConfiguredNodeId = useSettingsStore(state => state.getPersistentSessionDevicePreference(serverUrl, email).weeklyUsageNodeSelection?.configuredNodeId ?? null);
  const storedUsageNodeId = useSettingsStore(state => state.getPersistentSessionDevicePreference(serverUrl, email).weeklyUsageNodeSelection?.selectedNodeId ?? null);
  const selectedUsageNodeId = usageConfiguredNodeId === session?.node_id ? storedUsageNodeId : null;
  const api = useMemo(() => serverUrl ? createApiClient(serverUrl) : null, [serverUrl]);
  const unread = host.cardDesk;
  const taskCards = unread.cards;
  const hasUnreadTasks = groupPersistentSessionTasks(taskCards).some(group => group.cards.some(card => unread.unreadIds.has(card.id)));
  const display = useChatStore(state => session?.session_id
    ? state.persistentDisplaySettingsBySession[session.session_id]?.settings ?? null
    : null);
  const { handleAppearanceChange } = useDisplayPreferenceActions();
  const continuity = useOptionalLayoutContinuity(); const cardOpenFocus = React.useRef<HTMLElement | null>(null);
  const pasKey = JSON.stringify(['pas', session?.session_id]);
  const savedPas = continuity?.getViewState<{ settingsOpen?: boolean }>(pasKey);
  const settingsOpen = usePersistentSessionScene(state => state.settingsOpen);
  const setSettingsOpen = usePersistentSessionScene(state => state.setSettingsOpen);
  const pasMenu = usePasContextMenu();
  React.useLayoutEffect(() => {
    if (savedPas?.settingsOpen !== undefined) setSettingsOpen(savedPas.settingsOpen);
  }, []);
  React.useEffect(() => {
    continuity?.setViewState(pasKey, { ...continuity.getViewState<object>(pasKey), settingsOpen });
  }, [continuity, pasKey, settingsOpen]);
  const openCard = React.useCallback((cardId: string) => {
    if (Platform.OS === 'web') cardOpenFocus.current = document.activeElement as HTMLElement | null; if (phone && onOpenPhoneCard) onOpenPhoneCard(cardId);
    else host.store.getState().selectCard(cardId);
  }, [host.store, onOpenPhoneCard, phone]);
  const [savingCharacter, setSavingCharacter] = useState(false);
  const appRef = React.useRef<View>(null);
  const mainRef = React.useRef<View>(null);
  const [app, setApp] = useState<PersistentSessionRect | null>(null);
  const [main, setMain] = useState<PersistentSessionRect | null>(null);
  const [composer, setComposer] = useState<{ anchor: LayoutRectangle; box: LayoutRectangle } | null>(null);
  const [keyboardOverlap, setKeyboardOverlap] = useState(0);
  const railBottom = Math.max(keyboardOverlap, insets.bottom, t.uiSpacing.xxl);
  const onKeyboardOverlapChange = React.useCallback((overlap: number) => {
    setKeyboardOverlap(current => current === overlap ? current : overlap);
  }, []);
  const [usageHeight, setUsageHeight] = useState(0);
  const compact = phone || (app?.height ?? Infinity) < FRAME.compactHeight;
  const baseHeaderHeight = compact ? FRAME.compactHeader : FRAME.header;
  const topBandInset = duoTopBand ? DUO_TOP_BAND_STATUS_CENTER_Y - baseHeaderHeight / 2 : 0;
  const headerHeight = baseHeaderHeight + topBandInset;
  const rightControlsHeight = duoSideBand ? 0 : duoTopBand ? RAIL_CAPSULE_WIDTH + t.uiSpacing.sm : t.hitTarget.min;
  const railTokens = { spacingXs: t.spacing.xs, uiSpacingXs: t.uiSpacing.xs, uiSpacingSm: t.uiSpacing.sm, hitTargetMin: t.hitTarget.min };
  const pasActions: PhoneRailAction[] = [
    ...(session?.node_id ? [{ id: 'usage', kind: 'status' as const, label: translate('persistent:usage.title'),
      menuLabel: showWeeklyUsage ? translate('app-shell:persistentSessionScreen.hideWeeklyUsage') : translate('app-shell:persistentSessionScreen.showWeeklyUsage'), icon: 'speedometer-outline' as const, selected: showWeeklyUsage,
      onPress: () => useSettingsStore.getState().setPersistentSessionShowWeeklyUsage(serverUrl, email, !showWeeklyUsage) }] : []),
    { id: 'tasks', kind: 'view', dot: hasUnreadTasks, selected: scene === 'cards', label: scene === 'cards' ? translate('app-shell:persistentSessionScreen.backToPersistentSessionChat') : translate('app-shell:persistentSessionScreen.viewCardList'), icon: 'list-outline',
      onPress: () => host.store.getState().toggleCards() },
  ];
  const railMenu: PhoneRailAction | null = railOverride?.length
    ? railMain.find(item => item.kind === 'menu') ?? null
    : { id: 'menu', kind: 'menu', label: translate('app-shell:persistentSessionScreen.persistentSessionMenu'), icon: 'ellipsis-horizontal', onPress: pasMenu.show,
      menuItems: pasMenu.items, menuTitle: pasMenu.title };
  const railLayout = duoRailLayout({ exit: railBack?.disabled ? null : railBack ?? { id: 'home', kind: 'exit', label: translate('app-shell:persistentSessionScreen.backToHome'), icon: 'home-outline', onPress: onHome },
    screen: railOverride?.length ? railMain.filter(item => item.kind !== 'menu' && item.kind !== 'rare') : pasActions,
    nav: [], rare: railOverride?.length ? railMain.filter(item => item.kind === 'rare') : [], menu: railMenu,
    length: windowHeight, statusReserve: duoTopBand ? DUO_TOP_BAND_RAIL_TOP : getDuoRailTopOffset(windowWidth, windowHeight),
    endReserve: Math.max(insets.bottom, t.uiSpacing.xxl), keyboardOverlap, tokens: railTokens });
  const screenRailTop = windowHeight - railBottom - railCapsuleLength(railLayout.screen.length, railLayout.compact, railTokens);
  const railColumnBottom = Math.max(0, (app?.height ?? windowHeight) - screenRailTop + t.uiSpacing.sm);
  const rightColumnOffset = duoTopBand ? DUO_RAIL_CENTER_FROM_END - RAIL_CAPSULE_WIDTH / 2 - t.uiSpacing.sm : t.foundation.pageInset - t.uiSpacing.sm;
  const portrait = app ? app.height > app.width : false;
  const widths = portrait ? FRAME.portrait : FRAME.landscape;
  const hasWeeklyUsage = Boolean(session?.node_id && showWeeklyUsage);
  const usageInColumn = !!app && !phone && hasWeeklyUsage
    && (duoSideBand || (!(Platform as { isPad?: boolean }).isPad
      && (app.width + widths.conversation) / 2 > app.width - t.foundation.pageInset - (widths.tasks - 2 * t.uiSpacing.sm)));
  const rightColumnVisible = scene === 'cards' || usageInColumn;
  const columnWidth = phone ? Math.max(0, (app?.width ?? 0) - t.foundation.pageInset * 2)
    : duoSideBand && rightColumnVisible ? FRAME.portrait.conversation : widths.conversation;
  const columnLeft = app
    ? resolvePersistentConversationLeft({
      appWidth: app.width,
      columnWidth,
      tasksWidth: widths.tasks,
      phone,
      cardsScene: rightColumnVisible,
      pageInset: t.foundation.pageInset,
      gap: t.spacing.md,
      cardPanelRightOffset: rightColumnOffset,
    })
    : 0;
  const usageSummary = useUsageSummary({ enabled: active && !phone && hasWeeklyUsage, nodeId: session?.node_id ?? null,
    selectedNodeId: selectedUsageNodeId, api });
  React.useEffect(() => {
    if (!session?.node_id || usageConfiguredNodeId === session.node_id) return;
    useSettingsStore.getState().setPersistentSessionWeeklyUsageNodeSelection(serverUrl, email,
      { configuredNodeId: session.node_id, selectedNodeId: null });
  }, [email, serverUrl, session?.node_id, usageConfiguredNodeId]);
  const measureApp = React.useCallback(() => appRef.current?.measureInWindow((left, top, width, height) => {
    if (width > 0 && height > 0) setApp({ left, top, width, height });
  }), []);
  const measureMain = React.useCallback(() => mainRef.current?.measureInWindow((left, top, width, height) => {
    if (width > 0 && height > 0) setMain({ left, top, width, height });
  }), []);
  React.useLayoutEffect(measureMain, [measureMain, columnLeft, columnWidth, headerHeight, app?.height]);
  const composerRoles = createSessionVisualRoles(t).chat.composer;
  const inputRowHeight = Math.max(composerRoles.contentMinHeight,
    t.chatFontSize.body * t.lineHeightRatio * fontScale + composerRoles.inputPaddingVertical * 2);
  const nextGeometry = app && main && composer ? calculatePersistentSessionLayout({
    app,
    header: { left: app.left, top: app.top, width: app.width, height: headerHeight },
    main,
    baselineBottom: main.top + main.height - keyboardOverlap - (composer.anchor.height - (composer.box.y + composer.box.height)),
    inputRowHeight, rowBottomGap: t.spacing.xs, pointerFine: false, showCharacter: display?.show_character === true,
    inlineComposerReserve: composer.anchor.height + keyboardOverlap, phoneConfigured: phone || compact,
    reportBubble: { widthScale: 1, minimumHeight: minimumReportBubbleHeight(t) },
  }) : null;
  const geometry = nextGeometry;
  const back = React.useCallback(() => {
    const state = host.store.getState();
    if (state.selectedCardId) {
      state.closeCard();
      return true;
    }
    if (state.scene === 'cards') {
      state.swipe('right');
      return true;
    }
    return false;
  }, [host.store]);
  React.useEffect(() => {
    if (!active) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', back);
    return () => sub.remove();
  }, [active, back]);
  const gestures = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_event, state) => Math.abs(state.dx) > t.hitTarget.min && Math.abs(state.dx) > Math.abs(state.dy),
    onPanResponderRelease: (_event, state) => host.store.getState().swipe(state.dx < 0 ? 'left' : 'right'),
  }), [host.store, t.hitTarget.min]);
  async function toggleCharacter() {
    if (!api || !session || savingCharacter) return;
    setSavingCharacter(true);
    try {
      const saved = await savePersistentSessionSettings(api, session.session_id, { show_character: !display?.show_character });
      useChatStore.getState().applyPersistentDisplaySettings(session.session_id, persistentChatDisplaySettings(saved));
    } catch { Alert.alert(translate('app-shell:persistentSessionScreen.couldntSaveCharacterVisibility'), translate('app-shell:persistentSessionScreen.tryAgain')); }
    finally { setSavingCharacter(false); }
  }
  const action = (icon: React.ComponentProps<typeof Ionicons>['name'], label: string, onPress: () => void, testID: string, selected?: boolean) =>
    <LiquidGlassButton iconOnly variant="plain" size="compact" accessibilityLabel={label}
      accessibilityState={selected === undefined ? undefined : { selected }} aria-pressed={selected}
      onPress={onPress} testID={testID} surfaceTestID={`${testID}-visual`}>
      <View><Ionicons name={icon} size={t.iconSize.navigation} color={selected ? t.colors.accent : t.colors.textPrimary} />{testID === 'persistent-session-tasks' && hasUnreadTasks ? <CardUnreadDot testID="persistent-tasks-unread" /> : null}</View>
    </LiquidGlassButton>;
  const weeklyUsage = <PersistentSessionWeeklyUsage node={usageSummary.node} gauges={usageSummary.gauges}
    loading={usageSummary.loading} loadState={usageSummary.loadState}
    evaluatedAtMs={usageSummary.evaluatedAtMs} onRetry={usageSummary.retry}
    onNextNode={() => {
      if (!session?.node_id) return;
      const nextNodeId = nextUsageSummaryNodeId(usageSummary.summary, usageSummary.node?.nodeId ?? null);
      if (!nextNodeId) return;
      useSettingsStore.getState().setPersistentSessionWeeklyUsageNodeSelection(serverUrl, email,
        { configuredNodeId: session.node_id, selectedNodeId: nextNodeId });
    }} />;
  const taskListContentInset = duoTopBand
    ? { top: usageInColumn ? 0 : rightControlsHeight, bottom: railColumnBottom }
    : undefined;
  const taskList = <PersistentSessionTaskList api={api} list={host.cardDesk} unreadIds={unread.unreadIds} visible={active && scene === 'cards' && !selectedCardId}
    onOpenCard={cardId => { unread.markSeen(cardId); openCard(cardId); }}
    contentInset={taskListContentInset} />;
  const renderRailAction = (item: PhoneRailAction) => {
    const testID = railOverride?.length ? `duo-rail-action-${item.id}` : `persistent-session-duo-${item.id}`;
    return <RailCapsuleItem key={item.id} testID={testID} label={item.label} selected={item.selected}
      badgeCount={item.badgeCount} dot={item.id === 'tasks' ? false : item.dot} disabled={item.disabled} onPress={item.onPress}>
      {color => <View><Ionicons name={item.icon} size={t.iconSize.standard} color={color} />{item.id === 'tasks' && hasUnreadTasks ? <CardUnreadDot testID="persistent-duo-tasks-unread" /> : null}</View>}
    </RailCapsuleItem>;
  };
  return <SafeAreaView testID="persistent-session-safe-area" edges={phone
    ? duoSideBand ? ['top', 'left'] : railMode ? ['top', 'bottom', 'left'] : ['top', 'left', 'right']
    : duoTopBand ? ['left', 'right'] : ['top', 'left', 'right']}
    style={{ flex: 1, backgroundColor: t.persistentSession.paper }}>
    {/* Keep native z-index stacking inside PAS so overlays cannot cover the Duo rail. */}
    <View ref={appRef} testID="persistent-session-screen" style={{ flex: 1, isolation: 'isolate' }} onLayout={measureApp} {...(phone ? gestures.panHandlers : {})}>
      <View style={StyleSheet.absoluteFill} aria-hidden={!phone && !!selectedCardId} accessibilityElementsHidden={!phone && !!selectedCardId} importantForAccessibility={!phone && !!selectedCardId ? 'no-hide-descendants' : 'auto'}><View testID="persistent-session-header" style={{ height: headerHeight, flexDirection: 'row', alignItems: 'center',
        paddingTop: topBandInset,
        paddingLeft: t.foundation.pageInset, paddingRight: duoTopBand ? DUO_TOP_BAND_STATUS_RESERVE : t.foundation.pageInset - (t.hitTarget.min - t.foundation.iconFrame.compact) / 2,
        gap: t.uiSpacing.sm }}>
        {phone
          ? <Text numberOfLines={1} style={{ flex: 1, ...t.foundation.typography.navigation, color: t.colors.textPrimary }}>{session?.agent_name ?? ''}</Text>
          : <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: t.spacing.lg }}>
            <Text style={{ ...t.foundation.typography.navigation, color: t.colors.textPrimary }}>{translate('sessions:productName')}</Text>
            <Text numberOfLines={1} style={{ flex: 1, ...t.foundation.typography.body, color: t.colors.textMuted }}>{session?.agent_name ?? ''}</Text>
          </View>}
        {!duoSideBand && !duoTopBand ? <>
          {!phone ? action('home-outline', translate('app-shell:persistentSessionScreen.backToHome'), onHome, 'persistent-session-home') : null}
          {!phone && hasMultiplePas ? action('swap-horizontal-outline', translate('app-shell:persistentSessionScreen.chooseAPersistentSession'), () => void host.requestEntry(() => {}, false, true), 'persistent-session-switch') : null}
          {action(t.mode === 'light' ? 'moon-outline' : 'sunny-outline', translate('app-shell:persistentSessionScreen.switchAppearance'), () => void handleAppearanceChange(t.mode === 'light' ? 'dark' : 'light'), 'persistent-session-appearance')}
          {!phone && session?.node_id ? action('speedometer-outline', translate('persistent:usage.title'), () => {
            useSettingsStore.getState().setPersistentSessionShowWeeklyUsage(serverUrl, email, !showWeeklyUsage);
          }, 'persistent-session-weekly-usage-toggle', showWeeklyUsage) : null}
          {action('options-outline', translate('app-shell:persistentSessionScreen.persistentSessionSettings'), () => setSettingsOpen(true), 'persistent-session-settings')}
          {phone ? action('list-outline', scene === 'cards' ? translate('app-shell:persistentSessionScreen.backToPersistentSessionChat') : translate('app-shell:persistentSessionScreen.viewCardList'), () => host.store.getState().toggleScene(), 'persistent-session-tasks') : null}
        </> : null}
      </View>
      {!phone && hasWeeklyUsage && !usageInColumn && app && geometry ? <View testID="persistent-session-weekly-usage-seat" onLayout={event => {
        const height = event.nativeEvent.layout.height;
        setUsageHeight(current => current === height ? current : height);
      }} style={{ position: 'absolute', right: t.foundation.pageInset, width: widths.tasks - 2 * t.uiSpacing.sm,
        bottom: app.height - geometry.lineY }}>
        {weeklyUsage}
      </View> : null}
      <View ref={mainRef} testID="persistent-session-conversation" pointerEvents={phoneCardsScene ? 'none' : 'auto'}
        accessibilityElementsHidden={phoneCardsScene} importantForAccessibility={phoneCardsScene ? 'no-hide-descendants' : 'auto'}
        style={{ position: 'absolute', top: headerHeight, bottom: 0, left: columnLeft, width: columnWidth,
          opacity: hidePhoneConversation ? 0 : 1 }} onLayout={measureMain}>
        <NoticeInputLinesProvider><ChatBody sessionId={session?.session_id} hideCardStatusTimelineRows presentation="manuscript" showSessionAuxiliary={false}
          onOpenReportCard={openCard}
          inputComposerRef={inputComposerRef}
          active={chatActive} minimumBottomPadding={bottomSafeAreaInset}
          onKeyboardOverlapChange={onKeyboardOverlapChange}
          onComposerLayout={(anchor: LayoutRectangle, box: LayoutRectangle) => {
            if (anchor.width > 0 && anchor.height > 0 && box.width > 0 && box.height > 0) setComposer({ anchor, box });
          }} /></NoticeInputLinesProvider>
      </View>
      {geometry ? <View testID="persistent-session-baseline" pointerEvents="none" style={{ position: 'absolute',
        left: columnLeft - geometry.lineLeftReach, top: geometry.lineY,
        width: columnWidth + geometry.lineLeftReach, height: StyleSheet.hairlineWidth, backgroundColor: t.persistentSession.line }} /> : null}
      {!phone && geometry?.body ? <View testID="persistent-session-character-seat" pointerEvents="none" style={{ position: 'absolute',
        left: geometry.body.left, top: geometry.body.top, width: geometry.body.width, height: geometry.body.height }}>
        <SwayCharacter key={characterSource ? remoteImageSourceKey(characterSource) : 'empty'} source={characterSource}
          width={geometry.body.width} height={geometry.body.height} shown motionEnabled={display?.animate_character === true}
          active={active && !settingsOpen} />
      </View> : null}
      {!phone && !duoSideBand && !duoTopBand && geometry?.reportBubble ? <View
        testID="persistent-session-report-bubble-seat" style={{ position: 'absolute',
          left: geometry.reportBubble.left, bottom: (app?.height ?? 0) - geometry.reportBubble.bottom,
          width: geometry.reportBubble.width, maxHeight: geometry.reportBubble.maxHeight }}>
        <PersistentCardNotice cards={host.cardDesk.cards} unreadIds={host.cardDesk.unreadIds}
          onOpenCard={id => { if (Platform.OS === 'web') cardOpenFocus.current = document.activeElement as HTMLElement | null; host.store.getState().openNoticeCard(id); }} />
        <View testID="report-tail" pointerEvents="none" style={{ position: 'absolute',
          left: geometry.reportBubble.tailLeft - t.uiSpacing.lg / 2, bottom: -t.uiSpacing.lg / 2,
          width: t.uiSpacing.lg, height: t.uiSpacing.lg, backgroundColor: t.persistentSession.panel,
          borderRightWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: t.persistentSession.line,
          transform: [{ skewX: geometry.reportBubble.tailDirection === 'left' ? '-45deg' : '45deg' }, { rotate: '45deg' }] }} />
      </View> : null}
      {!phone && geometry?.toggle ? <View testID="persistent-session-character-toggle-seat" style={{ position: 'absolute',
        left: geometry.toggle.left + (geometry.toggle.width - t.hitTarget.min) / 2,
        top: geometry.toggle.top + (geometry.toggle.height - t.hitTarget.min) / 2 }}>
        <LiquidGlassButton iconOnly size="compact" variant="plain" disabled={savingCharacter} testID="persistent-session-character-toggle"
          accessibilityLabel={display?.show_character ? translate('persistent:session.hideCharacter') : translate('persistent:session.showCharacter')}
          onPress={() => void toggleCharacter()}>
          <MaterialCommunityIcons
            testID="persistent-session-character-toggle-icon"
            name={display?.show_character ? 'account-off-outline' : 'account-outline'}
            size={t.iconSize.navigation} color={display?.show_character ? t.colors.textPrimary : t.colors.textMuted} />
        </LiquidGlassButton>
      </View> : null}
      {!phone && !duoSideBand && !duoTopBand ? <View style={{ position: 'absolute', top: headerHeight, right: t.foundation.pageInset - (t.hitTarget.min - t.foundation.iconFrame.compact) / 2 }}>
        {action('list-outline', scene === 'cards' ? translate('app-shell:persistentSessionScreen.backToPersistentSessionChat') : translate('app-shell:persistentSessionScreen.viewCardList'), () => host.store.getState().toggleScene(), 'persistent-session-tasks')}
      </View> : null}
      {usageInColumn ? <View testID="persistent-session-usage-column" style={{ position: 'absolute',
        top: headerHeight + rightControlsHeight,
        bottom: duoTopBand ? 0 : Math.max(insets.bottom, keyboardOverlap), right: rightColumnOffset,
        width: widths.tasks, paddingHorizontal: t.uiSpacing.sm, gap: t.spacing.xl }}>
        {weeklyUsage}
        {scene === 'cards' ? <View testID="persistent-session-card-panel" style={{ flex: 1, minHeight: 0 }}>
          {taskList}
        </View> : null}
      </View> : null}
      {scene === 'cards' && !usageInColumn ? <View testID="persistent-session-card-panel" style={{ position: 'absolute',
        top: phone || duoSideBand || duoTopBand ? headerHeight : headerHeight + rightControlsHeight,
        ...(phone ? { bottom: 0 } : { maxHeight: duoTopBand ? Math.max(0, (app?.height ?? windowHeight) - headerHeight)
          : !phone && hasWeeklyUsage && geometry
          ? Math.max(0, geometry.lineY - usageHeight - t.spacing.xl - (headerHeight + rightControlsHeight))
          : Math.max(0, (portrait && geometry ? geometry.lineY : app?.height ?? 0) - headerHeight - rightControlsHeight - t.uiSpacing.md) }),
        right: phone ? 0 : rightColumnOffset,
        width: phone ? '100%' : widths.tasks,
        backgroundColor: t.persistentSession.paper,
        borderRadius: phone ? 0 : t.foundation.radius.root,
        borderWidth: 0, borderColor: t.persistentSession.line,
        paddingHorizontal: phone ? t.foundation.pageInset : t.uiSpacing.sm,
        paddingTop: phone ? t.uiSpacing.md : 0, paddingBottom: phone || duoTopBand ? 0 : bottomSafeAreaInset }}>
        {taskList}
      </View> : null}
      {scene !== 'cards' ? <View style={{ display: 'none' }}>{taskList}</View> : null}</View>
      <PersistentSessionCardOverlay api={api} cardId={selectedCardId}
        sessionId={session?.session_id} cardDesk={host.cardDesk} returnFocus={cardOpenFocus} onSelectCard={id => host.store.getState().openCardOverlay(id)} bottomSafeAreaInset={bottomSafeAreaInset}
        sheetTop={duoTopBand ? headerHeight : 0} railBand={duoTopBand} onClose={() => host.store.getState().closeCard()} />
      {settingsOpen && session ? <SettingsModal visible category="persistent"
        initialPersistentDestination={{ kind: 'editor', sessionId: session.session_id }}
        onClose={() => setSettingsOpen(false)} /> : null}
    </View>
    {active && !phone && (duoSideBand || duoTopBand) && railLayout.exit ? <View style={{ position: 'absolute',
      top: duoTopBand ? DUO_TOP_BAND_RAIL_TOP : getDuoRailTopOffset(windowWidth, windowHeight),
      right: duoTopBand ? DUO_RAIL_CENTER_FROM_END - RAIL_CAPSULE_WIDTH / 2 : (insets.right - RAIL_CAPSULE_WIDTH + DUO_RAIL_END_INSET) / 2 }}>
      <RailCapsule testID="duo-rail-back-capsule" compact={railLayout.compact}>{renderRailAction(railLayout.exit)}</RailCapsule>
    </View> : null}
    {active && !phone && (duoSideBand || duoTopBand) && railLayout.screen.length ? <View testID="persistent-session-duo-band" style={{
      position: 'absolute', bottom: railBottom, alignItems: 'center',
      ...(duoTopBand ? { right: DUO_RAIL_CENTER_FROM_END - RAIL_CAPSULE_WIDTH / 2 }
        : { right: 0, width: insets.right, paddingRight: DUO_RAIL_END_INSET }) }}>
      <RailCapsule testID="persistent-session-duo-capsule" compact={railLayout.compact}>
        {railLayout.screen.map(renderRailAction)}
      </RailCapsule>
    </View> : null}
  </SafeAreaView>;
}
