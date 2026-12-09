import { useState, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, Text, TextInput, View } from 'react-native';

import type { PersistentSessionResource } from '../../../api/persistentSessionEndpoints';
import { useTokens } from '../../../theme';
import { GroupedGlassRow, GroupedGlassSheet } from '../../planner/GroupedGlassSheet';
import { SettingsField, SettingsInput, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsPickerSheet, SettingsPickerTrigger } from '../SettingsOptionRow';
import { MANUAL_TARGET, SESSION_ID_PATTERN, sessionLabel } from './connectionsText';

/** 대상 세션 고르기: 영구 세션 시트와 「직접 입력」. 직접 입력이면 UUID 칸이 이어진다. */
export function ConnectionTarget({ testIDPrefix: p, sessions, target, manualId, touched, unavailable, triggerRef, manualRef, onTarget, onManualId, onTouched, onManualChosen }: {
  /** 칸마다 `${p}-target`, `${p}-manual-id` 꼴의 testID를 붙인다. */
  testIDPrefix: string;
  sessions: PersistentSessionResource[] | null;
  target: string;
  manualId: string;
  touched: boolean;
  unavailable: boolean;
  triggerRef: Ref<View>;
  manualRef: Ref<TextInput>;
  onTarget(value: string): void;
  onManualId(value: string): void;
  onTouched(): void;
  /** 「세션 ID 직접 입력」을 골라 시트가 닫혔다. 다른 닫힘의 초점은 공용 시트가 연 칸으로 돌려준다. */
  onManualChosen(): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const form = useSettingsFormStyles();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const label = translate('webhooks:common.targetSession');
  const manualLabel = translate('webhooks:common.manualSessionId');
  const options = (sessions ?? []).map(session => ({ id: session.session_id, label: sessionLabel(session) }));
  const shown = target === MANUAL_TARGET ? manualLabel : options.find(option => option.id === target)?.label;
  const needle = query.trim().toLocaleLowerCase();
  const rows = options.filter(option => !needle || option.label.toLocaleLowerCase().includes(needle));
  const close = () => { setOpen(false); setQuery(''); };
  const choose = (id: string) => { onTarget(id); close(); if (id === MANUAL_TARGET) onManualChosen(); };
  const invalidId = target === MANUAL_TARGET && touched && !SESSION_ID_PATTERN.test(manualId.trim());
  const rowStyle = { padding: t.cardLayout.padding, gap: t.spacing.xs };
  const failure = unavailable ? translate('webhooks:common.sessionUnavailable') : sessions === null ? translate('webhooks:common.sessionsLoadError') : null;

  return <SettingsField label={label}>
    <View style={{ gap: t.spacing.xs }}>
      <SettingsPickerTrigger testID={`${p}-target`} triggerRef={triggerRef} accessibilityLabel={`${label}: ${shown ?? translate('webhooks:common.selectSession')}`}
        onPress={() => { setQuery(''); setOpen(true); }} chevronStyle={form.body}>
        <Text numberOfLines={1} style={[shown ? form.body : form.help, { flexShrink: 1 }]}>{shown ?? translate('webhooks:common.selectSession')}</Text>
      </SettingsPickerTrigger>
      {target === MANUAL_TARGET ? <SettingsInput inputRef={manualRef} testID={`${p}-manual-id`} variant="code" label={translate('webhooks:common.sessionId')}
        value={manualId} onChangeText={onManualId} onBlur={onTouched} /> : null}
      {invalidId ? <Text testID={`${p}-manual-error`} accessibilityRole="alert" style={form.errorHelp}>{translate('webhooks:common.invalidSessionId')}</Text> : null}
      {failure && (unavailable || target !== MANUAL_TARGET || sessions === null) ? <Text testID={unavailable ? `${p}-target-error` : `${p}-sessions-error`} accessibilityRole="alert" style={form.errorHelp}>{failure}</Text> : null}
    </View>
    {open ? <SettingsPickerSheet title={label} testID={`${p}-target-sheet`} closeTestID={`${p}-target-close`} onClose={() => close()}
      search={{ accessibilityLabel: translate('app-settings:settingsOptionRow.searchValue1', { value1: label }), placeholder: translate('app-settings:settingsOptionRow.search'), value: query, onChangeText: setQuery, autoCapitalize: 'none', autoCorrect: false }}>
      <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1 }}>
        <GroupedGlassSheet>
          {rows.map(option => <GroupedGlassRow key={option.id} testID={`${p}-target-option-${option.id}`} selected={option.id === target}
            accessibilityLabel={option.label} onPress={() => choose(option.id)} style={rowStyle}><Text style={form.body}>{option.label}</Text></GroupedGlassRow>)}
          {needle && !rows.length ? <View style={rowStyle}><Text testID={`${p}-target-no-match`} style={form.help}>{translate('agents:editor.noMatch')}</Text></View> : null}
          <GroupedGlassRow testID={`${p}-target-option-${MANUAL_TARGET}`} selected={target === MANUAL_TARGET}
            accessibilityLabel={manualLabel} onPress={() => choose(MANUAL_TARGET)} style={rowStyle}><Text style={form.body}>{manualLabel}</Text></GroupedGlassRow>
        </GroupedGlassSheet>
      </ScrollView>
    </SettingsPickerSheet> : null}
  </SettingsField>;
}
