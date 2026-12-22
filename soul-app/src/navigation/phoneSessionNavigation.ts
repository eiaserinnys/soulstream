import { StackActions, type NavigationAction } from '@react-navigation/native';
import { translate } from '../i18n/appI18n';
import { Alert } from 'react-native';
import { useSearchStore } from '../store/searchStore';
import { resolvePlannerSessionFolder } from '../lib/planner-folder-workspace';
import { ROOT_TAB_ORDER } from './tabContract';
import type { PhoneReturnTab } from './phonePanelHistory';

type ParentTabNavigator = {
  navigate: (...args: any[]) => void;
  getState?: () => any;
  getRootState?: () => any;
  dispatch?: (action: NavigationAction) => void;
};

export type PhoneRootNavigation = ParentTabNavigator;

export type PhoneStackNavigation = {
  getParent: () => ParentTabNavigator | undefined;
  goBack?: () => void;
};

let latestSearchOpenRequest = 0;

/** Invalidate a root session-link open while its linked-task lookup is pending. */
export function cancelPhoneSearchSessionOpen(): void {
  latestSearchOpenRequest += 1;
}

export function openPhoneCard(root: PhoneRootNavigation, cardId: string): void {
  latestSearchOpenRequest += 1;
  const rootState = root.getRootState?.();
  const activeTab = rootState?.routes?.[rootState.index ?? 0];
  if (!activeTab || !(ROOT_TAB_ORDER as readonly string[]).includes(activeTab.name)) {
    root.navigate('DailyTab', { screen: 'CardDetail', initial: false, params: { cardId } });
    return;
  }
  const tabName = activeTab.name;
  const params = tabName === 'PersistentTab' ? { cardId, cardDesk: false } : { cardId };
  const nestedState = activeTab.state;
  const topRoute = nestedState?.routes?.[nestedState.index ?? 0];
  const alreadyOpen = topRoute?.name === 'CardDetail'
    && topRoute.params?.cardId === cardId
    && (tabName === 'PersistentTab' ? topRoute.params?.cardDesk === false : topRoute.params?.cardDesk !== true);
  if (alreadyOpen) return;
  if (nestedState?.key && typeof root.dispatch === 'function') {
    root.dispatch({ ...StackActions.push('CardDetail', params), target: nestedState.key });
    return;
  }
  root.navigate(tabName, { screen: 'CardDetail', initial: false, params });
}

/** 폰 stack에서 한 단계 위 root tab을 통해 채팅 세션을 연다. */
export function openPhoneChat(
  navigation: PhoneStackNavigation,
  sessionId: string,
  focusEventId?: number,
  storyOpenRequestId?: number,
  usageEntry?: 'notification',
  cardChat?: boolean,
): boolean {
  latestSearchOpenRequest += 1;
  const tabs = navigation.getParent();
  if (!tabs) return false;
  useSearchStore.getState().rememberSession(sessionId);
  const state = tabs.getRootState?.() ?? tabs.getState?.();
  const route = state?.routes?.[state.index];
  const child = route?.state?.routes?.[route.state.index];
  const returnTab = route?.name === 'FeedTab' && child?.name === 'Chat' ? child.params?.returnTab
    : route && ROOT_TAB_ORDER.includes(route.name) ? route.name : undefined;
  tabs.navigate('FeedTab', {
    screen: 'Chat',
    initial: false,
    params: {
      sessionId,
      ...(returnTab === undefined ? {} : { returnTab }),
      ...(usageEntry === undefined ? {} : { usageEntry }),
      ...(cardChat ? { cardChat } : {}),
      ...(focusEventId === undefined ? {} : { focusEventId }),
      ...(storyOpenRequestId === undefined ? {} : { storyOpenRequestId }),
    },
  });
  return true;
}

/** 인앱 세션 링크: 폴더를 거치지 않고 그 대화를 연다. */
export function openPhoneSearchSession(
  navigation: PhoneStackNavigation,
  sessionId: string,
  focusEventId?: number,
  storyOpenRequestId?: number,
): boolean {
  return openPhoneChat(navigation, sessionId, focusEventId, storyOpenRequestId);
}

/** 앱 밖 링크: 연결된 과제의 폴더를 연 뒤 그 대화를 연다. */
export async function openPhoneSearchSessionFromRoot(
  navigation: PhoneRootNavigation,
  sessionId: string,
  focusEventId?: number,
  onResolutionFailure?: () => void,
): Promise<boolean> {
  const requestId = ++latestSearchOpenRequest;
  try {
    const folder = await resolvePlannerSessionFolder(sessionId);
    if (requestId !== latestSearchOpenRequest) return false;
    if (folder) {
      navigation.navigate('FolderTab', {
        screen: 'FolderWorkspace',
        params: {
          folderPageId: folder.page.id,
          folderTitle: folder.page.title,
        },
      });
    }
  } catch {
    if (requestId !== latestSearchOpenRequest) return false;
    if (onResolutionFailure) {
      onResolutionFailure();
    } else {
      Alert.alert(
        translate('app-shell:phoneSessionNavigation.couldntVerifyTheLinkedFolder'),
        translate('app-shell:phoneSessionNavigation.theSessionDidntOpenTryAgainShortly'),
      );
    }
    return false;
  }
  return openPhoneChat(
    { getParent: () => navigation },
    sessionId,
    focusEventId,
  );
}

/** 검색은 새 탭이 아니라 피드 stack 안의 전용 화면으로 연다. */
export function openPhoneSearch(
  navigation: PhoneStackNavigation,
  initialQuery?: string,
): boolean {
  const tabs = navigation.getParent();
  if (!tabs) return false;
  tabs.navigate('FeedTab', {
    screen: 'Search',
    params: initialQuery ? { initialQuery } : undefined,
  });
  return true;
}

/** 세션 미선택 채팅 화면에서 root 피드 탭으로 돌아간다. */
export function openPhoneFeed(navigation: PhoneStackNavigation): boolean {
  const tabs = navigation.getParent();
  if (!tabs) return false;
  tabs.navigate('FeedTab');
  return true;
}

/** 채팅을 열기 직전에 포커스되어 있던 phone root tab으로 돌아간다. */
export function openPreviousPhonePanel(
  navigation: PhoneStackNavigation,
  returnTab: PhoneReturnTab,
): boolean {
  const tabs = navigation.getParent();
  if (!tabs) return false;
  navigation.goBack?.();
  tabs.navigate(returnTab);
  return true;
}
