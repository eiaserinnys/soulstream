import React, { useEffect } from 'react';
import { DefaultTheme, NavigationContainer, createNavigationContainerRef } from '@react-navigation/native';
import { PersistentSessionProvider, usePersistentSessionHost } from '../navigation/PersistentSessionContext';
import { PersistentSessionStartup } from '../navigation/PersistentSessionStartup';
import { TabletNavigator } from '../navigation/TabletNavigator';
import { TabNavigator } from '../navigation/TabNavigator';
import { useDeviceType, useTokens } from '../theme';
import { useSessionStore } from '../store/sessionStore';
import { dialogueImageUrl } from './dialogue-fixtures';

const navigation = createNavigationContainerRef<any>();
function EntryDriver({ ready, phone }: { ready: boolean; phone: boolean }) {
  const host = usePersistentSessionHost();
  useEffect(() => {
    if (!ready || !['screen', 'report', 'usage'].includes(new URLSearchParams(window.location.search).get('sample') ?? '')) return;
    if (new URLSearchParams(window.location.search).get('sample') === 'screen') {
      const id = 'public-pas-assignee';
      useSessionStore.setState(state => ({ sessions: { ...state.sessions, [id]: { agentSessionId: id, nodeId: 'public-node',
        agentId: 'public-agent', agentName: '로젤린', displayName: '로젤린', agentPortraitUrl: dialogueImageUrl(), status: 'idle',
        createdAt: '2026-10-06T01:00:00Z', updatedAt: '2026-10-06T01:00:00Z' } } }));
    }
    void host.requestEntry(() => { navigation.navigate(phone ? 'PersistentTab' : 'PersistentSession'); }, true);
  }, [ready, phone]);
  return null;
}

function CardOverlayEntryDriver({ ready, phone }: { ready: boolean; phone: boolean }) {
  const host = usePersistentSessionHost();
  useEffect(() => {
    const sample = new URLSearchParams(window.location.search).get('sample');
    if (!ready || (sample !== 'card-overlay' && sample !== 'pas' && sample !== 'desk')) return;
    host.store.getState().open({ session_id: 'review-pas-1', display_name: '영구 관제 세션', node_id: 'public-node',
      folder_id: null, agent_id: 'public-agent', agent_name: '로젤린', persistent: true, settings: {},
      runtime: { current_model: { model_preset: null, reasoning_effort: null, model: null }, pending: null } } as any);
    host.store.getState().toggleScene();
    navigation.navigate(phone ? 'PersistentTab' : 'PersistentSession');
  }, [ready, phone, host.store]);
  return null;
}

/** 실제 틀과 실제 iPad 스택. fixture는 Metro의 API 경계에서만 주입한다. */
export function ReviewPersistentFullscreen() {
  const t = useTokens();
  const phone = useDeviceType() === 'phone';
  const [ready, setReady] = React.useState(false);
  const sample = new URLSearchParams(window.location.search).get('sample');
  return <PersistentSessionProvider>
    <NavigationContainer ref={navigation} theme={{ ...DefaultTheme, colors: { ...DefaultTheme.colors, background: t.colors.background } }}
      onReady={() => setReady(true)}>
      {phone ? <TabNavigator /> : <TabletNavigator />}
    </NavigationContainer>
    {sample === 'card-overlay' || sample === 'pas' || sample === 'desk' ? <CardOverlayEntryDriver ready={ready} phone={phone} />
      : sample !== 'screen' && sample !== 'report' && sample !== 'usage'
        ? <PersistentSessionStartup ready={ready} sessionIntent={false} onOpen={() => { navigation.navigate(phone ? 'PersistentTab' : 'PersistentSession'); }} />
        : <EntryDriver ready={ready} phone={phone} />}
  </PersistentSessionProvider>;
}
