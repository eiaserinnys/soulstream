import { AdaptiveNavigationHost } from '../navigation/AdaptiveNavigationHost';
import { LayoutContinuityProvider } from '../navigation/LayoutContinuityContext';
import { useEffect, useRef, useState } from 'react';
import { Platform, ScrollView, Text, View, type AlertButton } from 'react-native';
import { PersistentSessionProvider } from '../navigation/PersistentSessionContext';
import { ContentLinkProvider } from '../navigation/ContentLinkProvider';
import { useDeviceType, useTokens } from '../theme';
import { AppModalSurface } from '../components/AppModalSurface';
import { GroupedGlassRow, GroupedGlassSheet } from '../components/planner/GroupedGlassSheet';
import { ENTRY_SHELL_ALERT_EVENT, installEntryShellPublicHarness, type EntryShellAlertRequest } from './fixture-client';

export function EntryShellAlertHarness() {
  const t = useTokens();
  const text = { color: t.colors.textPrimary };
  const [request, setRequest] = useState<EntryShellAlertRequest | null>(null);
  const selectedButton = useRef<AlertButton | undefined>(undefined);
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const removeHarness = installEntryShellPublicHarness();
    const receive = (event: Event) => setRequest((event as CustomEvent<EntryShellAlertRequest>).detail);
    window.addEventListener(ENTRY_SHELL_ALERT_EVENT, receive);
    return () => {
      window.removeEventListener(ENTRY_SHELL_ALERT_EVENT, receive);
      removeHarness();
    };
  }, []);
  return <AppModalSurface visible={request !== null} modalId="modal_card_assignment" variant="compact"
    onRequestClose={() => { selectedButton.current = undefined; setRequest(null); }}
    onDismiss={() => {
      const button = selectedButton.current;
      selectedButton.current = undefined;
      button?.onPress?.();
    }}>
    <ScrollView testID="entry-shell-os-alert-harness" contentContainerStyle={{ padding: t.cardLayout.padding, gap: t.uiSpacing.sm }}>
      <Text style={[t.foundation.typography.section, text]}>공개 검수용 시스템 메뉴 대체</Text>
      {request?.title ? <Text style={[t.foundation.typography.body, text]}>{request.title}</Text> : null}
      {request?.message ? <Text style={[t.foundation.typography.body, text]}>{request.message}</Text> : null}
      <GroupedGlassSheet>
        {(request?.buttons ?? []).map((button, index) => <GroupedGlassRow key={`${button.text ?? '취소'}-${index}`} compact
          style={{ paddingHorizontal: t.uiSpacing.md }} testID={`entry-shell-os-menu-${index}`} accessibilityLabel={button.text ?? '취소'} onPress={() => {
            selectedButton.current = button;
            setRequest(null);
          }}>
          <Text style={[t.foundation.typography.body, text, { flexShrink: 1 }]}>{button.text ?? '취소'}</Text>
        </GroupedGlassRow>)}
      </GroupedGlassSheet>
    </ScrollView>
  </AppModalSurface>;
}

export function ReviewEntryShell() {
  const device = useDeviceType();
  return <View style={{ flex: 1 }}><PersistentSessionProvider><LayoutContinuityProvider>
    <ContentLinkProvider><AdaptiveNavigationHost device={device} /></ContentLinkProvider>
  </LayoutContinuityProvider></PersistentSessionProvider>
    <EntryShellAlertHarness />
  </View>;
}
