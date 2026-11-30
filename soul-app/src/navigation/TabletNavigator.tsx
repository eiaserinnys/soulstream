import { useTranslation } from 'react-i18next';
import React, { useEffect, useMemo } from 'react';
import { createNativeStackNavigator, type NativeStackScreenProps } from '@react-navigation/native-stack';
import { useIsFocused } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StyleSheet, TouchableWithoutFeedback, View, useWindowDimensions } from 'react-native';
import { createApiClient } from '../api/client';
import { SplitLayout } from '../components/split/SplitLayout';
import { CardDetailContent } from '../components/planner/CardDetailSheet';
import { MarkdownDocumentContent } from '../components/planner/MarkdownDocumentContent';
import { openPlannerSessionWorkspace } from '../lib/planner-folder-workspace';
import { PersistentSessionScreen } from '../screens/PersistentSessionScreen';
import { useSettingsStore } from '../store/settingsStore';
import { usePersistentSessionHost } from './PersistentSessionContext';
import { AppGlassCard } from '../components/AppGlassCard';
import { FOLDER_WORKSPACE_BACKDROP_COLOR, getCardDetailPaneWidth, getFolderWorkspaceOverlayWidth } from '../lib/folder-workspace-layout';
import { createSurfaceRoles, useTokens } from '../theme';
import { useDuoSideBand, useDuoTopBand } from './duoSideBand';
import { DuoRailOverride } from '../components/navigation/DuoRailOverride';

export type TabletStackParamList = {
  Main: undefined;
  PersistentSession: undefined;
  CardDetail: { cardId: string };
  MarkdownDocument: { documentId: string };
};
const Stack = createNativeStackNavigator<TabletStackParamList>();

const RestoredTabletContext = React.createContext(false);

function TabletMain({ navigation }: NativeStackScreenProps<TabletStackParamList, 'Main'>) {
  const restored = React.useContext(RestoredTabletContext);
  const host = usePersistentSessionHost();
  useEffect(() => {
    // 좁은 iPad 창에서 돌아와도 Main을 먼저 마운트해 기존 스트림을 유지한다.
    if (!restored && host.store.getState().visible) navigation.navigate('PersistentSession');
  }, [host.store, navigation, restored]);
  return <SplitLayout />;
}

function TabletPersistentSession({ navigation }: NativeStackScreenProps<TabletStackParamList, 'PersistentSession'>) {
  const host = usePersistentSessionHost();
  return <PersistentSessionScreen active={useIsFocused()}
    onHome={() => { host.store.getState().leave(); navigation.goBack(); }} />;
}

function TabletCardDetail({ route, navigation }: NativeStackScreenProps<TabletStackParamList, 'CardDetail'>) {
  const { t: translate } = useTranslation();
  const visible = useIsFocused();
  const host = usePersistentSessionHost();
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const api = useMemo(() => serverUrl ? createApiClient(serverUrl) : null, [serverUrl]);
  return <TabletDetailScreenFrame navigation={navigation} testID="persistent-tablet-card-sheet" accessibilityLabel={translate('app-shell:tabletNavigator.closeCardDetails')}>
    <CardDetailContent inline visible={visible} api={api} cardId={route.params.cardId} onClose={() => navigation.goBack()}
      onOpenSession={sessionId => { host.store.getState().leave(); navigation.popTo('Main'); void openPlannerSessionWorkspace(sessionId); }} />
  </TabletDetailScreenFrame>;
}

export function TabletMarkdownDocument({ route, navigation }: NativeStackScreenProps<TabletStackParamList, 'MarkdownDocument'>) {
  const { t: translate } = useTranslation();
  const visible = useIsFocused();
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const api = useMemo(() => serverUrl ? createApiClient(serverUrl) : null, [serverUrl]);
  return <TabletDetailScreenFrame navigation={navigation} testID="persistent-tablet-document-sheet" accessibilityLabel={translate('cards:closeDocument')} fullWidthOnDuo>
    <MarkdownDocumentContent visible={visible} api={api} documentId={route.params.documentId}
      onClose={() => navigation.goBack()} />
  </TabletDetailScreenFrame>;
}

function TabletDetailScreenFrame({ navigation, testID, accessibilityLabel, fullWidthOnDuo = false, children }: {
  navigation: { goBack(): void };
  testID: string;
  accessibilityLabel: string;
  fullWidthOnDuo?: boolean;
  children: React.ReactNode;
}) {
  const t = useTokens();
  const duo = useDuoSideBand();
  const duoTopBand = useDuoTopBand();
  const duoBand = duo || duoTopBand;
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const safeWidth = Math.max(0, width - insets.left - insets.right);
  const outerInset = t.tabletShell.outerInset;
  const sheetWidth = fullWidthOnDuo && duoBand
    ? Math.max(0, safeWidth - outerInset * 2)
    : getCardDetailPaneWidth(getFolderWorkspaceOverlayWidth(safeWidth));
  return <View style={{ flex: 1, display: focused ? 'flex' : 'none' }}>
    <TouchableWithoutFeedback onPress={() => navigation.goBack()} accessibilityLabel={accessibilityLabel}>
      <View style={[StyleSheet.absoluteFill, { backgroundColor: FOLDER_WORKSPACE_BACKDROP_COLOR }]} />
    </TouchableWithoutFeedback>
    <View style={{
      position: 'absolute',
      top: insets.top + outerInset,
      right: insets.right + outerInset,
      bottom: outerInset,
      width: sheetWidth,
    }}>
      <AppGlassCard role="glassSoft" testID={testID} style={{ flex: 1, borderRadius: t.foundation.radius.root }}>
        <View style={{ flex: 1, backgroundColor: createSurfaceRoles(t).glassCard.tokenStyle.backgroundColor }}>
          {children}
        </View>
      </AppGlassCard>
    </View>
    {duo && focused ? <DuoRailOverride /> : null}
  </View>;
}

export function TabletNavigator({ restored = false }: { restored?: boolean } = {}) {
  const t = useTokens();
  return <RestoredTabletContext.Provider value={restored}><Stack.Navigator initialRouteName="Main" screenOptions={{ headerShown: false, contentStyle: createSurfaceRoles(t).canvas.tokenStyle }}>
    <Stack.Screen name="Main" component={TabletMain} />
    <Stack.Screen name="PersistentSession" component={TabletPersistentSession} />
    <Stack.Screen name="CardDetail" component={TabletCardDetail} options={{ presentation: 'transparentModal' }} />
    <Stack.Screen name="MarkdownDocument" component={TabletMarkdownDocument} options={{ presentation: 'transparentModal' }} />
  </Stack.Navigator></RestoredTabletContext.Provider>;
}
