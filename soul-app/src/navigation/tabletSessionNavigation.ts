import { StackActions, type NavigationAction } from '@react-navigation/native';
import { openPlannerSessionWorkspace } from '../lib/planner-folder-workspace';
import { useUIStore } from '../store/uiStore';

export function openTabletCardFromRoot(
  navigation: {
    dispatch(action: NavigationAction): void;
    getRootState?: () => {
      index?: number;
      routes?: ReadonlyArray<{ name?: string; params?: unknown }>;
    } | undefined;
  },
  leavePersistent: (() => void) | null,
  cardId: string,
): void {
  const rootState = navigation.getRootState?.();
  const topRoute = rootState?.routes?.[rootState.index ?? 0];
  if (!topRoute) {
    leavePersistent?.();
    navigation.dispatch(StackActions.popTo('Main'));
    useUIStore.getState().openCardOverlay(cardId);
    return;
  }
  if (topRoute.name === 'Main') {
    useUIStore.getState().openCardOverlay(cardId);
    return;
  }
  const topParams = topRoute.params as { cardId?: string } | null | undefined;
  if (topRoute.name === 'CardDetail' && topParams?.cardId === cardId) return;
  navigation.dispatch(StackActions.push('CardDetail', { cardId }));
}

/** 외부 세션 intent도 PAS 카드의 명시적 세션 이동과 같은 Main 호스트를 사용한다. */
export function openTabletSessionFromRoot(
  navigation: { dispatch(action: ReturnType<typeof StackActions.popTo>): void },
  leavePersistent: (() => void) | null,
  ...args: Parameters<typeof openPlannerSessionWorkspace>
) {
  leavePersistent?.();
  navigation.dispatch(StackActions.popTo('Main'));
  return openPlannerSessionWorkspace(...args);
}
