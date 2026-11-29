import { translate } from '../../i18n/appI18n';
import { ActionSheetIOS, Alert, Platform } from 'react-native';
import type { PlannerContextMenuAction } from '../../lib/planner-context-menu-model';

export function showAppContextMenu(
  actions: readonly PlannerContextMenuAction[],
  title?: string,
  anchor?: number,
) {
  if (Platform.OS === 'ios') {
    const options = [
      ...actions.map((action) => action.disabled && action.disabledReason
        ? `${action.label} — ${action.disabledReason}`
        : action.label),
      translate('ui:common.cancel'),
    ];
    const cancelButtonIndex = options.length - 1;
    ActionSheetIOS.showActionSheetWithOptions({
      title,
      ...(anchor === undefined ? {} : { anchor }),
      options,
      cancelButtonIndex,
      destructiveButtonIndex: actions
        .map((action, index) => action.destructive ? index : -1)
        .filter((index) => index >= 0),
      disabledButtonIndices: actions
        .map((action, index) => action.disabled ? index : -1)
        .filter((index) => index >= 0),
    }, (index) => {
      const action = actions[index];
      if (action && !action.disabled) void action.onSelect();
    });
    return;
  }

  Alert.alert(title ?? translate('app-shell:appContextMenu.menu'), undefined, [
    ...actions.map((action) => ({
      text: action.disabled && action.disabledReason
        ? `${action.label} — ${action.disabledReason}`
        : action.label,
      style: action.destructive ? 'destructive' as const : 'default' as const,
      onPress: action.disabled
        ? () => Alert.alert(action.disabledReason ?? translate('app-shell:appContextMenu.thisActionIsUnavailable'))
        : () => { void action.onSelect(); },
    })),
    { text: translate('ui:common.cancel'), style: 'cancel' as const },
  ]);
}

export function AppContextMenu() {
  return null;
}
