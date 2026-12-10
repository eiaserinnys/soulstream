import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTokens } from '../../theme';
import { FrameLoading } from '../FrameLoading';
import { WrappedText } from './context/contextText';
import { SettingsAction, SettingsNotice, useSettingsFormStyles } from './SettingsFormParts';
import { useSettingsReveal } from './SettingsPageScroll';
import type { AdminSetting } from './useAdminSetting';

/** Where the values will stand: a spinner until the first read, or the reason it failed with a way to retry. */
export function SettingsLoadState({ setting, testID, retryLabel, loadingStyle }: { setting: AdminSetting; testID: string; retryLabel?: string; loadingStyle?: StyleProp<ViewStyle> }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  if (setting.loadError) return <View testID={`${testID}-load-error`} style={{ gap: t.spacing.sm }}>
    <Text accessibilityRole="alert" selectable style={styles.errorHelp}>{setting.loadError}</Text>
    <View style={styles.actions}><SettingsAction testID={`${testID}-retry`} label={retryLabel ?? translate('jobs:common.reload')} onPress={setting.reload}/></View>
  </View>;
  return setting.payload ? null : <FrameLoading testID={`${testID}-loading`} inline style={loadingStyle} text={translate('jobs:common.loading')}/>;
}

/** Outcome of the last save: success, the server's reasons, or a version conflict with a reload. */
export function SettingsSaveResult({ setting, testID, savedText, conflictText, reloadLabel, secondConflict, style }: { setting: Pick<AdminSetting, 'errors' | 'conflict' | 'saved' | 'reload'>; testID: string; savedText?: string; conflictText?: string; reloadLabel?: string; /** 본문 저장 뒤에 따로 저장하는 두 번째 갈래의 충돌. */ secondConflict?: { text: string; reloadLabel: string; reload(): void } | null; style?: StyleProp<ViewStyle> }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const reveal = useSettingsReveal();
  const box = useRef<View>(null);
  const shown = useRef('');
  const { errors, conflict, saved } = setting;
  if (!errors.length && !conflict && !saved && !secondConflict) { shown.current = ''; return null; }
  const key = JSON.stringify([errors, conflict, secondConflict?.text]);
  const reloadText = reloadLabel ?? translate('jobs:common.reload');
  return <View ref={box} testID={`${testID}-result`} style={[{ gap: t.spacing.sm }, style]} onLayout={() => {
    if (shown.current === key || (!errors.length && !conflict && !secondConflict) || !box.current) return;
    shown.current = key;
    reveal(box.current);
  }}>
    {conflict ? <>
      <WrappedText accessibilityRole="alert" selectable style={styles.errorHelp}>{conflictText ?? translate('jobs:common.conflict')}</WrappedText>
      <View style={styles.actions}><SettingsAction testID={`${testID}-reload`} label={reloadText} accessibilityLabel={reloadText} onPress={setting.reload}/></View>
    </> : null}
    {secondConflict ? <>
      <WrappedText accessibilityRole="alert" selectable style={styles.errorHelp}>{secondConflict.text}</WrappedText>
      <View style={styles.actions}><SettingsAction testID={`${testID}-second-reload`} label={secondConflict.reloadLabel} accessibilityLabel={secondConflict.reloadLabel} onPress={secondConflict.reload}/></View>
    </> : null}
    {errors.map(error => <WrappedText key={error} accessibilityRole="alert" selectable style={styles.errorHelp}>{error}</WrappedText>)}
    {saved ? <SettingsNotice text={savedText ?? translate('jobs:common.saved')}/> : null}
  </View>;
}
