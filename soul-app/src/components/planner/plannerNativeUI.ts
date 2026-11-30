import { Alert, Platform } from 'react-native';
import { translate } from '../../i18n/appI18n';

interface PlannerPromptInput {
  title: string;
  message?: string;
  current?: string;
  allowBlank?: boolean;
  onSubmit(value: string | null): void;
}

export function promptPlannerText({
  title,
  message,
  current = '',
  allowBlank = false,
  onSubmit,
}: PlannerPromptInput) {
  if (Platform.OS !== 'ios') {
    Alert.alert(title, translate('app-planner:alert.textInputIosOnly'));
    return;
  }
  Alert.prompt(title, message, [
    { text: translate('folders:common.cancel'), style: 'cancel' },
    {
      text: translate('ui:common.confirm'),
      onPress: (value?: string) => {
        const normalized = value?.trim() ?? '';
        if (normalized) onSubmit(normalized);
        else if (allowBlank) onSubmit(null);
      },
    },
  ], 'plain-text', current);
}

export function confirmPlannerAction(input: {
  title: string;
  message: string;
  confirmText?: string;
  destructive?: boolean;
  onConfirm(): void;
}) {
  Alert.alert(input.title, input.message, [
    { text: translate('folders:common.cancel'), style: 'cancel' },
    {
      text: input.confirmText ?? translate('ui:common.confirm'),
      style: input.destructive ? 'destructive' : undefined,
      onPress: input.onConfirm,
    },
  ]);
}
