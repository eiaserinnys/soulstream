import { useTranslation } from 'react-i18next';
import { useState } from 'react';
import { Text, View } from 'react-native';
import type { McpType } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import type { Unit } from '../../../../../packages/wire-schema/src/agent_profile_mcp_definition';
import { useTokens } from '../../../theme';
import { GroupedGlassRow, GroupedGlassSheet } from '../../planner/GroupedGlassSheet';
import { SettingsAction, SettingsField, SettingsFormGroup, SettingsInput, SettingsToggleRow, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsPickerSheet, SettingsPickerTrigger } from '../SettingsOptionRow';
import { SettingsSegmentedControl } from '../SettingsSegmentedControl';
import { McpServerValueRow } from './McpServerValueRow';
import type { McpAddKind, McpServerDraft } from './useMcpServerEditor';

/** 서버 정의: 전송 방식, 주소나 명령, 값 행, 타임아웃과 도구 목록 캐시. */
export function McpServerDefinition({ value, secretNames, problemOf, onChange, onAdd, onUpdateUnit, onRemoveUnit }: {
  value: McpServerDraft;
  secretNames: string[];
  problemOf(unit: Unit): string | null;
  onChange(next: Partial<McpServerDraft>): void;
  onAdd(kind: McpAddKind): void;
  onUpdateUnit(id: string, change: (unit: Unit) => Unit): void;
  onRemoveUnit(id: string): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const [typeSheet, setTypeSheet] = useState(false);
  const [addKind, setAddKind] = useState<McpAddKind>(value.type === 'stdio' ? 'env' : 'header');
  const stdio = value.type === 'stdio';
  const effectiveKind: McpAddKind = stdio ? 'env' : addKind === 'env' ? 'header' : addKind;
  const types: McpType[] = ['streamable_http', 'sse', 'stdio'];
  const setConfig = (key: string, next: unknown) => {
    const config = { ...value.config };
    if (key === 'command' && typeof next === 'string' && next) delete config.full_command;
    if (next === '' || next === undefined) delete config[key];
    else config[key] = next;
    onChange({ config });
  };
  const args = Array.isArray(value.config.args) ? value.config.args.map(String) : [];

  return <SettingsFormGroup title={translate('mcp:connectionAndAuth')}>
    <SettingsField label={translate('mcp:transport')}>
      <SettingsPickerTrigger testID="mcp-server-type" accessibilityLabel={translate('mcp:transport')}
        onPress={() => setTypeSheet(true)} chevronStyle={styles.body}>
        <Text style={styles.body}>{value.type}</Text>
      </SettingsPickerTrigger>
    </SettingsField>
    {stdio ? <>
      <SettingsInput variant="code" label="command" testID="mcp-server-command"
        value={String(value.config.command ?? '')} onChangeText={command => setConfig('command', command)}/>
      <SettingsInput variant="code" multiline label={translate('mcp:args')} testID="mcp-server-args"
        value={args.join('\n')} onChangeText={text => setConfig('args', text ? text.split('\n') : [])}/>
      <SettingsInput variant="code" label="cwd" testID="mcp-server-cwd"
        value={String(value.config.cwd ?? '')} onChangeText={cwd => setConfig('cwd', cwd)}/>
    </> : <SettingsInput variant="code" label="URL" testID="mcp-server-url"
      value={value.url} onChangeText={url => onChange({ url })}/>}
    {value.units.map((unit, index) => <McpServerValueRow key={unit.id} unit={unit} index={index} secretNames={secretNames}
      problem={problemOf(unit)} onChange={next => onUpdateUnit(unit.id, () => next)} onRemove={() => onRemoveUnit(unit.id)}/>)}
    <View style={{ gap: t.spacing.sm }}>
      {stdio ? null : <SettingsSegmentedControl id="mcp-server-add-kind" intrinsicOptions value={effectiveKind}
        onChange={next => setAddKind(next)} options={[
          { value: 'header', label: translate('mcp:header') },
          { value: 'bearer', label: 'Bearer' },
          { value: 'query', label: translate('mcp:query') },
        ]}/>}
      <View style={{ flexDirection: 'row' }}>
        <Text style={[styles.label, { flex: 1, minWidth: 0 }]}>{stdio ? translate('mcp:environmentVariable') : translate('mcp:authType')}</Text>
        <SettingsAction onPress={() => onAdd(effectiveKind)} label={translate('mcp:addRow')} testID="mcp-server-add-row"/>
      </View>
    </View>
    <SettingsInput keyboardType="number-pad" label={translate('mcp:timeout')} testID="mcp-server-timeout"
      value={String(value.config.timeout ?? '')} onChangeText={text => setConfig('timeout', text ? Number(text) : undefined)}/>
    <SettingsToggleRow label={translate('mcp:cacheToolList')} testID="mcp-server-cache-tools"
      value={Boolean(value.config.cache_tools_list)} onValueChange={checked => setConfig('cache_tools_list', checked)} divider={false}/>
    {typeSheet ? <SettingsPickerSheet title={translate('mcp:transport')} onClose={() => setTypeSheet(false)}
      testID="mcp-server-type-sheet" closeTestID="mcp-server-type-close">
      <GroupedGlassSheet>{types.map(type => <GroupedGlassRow key={type} testID={`mcp-server-type-option-${type}`}
        selected={type === value.type} accessibilityLabel={type} onPress={() => { onChange({ type }); setTypeSheet(false); }}
        style={{ padding: t.cardLayout.padding }}>
        <Text style={styles.body}>{type}</Text>
      </GroupedGlassRow>)}</GroupedGlassSheet>
    </SettingsPickerSheet> : null}
  </SettingsFormGroup>;
}
