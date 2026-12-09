import { useState, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';

import { useTokens } from '../../../theme';
import { SettingsAction, useSettingsFormStyles } from '../SettingsFormParts';
import { anywhere } from './textStyles';

export interface ConnectionValueIds { value: string; copy: string; error: string }
export const connectionValueIds = (prefix: string): ConnectionValueIds => ({ value: prefix, copy: `${prefix}-copy`, error: `${prefix}-copy-error` });

/** 복사할 수 있는 식별자 값 한 줄: 값(선택 가능한 고정폭), 복사 단추, 복사 실패 문구. 이름을 주면 값 위에 서고 셋이 한 묶음이다. */
export function ConnectionValue({ ids, name, grouped = false, value, copyAccessibilityLabel, copyErrorText, primary = false, copyRef }: {
  ids: ConnectionValueIds; /** 값 위의 이름. */ name?: string; /** 이름, 값, 복사 단추를 한 묶음으로 가깝게 둔다. */ grouped?: boolean; value: string; copyAccessibilityLabel?: string; copyErrorText: string; primary?: boolean; copyRef?: Ref<View>;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const form = useSettingsFormStyles();
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const copy = () => { void Clipboard.setStringAsync(value).then(ok => { setCopied(ok); setCopyError(!ok); }).catch(() => { setCopied(false); setCopyError(true); }); };
  const body = <>
    {name ? <Text style={form.label}>{name}</Text> : null}
    <Text selectable testID={ids.value} style={[form.body, form.identifier, anywhere]}>{value}</Text>
    <View style={form.actions}>
      <SettingsAction actionRef={copyRef} testID={ids.copy} primary={primary} accessibilityLabel={copied ? undefined : copyAccessibilityLabel}
        label={translate(copied ? 'webhooks:common.copied' : 'webhooks:common.copy')} onPress={copy} />
    </View>
    {copyError ? <Text testID={ids.error} accessibilityRole="alert" style={form.errorHelp}>{copyErrorText}</Text> : null}
  </>;
  return grouped ? <View style={{ gap: t.spacing.xs }}>{body}</View> : body;
}
