import { useTranslation } from 'react-i18next';
import React, { createContext, useContext, useMemo, useRef, useState } from 'react';
import { ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { useStore, type StoreApi } from 'zustand';
import { createApiClient } from '../api/client';
import type { PersistentSessionCreateDefaults, PersistentSessionResource } from '../api/persistentSessionEndpoints';
import { decodeAuthJwt } from '../auth/jwt-payload';
import { AppModalSurface } from '../components/AppModalSurface';
import { LiquidGlassButton } from '../components/LiquidGlassButton';
import { GroupedGlassRow, GroupedGlassSheet } from '../components/planner/GroupedGlassSheet';
import { resolveSessionCardAvatar } from '../components/sessionCardDisplay';
import { resolvePersistentSessionEntry } from '../lib/persistent-session-entry';
import { SettingsScreen } from '../screens/SettingsScreen';
import { useAuthStore } from '../store/authStore';
import { useAgentPortraitResolver } from '../store/agentPortraitStore';
import { resolveRemoteImageSource } from '../lib/remote-image';
import { RemoteImage } from '../components/RemoteImage';
import { createPersistentSessionScene, type PersistentSessionScene } from '../store/persistentSessionScene';
import { useSettingsStore } from '../store/settingsStore';
import { useSessionStore } from '../store/sessionStore';
import { useTokens } from '../theme';
import { capsuleRadius } from '../theme/tokens';
import { useAppNoticeStore } from '../store/appNoticeStore';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DarkTheme, DefaultTheme, ThemeProvider } from '@react-navigation/native';
import { useDuoSideBand } from './duoSideBand';
import { useCardList } from '../hooks/useCardList';
import { useCardUnread } from '../hooks/useCardUnread';
import { groupCardDesk } from '../components/cardDesk/cardDeskGroups';
import { DuoRailOverride } from '../components/navigation/DuoRailOverride';

interface PersistentSessionHost {
  store: StoreApi<PersistentSessionScene>;
  cardDesk: ReturnType<typeof useCardList> & ReturnType<typeof useCardUnread>;
  setCardDeskVisibility(token: symbol, visible: boolean): void;
  portrait: Pick<PersistentSessionResource, 'session_id' | 'node_id' | 'agent_id' | 'agent_name'> | null;
  loading: boolean;
  requestEntry(onOpen: () => void, startup?: boolean, choose?: boolean): Promise<void>;
  initialize(onOpen: () => void, openOnStart: boolean): Promise<void>;
}
const Context = createContext<PersistentSessionHost | null>(null);

export function PersistentSessionProvider({ children, sessionIntent = false, onLeaveReady, onReportOpenReady }: {
  children: React.ReactNode; sessionIntent?: boolean; onLeaveReady?: (leave: (() => void) | null) => void;
  onReportOpenReady?: (open: ((sessionId: string, entryKey: string, onOpen: () => void) => void) | null) => void;
}) {
  const { t: translate } = useTranslation();
  const [store] = useState(createPersistentSessionScene);
  const t = useTokens();
  const duo = useDuoSideBand();
  const insets = useSafeAreaInsets();
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const jwt = useAuthStore(state => state.jwt);
  const email = decodeAuthJwt(jwt)?.email;
  const api = useMemo(() => serverUrl ? createApiClient(serverUrl) : null, [serverUrl, jwt]);
  const [sessions, setSessions] = useState<PersistentSessionResource[]>([]);
  const [defaults, setDefaults] = useState<PersistentSessionCreateDefaults | null>(null);
  const [sheet, setSheet] = useState<'choose' | 'error' | 'add' | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const destination = useRef<() => void>(() => undefined);
  const pending = useRef<'manual' | 'choose' | 'startup' | null>(null);
  const lastMode = useRef<'manual' | 'choose' | 'startup' | null>(null);
  const intent = useRef(sessionIntent);
  intent.current = sessionIntent;
  React.useEffect(() => { if (sessionIntent) setSheet(null); }, [sessionIntent]);
  React.useLayoutEffect(() => {
    onLeaveReady?.(() => { store.getState().leave(); setSheet(null); pending.current = null; });
    return () => onLeaveReady?.(null);
  }, [store, onLeaveReady]);
  const last = useSettingsStore(state => state.getPersistentSessionDevicePreference(serverUrl, email).lastSessionId);
  const activeSession = useStore(store, state => state.session);
  const selectedCardId = useStore(store, state => state.selectedCardId);
  const visibleDesks = useRef(new Set<symbol>());
  const [deskVisible, setDeskVisible] = useState(false);
  const setCardDeskVisibility = React.useCallback((token: symbol, visible: boolean) => {
    if (visible) visibleDesks.current.add(token); else visibleDesks.current.delete(token);
    setDeskVisible(visibleDesks.current.size > 0);
  }, []);
  const cardList = useCardList(api, undefined, !!activeSession && deskVisible, { includeRecentDone: true });
  const deskCards = useMemo(() => groupCardDesk(cardList.cards).flatMap(group => group.cards), [cardList.cards]);
  const unread = useCardUnread(serverUrl, email, deskCards, selectedCardId);
  const cardDesk = { ...cardList, ...unread, cards: deskCards };
  const activeOrLastId = activeSession?.session_id ?? last;
  const portrait = sessions.find(session => session.session_id === activeOrLastId) ?? activeSession ?? sessions[0]
    ?? (defaults ? { session_id: '', node_id: defaults.node_id, agent_id: defaults.preferred_agent_id, agent_name: null } : null);

  function open(session: PersistentSessionResource) {
    store.getState().open(session);
    useSettingsStore.getState().setPersistentSessionLastSessionId(serverUrl, email, session.session_id);
    setSheet(null);
    destination.current();
  }
  async function readEntry(onOpen: () => void, mode: 'manual' | 'choose' | 'startup' | 'portrait',
    options?: { preferredSessionId?: string; reportKey?: string }) {
    if (mode !== 'portrait') {
      if (pending.current) return;
      destination.current = onOpen;
      pending.current = mode;
      setError(null);
      setLoading(true);
    }
    try {
      if (!api) throw new Error(translate('app-shell:persistentSessionContext.connectToAServer'));
      const reportState = useSessionStore.getState();
      const result = await api.listPersistentSessions();
      for (const session of result.sessions) {
        if (session.persistent_report === undefined) continue;
        useSessionStore.getState().applyPersistentReport(session.session_id, session.persistent_report,
          { snapshot: reportState.persistentReportsBySession[session.session_id], generation: reportState.scopeGeneration });
      }
      setSessions(result.sessions);
      store.getState().setSessions(result.sessions);
      setDefaults(result.create_defaults);
      if (mode === 'portrait') return;
      if (pending.current !== mode) return;
      if (mode === 'startup' && intent.current) { setSheet(null); return; }
      const preferredId = options?.preferredSessionId ?? (mode === 'startup' ? last : (store.getState().session?.session_id ?? last));
      const entry = resolvePersistentSessionEntry(result.sessions, preferredId, mode === 'startup', mode === 'choose');
      if (entry.kind === 'open') {
        open(entry.session);
        if (entry.session.session_id === options?.preferredSessionId && options.reportKey) store.getState().focusReport(options.reportKey);
      }
      else setSheet(entry.kind === 'home' ? null : entry.kind);
    } catch {
      if (mode === 'startup') {
        setSheet(null);
        if (!intent.current) useAppNoticeStore.getState().showNotice({ tone: 'error', title: translate('app-shell:persistentSessionContext.couldntLoadPersistentSessions'), message: translate('app-shell:persistentSessionContext.tryAgainFromTheSessionPicker') });
      } else if (mode !== 'portrait') { setError(translate('app-shell:persistentSessionContext.couldntLoadPersistentSessions')); setSheet('error'); }
    } finally { if (mode !== 'portrait') { pending.current = null; setLoading(false); } }
  }
  React.useLayoutEffect(() => {
    onReportOpenReady?.((sessionId, entryKey, onOpen) => {
      void readEntry(onOpen, 'manual', { preferredSessionId: sessionId, reportKey: entryKey });
    });
    return () => onReportOpenReady?.(null);
  }, [onReportOpenReady, store, api, last, serverUrl, email]);
  const requestEntry = (onOpen: () => void, startup = false, choose = false) => {
    const mode = startup ? 'startup' : choose ? 'choose' : 'manual';
    lastMode.current = mode;
    return readEntry(onOpen, mode);
  };
  const initialize = (onOpen: () => void, openOnStart: boolean) => readEntry(onOpen, openOnStart ? 'startup' : 'portrait');
  const closeAdd = useRef<() => void>(() => setSheet(null));
  return <Context.Provider value={{ store, cardDesk, setCardDeskVisibility, portrait, loading, requestEntry, initialize }}>
    {children}
    {sheet ? <AppModalSurface visible variant="expanded" presentationStyle="pageSheet" modalId="modal_settings" surfaceTestID="persistent-entry-sheet"
      sideBand={duo && sheet === 'add' ? <ThemeProvider value={t.mode === 'dark' ? DarkTheme : DefaultTheme}><DuoRailOverride /></ThemeProvider> : undefined}
      sideBandWidth={duo ? insets.right : 0}
      onRequestClose={() => sheet === 'add' ? closeAdd.current() : setSheet(null)}>
      {sheet === 'add' ? <SettingsScreen category="persistent" initialPersistentDestination={{ kind: 'editor' }} singleColumn
        onClose={() => setSheet(null)} registerCloseRequest={close => { closeAdd.current = close; }} />
        : <View testID="persistent-entry-dialog" style={{ flex: 1, justifyContent: 'center', padding: t.foundation.pageInset, gap: t.uiSpacing.lg }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.sm }}>
            <Text style={{ flex: 1, ...t.foundation.typography.section, color: t.colors.textPrimary }}>{translate('persistent:session.title')}</Text>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={translate('app-shell:persistentSessionContext.closePersistentSessionPicker')} onPress={() => setSheet(null)}
              style={{ minHeight: t.hitTarget.min, minWidth: t.hitTarget.min, justifyContent: 'center', alignItems: 'flex-end' }}>
              <Text style={{ ...t.foundation.typography.body, color: t.colors.accent }}>{translate('ui:common.close')}</Text>
            </TouchableOpacity>
          </View>
          {sheet === 'error' ? <>
            <Text testID="persistent-entry-error" style={{ ...t.foundation.typography.body, color: t.colors.errorText }}>{error}</Text>
            <LiquidGlassButton accessibilityLabel={translate('app-shell:persistentSessionContext.reloadPersistentSessions')} onPress={() => void requestEntry(destination.current, false, lastMode.current === 'choose')}>
              <Text style={{ ...t.foundation.typography.body, color: t.colors.textPrimary }}>{translate('ui:common.retry')}</Text>
            </LiquidGlassButton>
          </> : null}
          {sheet === 'choose' ? <ScrollView testID="persistent-entry-choose-scroll" style={{ flexGrow: 0, flexShrink: 1 }} showsVerticalScrollIndicator={false}>
            <GroupedGlassSheet>{sessions.map(session => <GroupedGlassRow key={session.session_id}
              testID={`persistent-entry-${session.session_id}`} selected={session.session_id === activeOrLastId}
              accessibilityLabel={session.display_name ?? session.session_id} onPress={() => open(session)}
              style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.md, padding: t.cardLayout.padding }}>
              <PersistentSessionPortrait session={session} size={t.avatarSize.message} />
              <Text numberOfLines={1} style={{ flex: 1, ...t.foundation.typography.body, color: t.colors.textPrimary }}>{session.display_name ?? session.session_id}</Text>
            </GroupedGlassRow>)}</GroupedGlassSheet>
          </ScrollView> : null}
        </View>}
    </AppModalSurface> : null}
  </Context.Provider>;
}

export function usePersistentSessionHost() {
  const host = useContext(Context);
  if (!host) throw new Error('PersistentSessionProvider가 필요합니다.'); // i18n-ignore: Internal provider invariant.
  return host;
}
export function useOptionalPersistentSessionHost() {
  return useContext(Context);
}
export function usePersistentSessionScene<T>(selector: (state: PersistentSessionScene) => T) {
  return useStore(usePersistentSessionHost().store, selector);
}
/** PAS의 초상. 세션 행에 저장된 주소를 쓰고, 없으면 에이전트 id로 사전에서 찾는다. 노드 id로 주소를 만들지 않는다. */
export function usePersistentSessionAvatar(session: PersistentSessionHost['portrait']) {
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const portraits = useAgentPortraitResolver();
  const storedPortrait = useSessionStore(state => {
    if (!session) return null;
    return state.sessions[session.session_id]?.agentPortraitUrl
      ?? Object.values(state.sessions).find(item => item.nodeId === session.node_id && item.agentId === session.agent_id)?.agentPortraitUrl;
  });
  return useMemo(() => resolveSessionCardAvatar({
    agentSessionId: session?.session_id ?? '', agentId: session?.agent_id,
    agentName: session?.agent_name, agentPortraitUrl: portraits.forSession(storedPortrait, session?.agent_id) || null,
  }, serverUrl), [session, storedPortrait, serverUrl, portraits]);
}
export function PersistentSessionPortrait({ session, size }: {
  session: PersistentSessionHost['portrait']; size: number;
}) {
  const t = useTokens();
  const serverUrl = useSettingsStore(state => state.serverUrl);
  const jwt = useAuthStore(state => state.jwt);
  const avatar = usePersistentSessionAvatar(session);
  const style = { width: size, height: size, borderRadius: capsuleRadius(size) };
  const fallback = <View style={[style, { alignItems: 'center', justifyContent: 'center', backgroundColor: t.colors.surfaceMuted }]}>
    <Text style={{ ...t.foundation.typography.label, color: t.colors.textPrimary }}>{avatar.fallbackChar}</Text>
  </View>;
  return avatar.uri
    ? <RemoteImage source={resolveRemoteImageSource(avatar.uri, serverUrl, jwt)} fallback={fallback} style={style} />
    : fallback;
}

export function useCardDeskVisibility(visible: boolean) {
  const host = useOptionalPersistentSessionHost();
  const token = useRef(Symbol('card-desk'));
  const setVisibility = host?.setCardDeskVisibility;
  React.useEffect(() => {
    if (!visible || !setVisibility) return;
    setVisibility(token.current, true);
    return () => setVisibility(token.current, false);
  }, [visible, setVisibility]);
}
