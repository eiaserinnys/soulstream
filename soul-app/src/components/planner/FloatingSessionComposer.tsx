import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Keyboard, Platform, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useTokens } from '../../theme';
import { GlassButton } from '../GlassSurface';
import { useUIStore } from '../../store/uiStore';
import { TodayCardComposer } from './TodayCardComposer';
import type { ApiClient } from '../../api/client';

/** Hosts choose placement; the existing composer owns every visual and action. */
export function FloatingSessionComposer({ api, style, composerStyle, triggerStyle, onCoveredHeightChange, onSessionCreated }: {
  api: ApiClient | null;
  style?: StyleProp<ViewStyle>;
  composerStyle?: StyleProp<ViewStyle>;
  triggerStyle?: StyleProp<ViewStyle>;
  onCoveredHeightChange(height: number): void;
  onSessionCreated?(sessionId: string): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const [expanded, setExpanded] = useState(false);
  const [opened, setOpened] = useState(false);
  const collapse = () => { if (Platform.OS === 'ios') Keyboard.dismiss(); setExpanded(false); };
  useEffect(() => () => onCoveredHeightChange(0), [onCoveredHeightChange]);
  return <View testID="home-session-composer-dock" pointerEvents="box-none" style={style}
    onLayout={event => { onCoveredHeightChange(event.nativeEvent.layout.height + t.uiSpacing.md); }}>
    {opened || Platform.OS !== 'ios' ? <View testID="home-session-composer-panel" style={[composerStyle, Platform.OS === 'ios' && !expanded ? { display: 'none' } : null]}>
      <TodayCardComposer api={api} autoFocus={Platform.OS === 'ios' && expanded} onCollapse={Platform.OS === 'ios' ? collapse : undefined}
        onCreated={sessionId => { collapse(); if (onSessionCreated) onSessionCreated(sessionId); else useUIStore.getState().openSessionAtEvent(sessionId); }} />
    </View> : null}
    {Platform.OS === 'ios' && !expanded ? <View testID="home-session-composer-trigger-slot" pointerEvents="box-none" style={[{ alignItems: 'flex-end' }, triggerStyle]}>
        <GlassButton testID="home-session-composer-trigger" surfaceTestID="home-session-composer-trigger-surface"
          accessibilityLabel={translate('app-planner:composer.newChat')} variant="primary" borderRadius={t.foundation.radius.capsule}
          contentStyle={{ paddingHorizontal: t.uiSpacing.lg, gap: t.uiSpacing.xs }} onPress={() => { setOpened(true); setExpanded(true); }}>
          {({ contentColor }) => (<>
            <Ionicons name="add" size={t.iconSize.standard} color={contentColor} />
            <Text style={{ ...t.foundation.typography.body, fontWeight: '600', color: contentColor }}>{translate('app-planner:composer.newChat')}</Text>
          </>)}
        </GlassButton>
      </View> : null}
  </View>;
}
