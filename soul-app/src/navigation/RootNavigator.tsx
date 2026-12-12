import { usePublishOriginsSync } from '../store/publishOriginsStore';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  View,
  ActivityIndicator,
  StyleSheet,
  AppState,
  Linking,
  type AppStateStatus,
} from 'react-native';
import * as Notifications from 'expo-notifications';
import { useSettingsStore } from '../store/settingsStore';
import { useAuthStore } from '../store/authStore';
import { useAgentPortraitSync } from '../store/agentPortraitStore';
import { RemoteImage } from '../components/RemoteImage';
import { createApiClient } from '../api/client';
import { FirstConnectionSettingsScreen } from '../screens/SettingsScreen';
import { LoginScreen } from '../screens/LoginScreen';
import { navigationRef } from './navigationRef';
import {
  ensurePushRegistered,
  deregisterFromServer,
} from '../services/pushNotifications';
import { useTokens } from '../theme';
import { useDeviceType } from '../theme/useDeviceType';
import { openNotificationSession } from './notificationSessionRoute';
import {
  hasUIStoreHydrationFailed,
  subscribeUIStoreHydrationFailure,
  useUIStore,
} from '../store/uiStore';
import { resolveBackgroundImageSource } from '../lib/wallpaper-source';
import {
  captureAuthScope,
  isAuthScopeCurrent,
  useAuthScopeGeneration,
} from '../lib/auth-scope';
import { AuthenticatedAppSubtree } from './AuthenticatedAppSubtree';
import { useUsageWidgetDeepLink } from '../widgets/usageWidgetDeepLink';
import { recordUiUsageEvent } from '../lib/ui-usage-events';
import {
  cancelPlannerSessionWorkspaceOpen,
} from '../lib/planner-folder-workspace';
import {
  cancelPhoneSearchSessionOpen,
  openPhoneCard,
  openPhoneChat,
  openPhoneSearchSessionFromRoot,
  type PhoneRootNavigation,
} from './phoneSessionNavigation';
import { parseSessionSearchIntentUrl, type SessionSearchLinkIntent } from './sessionSearchIntent';
import { useAuthenticatedStartupReady } from './authenticatedStartupReady';
import { openTabletCardFromRoot, openTabletSessionFromRoot } from './tabletSessionNavigation';
import { parseNotificationTarget, type NotificationTarget } from './notificationTarget';
import { applyAccountLanguage, getLanguageRevision, translate } from '../i18n/appI18n';

type PendingSessionSearchIntent = {
  readonly id: number;
  readonly intent: SessionSearchLinkIntent;
};

export function RootNavigator({
  onUiUsageEventsEnabled,
}: {
  onUiUsageEventsEnabled?: () => void;
}) {
  const tokens = useTokens();
  const device = useDeviceType();
  const leavePersistent = useRef<(() => void) | null>(null);
  const onPersistentLeaveReady = useCallback((leave: (() => void) | null) => { leavePersistent.current = leave; }, []);
  const openPersistentReport = useRef<((sessionId: string, onOpen: () => void) => void) | null>(null);
  const onReportOpenReady = useCallback((open: typeof openPersistentReport.current) => { openPersistentReport.current = open; }, []);
  const serverUrl = useSettingsStore((s) => s.serverUrl);
  const wallpaper = useSettingsStore((s) => s.wallpaper);
  const applyUserPreferences = useSettingsStore((s) => s.applyUserPreferences);
  const completedSessionSearchIntentId = useUIStore(
    (s) => s.completedSessionSearchIntentId,
  );
  const jwt = useAuthStore((s) => s.jwt);
  const authRejected = useAuthStore((s) => s.authRejected);
  const authScopeGeneration = useAuthScopeGeneration();
  const [authChecked, setAuthChecked] = useState(false);
  const [authRequired, setAuthRequired] = useState(false);
  const [pendingSessionIntent, setPendingSessionIntent] =
    useState<PendingSessionSearchIntent | null>(null);
  const [sessionIntentNavigationCheck, setSessionIntentNavigationCheck] = useState(0);
  const [sessionIntentRetryGeneration, setSessionIntentRetryGeneration] = useState(0);
  const [uiStoreHydrated, setUiStoreHydrated] = useState(
    () => useUIStore.persist.hasHydrated() || hasUIStoreHydrationFailed(),
  );
  const nextSessionIntentId = useRef(0);
  const [initialLinkChecked, setInitialLinkChecked] = useState(false);
  const [initialNotificationChecked, setInitialNotificationChecked] = useState(false);
  const [sessionIntentReceived, setSessionIntentReceived] = useState(false);
  const [pendingNotification, setPendingNotification] = useState<NotificationTarget | null>(null);
  const notificationEventReceived = useRef(false);
  const startup = useAuthenticatedStartupReady();

  // 빌드 20: 푸시 토큰 등록·해제 추적용. serverUrl이 바뀌면 이전 URL을 deregister.
  const prevServerRef = useRef<string | null>(null);

  const authDone = !!jwt;
  const usageDestinationReady = Boolean(
    serverUrl && authChecked && (authDone || (!authRequired && !authRejected)),
  );
  useUsageWidgetDeepLink(device, usageDestinationReady);
  useAgentPortraitSync();
  usePublishOriginsSync();

  useEffect(() => {
    const refresh = () => setUiStoreHydrated(
      useUIStore.persist.hasHydrated() || hasUIStoreHydrationFailed(),
    );
    const unsubscribeStart = useUIStore.persist.onHydrate(refresh);
    const unsubscribeFinish = useUIStore.persist.onFinishHydration(refresh);
    const unsubscribeFailure = subscribeUIStoreHydrationFailure(refresh);
    refresh();
    return () => {
      unsubscribeStart();
      unsubscribeFinish();
      unsubscribeFailure();
    };
  }, []);

  useEffect(() => {
    let active = true;
    const urlEventReceived = { current: false };
    const receive = (value: string | null, source: 'initial' | 'event') => {
      if (!value) return;
      const parsed = parseSessionSearchIntentUrl(value);
      if (source === 'event' && parsed) urlEventReceived.current = true;
      if (!parsed) return;
      setSessionIntentReceived(true);
      const id = ++nextSessionIntentId.current;
      cancelPhoneSearchSessionOpen();
      cancelPlannerSessionWorkspaceOpen();
      useUIStore.getState().setSessionSearchIntentId(null);
      if (parsed.kind === 'invalid') {
        setPendingSessionIntent(null);
        Alert.alert(
          translate('app-shell:rootNavigation.cantOpenSessionLink'),
          parsed.reason === 'invalid_event'
            ? translate('app-shell:rootNavigation.theEventNumberIsInvalid')
            : translate('app-shell:rootNavigation.theSessionNumberIsMissing'),
        );
        return;
      }
      setPendingSessionIntent({
        id,
        intent: parsed.intent,
      });
    };
    void Linking.getInitialURL().then((value) => {
      if (active && !urlEventReceived.current) receive(value, 'initial');
    }).catch(() => {}).finally(() => { if (active) setInitialLinkChecked(true); });
    const subscription = Linking.addEventListener('url', ({ url }) => receive(url, 'event'));
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    let active = true;
    void Notifications.getLastNotificationResponseAsync().then(response => {
      const target = parseNotificationTarget(response?.notification.request.content.data);
      if (active && !notificationEventReceived.current && target) {
        setSessionIntentReceived(true);
        setPendingNotification(target);
      }
    }).catch(() => {}).finally(() => { if (active) setInitialNotificationChecked(true); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!pendingSessionIntent || completedSessionSearchIntentId !== pendingSessionIntent.id) {
      return;
    }
    useUIStore.getState().clearSessionSearchIntent(pendingSessionIntent.id);
    setPendingSessionIntent((current) =>
      current?.id === pendingSessionIntent.id ? null : current,
    );
  }, [completedSessionSearchIntentId, pendingSessionIntent]);

  useEffect(() => {
    if (!pendingSessionIntent || !usageDestinationReady) return;
    if (completedSessionSearchIntentId === pendingSessionIntent.id) return;
    if (!navigationRef.isReady()) {
      const timer = setTimeout(
        () => setSessionIntentNavigationCheck((value) => value + 1),
        100,
      );
      return () => clearTimeout(timer);
    }
    if (device !== 'phone' && !uiStoreHydrated) return;

    let active = true;
    const { id, intent } = pendingSessionIntent;
    const offerPhoneIntentRetry = () => {
      if (!active || nextSessionIntentId.current !== id) return;
      Alert.alert(
        translate('app-shell:rootNavigation.couldntVerifyTheLinkedFolder'),
        translate('app-shell:rootNavigation.couldntOpenTheSessionTryAgainShortly'),
        [
          { text: translate('ui:common.close'), style: 'cancel' },
          {
            text: translate('ui:common.retry'),
            onPress: () => {
              if (nextSessionIntentId.current === id) {
                setSessionIntentRetryGeneration((current) => current + 1);
              }
            },
          },
        ],
      );
    };
    if (device === 'phone') leavePersistent.current?.();
    const open = device === 'phone'
      ? openPhoneSearchSessionFromRoot(
          navigationRef as unknown as PhoneRootNavigation,
          intent.sessionId,
          intent.eventId,
          offerPhoneIntentRetry,
        )
      : openTabletSessionFromRoot(
          navigationRef, leavePersistent.current,
          intent.sessionId,
          intent.eventId,
          undefined,
          'search',
          id,
        );
    void open.then((opened) => {
      if (!active || !opened) return;
      setPendingSessionIntent((current) => current?.id === id ? null : current);
    });
    return () => {
      active = false;
    };
  }, [
    authScopeGeneration,
    completedSessionSearchIntentId,
    device,
    pendingSessionIntent,
    sessionIntentRetryGeneration,
    sessionIntentNavigationCheck,
    uiStoreHydrated,
    usageDestinationReady,
  ]);

  useEffect(() => {
    useUIStore.getState().refreshTodayDate();
    let wasBackgrounded = false;
    const subscription = AppState.addEventListener('change', (next: AppStateStatus) => {
      if (next === 'background') {
        wasBackgrounded = true;
        return;
      }
      if (next === 'active' && wasBackgrounded) {
        wasBackgrounded = false;
        useUIStore.getState().refreshTodayDate();
      }
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!serverUrl || !jwt) return;
    let cancelled = false;
    const scope = captureAuthScope();
    const languageRevision = getLanguageRevision();
    createApiClient(serverUrl, { authScope: scope })
      .getUserPreferences()
      .then((response) => {
        if (!cancelled && isAuthScopeCurrent(scope)) {
          applyUserPreferences(response.preferences);
          if (languageRevision === getLanguageRevision()) applyAccountLanguage(response.preferences.language);
        }
      })
      .catch(() => {
        // Offline and single-node fallback: AsyncStorage settings remain active.
      });
    return () => {
      cancelled = true;
    };
  }, [serverUrl, jwt, authScopeGeneration, applyUserPreferences]);

  // 빌드 20: 푸시 알림 탭 핸들러 — phone(navigation params)/tablet(uiStore) 양쪽 처리.
  // 레이아웃 모드가 바뀌면 현재 모드에 맞는 listener로 교체한다.
  useEffect(() => {
    const scope = captureAuthScope();
    const sub = Notifications.addNotificationResponseReceivedListener(
      (response) => {
        if (!isAuthScopeCurrent(scope)) return;
        const target = parseNotificationTarget(response.notification.request.content.data);
        if (!target) return;
        notificationEventReceived.current = true;
        setSessionIntentReceived(true);
        setPendingNotification(target);
      },
    );
    return () => sub.remove();
  }, [authScopeGeneration, device]);

  useEffect(() => {
    if (!pendingNotification || !usageDestinationReady || !startup.navigationReady || !navigationRef.isReady()) return;
    if (device !== 'phone' && !uiStoreHydrated) return;
    const target = pendingNotification;
    recordUiUsageEvent({ type: 'notification_open', target: target.kind === 'card'
      ? { kind: 'card', id: target.cardId } : { kind: 'session', id: target.sessionId },
      entry: 'notification', attrs: { surface: 'push', navigated: true } });
    if (target.kind === 'session') {
      if (device === 'phone') {
        leavePersistent.current?.();
        openNotificationSession(device, target.sessionId, sessionId => {
          openPhoneChat({ getParent: () => navigationRef }, sessionId, undefined, undefined, 'notification');
        });
      } else void openTabletSessionFromRoot(navigationRef, leavePersistent.current, target.sessionId, undefined, undefined, 'notification');
    } else if (target.kind === 'card') {
      if (target.question) useUIStore.getState().requestCardQuestionFocus(target.cardId);
      if (device === 'phone') {
        leavePersistent.current?.();
        openPhoneCard(navigationRef, target.cardId);
      } else openTabletCardFromRoot(navigationRef, leavePersistent.current, target.cardId);
    } else {
      openPersistentReport.current?.(target.sessionId, () => {
        if (device === 'phone') navigationRef.navigate('PersistentTab', { screen: 'PersistentSession', pop: true });
        else (navigationRef as any).navigate('PersistentSession');
      });
    }
    setPendingNotification(null);
    void Notifications.clearLastNotificationResponseAsync().catch(() => {});
  }, [pendingNotification, usageDestinationReady, startup.navigationReady, device, uiStoreHydrated]);

  // 빌드 20: jwt + serverUrl이 모두 갖춰지면 푸시 토큰 register.
  // serverUrl이 바뀌었으면 이전 서버에서 명시 deregister 후 새 서버에 register
  // (stale token 방지 — settings.serverUrl이 갱신된 후엔 이전 URL을 알 수 없으므로).
  useEffect(() => {
    if (!jwt || !serverUrl) return;
    const prev = prevServerRef.current;
    (async () => {
      if (prev && prev !== serverUrl) {
        await deregisterFromServer(prev);
      }
      await ensurePushRegistered();
      prevServerRef.current = serverUrl;
    })();
  }, [jwt, serverUrl]);

  useEffect(() => {
    if (!serverUrl) {
      setAuthChecked(false);
      setAuthRequired(false);
      return;
    }
    let cancelled = false;
    setAuthChecked(false);
    setAuthRequired(false);

    createApiClient(serverUrl)
      .getAuthConfig()
      .then(({ authEnabled }) => {
        if (cancelled) return;
        setAuthRequired(authEnabled);
        setAuthChecked(true);
      })
      .catch(() => {
        // 인증 확인 실패 → 바이패스
        if (cancelled) return;
        setAuthRequired(false);
        setAuthChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, [serverUrl]);

  // 서버 URL 없음 → 설정 화면
  if (!serverUrl) {
    return (
      <AppWallpaperBackground serverUrl={serverUrl} wallpaper={wallpaper} jwt={jwt}>
        <FirstConnectionSettingsScreen />
      </AppWallpaperBackground>
    );
  }

  // 현재 scope의 401은 auth config가 아직 끝나지 않았거나 실패해도 로그인 복귀를 고정한다.
  if (authRejected && !authDone) {
    return (
      <AppWallpaperBackground serverUrl={serverUrl} wallpaper={wallpaper} jwt={jwt}>
        <LoginScreen />
      </AppWallpaperBackground>
    );
  }

  // 인증 확인 중
  if (!authChecked) {
    return (
      <AppWallpaperBackground serverUrl={serverUrl} wallpaper={wallpaper} jwt={jwt}>
        <View
          style={{
            flex: 1,
            justifyContent: 'center',
            alignItems: 'center',
          }}
        >
          <ActivityIndicator color={tokens.colors.accent} />
        </View>
      </AppWallpaperBackground>
    );
  }

  // 인증 필요 + 아직 완료 안 됨 → PKCE 로그인 화면
  if (authRequired && !authDone) {
    return (
      <AppWallpaperBackground serverUrl={serverUrl} wallpaper={wallpaper} jwt={jwt}>
        <LoginScreen />
      </AppWallpaperBackground>
    );
  }

  return (
    <AppWallpaperBackground serverUrl={serverUrl} wallpaper={wallpaper} jwt={jwt}>
      <AuthenticatedAppSubtree
        generation={authScopeGeneration}
        device={device}
        onUiUsageEventsEnabled={onUiUsageEventsEnabled}
        startupReady={startup.hydrated && uiStoreHydrated && startup.navigationReady && initialLinkChecked && initialNotificationChecked}
        sessionIntent={sessionIntentReceived}
        onPersistentLeaveReady={onPersistentLeaveReady}
        onReportOpenReady={onReportOpenReady}
        onOpenPersistent={() => (navigationRef as any).navigate(device === 'phone' ? 'PersistentTab' : 'PersistentSession')}
      />
    </AppWallpaperBackground>
  );
}

export function AppWallpaperBackground({
  serverUrl,
  wallpaper,
  jwt,
  children,
}: {
  serverUrl: string;
  wallpaper: { mode: string; customImage?: string };
  jwt: string | null;
  children: ReactNode;
}) {
  const tokens = useTokens();
  const source = resolveBackgroundImageSource(
    serverUrl,
    wallpaper.customImage,
    jwt,
  );
  const backgroundColor = resolveWallpaperColor(wallpaper.mode, tokens);
  if (wallpaper.mode === 'photo' && source) {
    return (
      <View style={[styles.wallpaperRoot, { backgroundColor }]}>
        <RemoteImage
          testID="app-wallpaper-image"
          source={source}
          contentFit="cover"
          accessible={false}
          accessibilityIgnoresInvertColors
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, styles.wallpaperImage]}
        />
        {children}
      </View>
    );
  }
  return <View style={[styles.wallpaperRoot, { backgroundColor }]}>{children}</View>;
}

function resolveWallpaperColor(
  mode: string,
  tokens: ReturnType<typeof useTokens>,
): string {
  if (mode === 'metal') {
    return tokens.mode === 'light' ? '#eef2f7' : '#111827';
  }
  if (mode === 'bokeh') {
    return tokens.mode === 'light' ? '#f6f8ff' : '#101522';
  }
  return tokens.colors.background;
}

const styles = StyleSheet.create({
  wallpaperRoot: {
    flex: 1,
  },
  wallpaperImage: {
    opacity: 0.42,
  },
});
