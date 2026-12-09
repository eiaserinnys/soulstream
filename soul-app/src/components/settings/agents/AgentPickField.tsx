import { useState, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, Text, View } from 'react-native';
import { useTokens } from '../../../theme';
import { GroupedGlassRow, GroupedGlassSheet } from '../../planner/GroupedGlassSheet';
import { useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsPickerSheet, SettingsPickerTrigger } from '../SettingsOptionRow';
import { useIdentifierStyle } from './agentParts';

export interface AgentPickOption { id: string; label: string; disabled?: boolean }

/** 고르기 칸: 공용 고르기 칸을 누르면 찾기 칸이 있는 시트에서 하나를 고른다. 식별자 값은 고정폭으로 그린다. */
export function AgentPickField({ testID, label, selected, selectedLabel, options, identifiers = false, invalid = false, triggerRef, onSelect }: {
  testID: string;
  label: string;
  selected: string;
  selectedLabel: string;
  options: readonly AgentPickOption[];
  identifiers?: boolean;
  invalid?: boolean;
  triggerRef?: Ref<View>;
  onSelect(id: string): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const identifier = useIdentifierStyle();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const needle = query.trim().toLocaleLowerCase();
  const rows = options.filter(option => !needle || `${option.label}\n${option.id}`.toLocaleLowerCase().includes(needle));
  const search = translate('agents:editor.search', { count: options.length });
  const textStyle = [identifiers ? identifier : styles.body, { color: t.colors.textPrimary }];
  const empty = identifiers && !selected;
  const triggerStyle = empty ? [styles.body, { color: t.colors.textMuted }] : textStyle;
  return <View>
    <SettingsPickerTrigger testID={testID} triggerRef={triggerRef} accessibilityLabel={`${label}: ${selectedLabel}`} chevronStyle={styles.body}
      onPress={() => { setQuery(''); setOpen(true); }}>
      <Text numberOfLines={1} style={[triggerStyle, { flexShrink: 1 }, invalid && { color: t.colors.errorText }]}>{selectedLabel}</Text>
    </SettingsPickerTrigger>
    {open ? <SettingsPickerSheet title={label} testID={`${testID}-sheet`} closeTestID={`${testID}-close`} onClose={() => setOpen(false)}
      search={{ accessibilityLabel: search, placeholder: search, value: query, onChangeText: setQuery, autoCapitalize: 'none', autoCorrect: false }}>
      <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1 }}>
        {rows.length ? <GroupedGlassSheet>{rows.map(option => <GroupedGlassRow key={option.id} testID={`${testID}-option-${option.id}`} selected={option.id === selected}
          disabled={option.disabled} accessibilityLabel={option.label} style={{ padding: t.cardLayout.padding }}
          onPress={() => { onSelect(option.id); setOpen(false); }}>
          <Text style={[textStyle, option.disabled && { color: t.colors.textDisabled }]}>{option.label}</Text>
        </GroupedGlassRow>)}</GroupedGlassSheet> : <Text style={styles.help}>{translate('agents:editor.noMatch')}</Text>}
      </ScrollView>
    </SettingsPickerSheet> : null}
  </View>;
}
