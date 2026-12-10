import { useTranslation } from 'react-i18next';
import { Fragment, useEffect, useRef, useState } from 'react';
import { Text, View, type TextInput } from 'react-native';
import type { McpType } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import type { DefinitionDraft, Unit } from '../../../../../packages/wire-schema/src/agent_profile_mcp_definition';
import { useTokens } from '../../../theme';
import { GroupedGlassRow, GroupedGlassSheet } from '../../planner/GroupedGlassSheet';
import { focusElement } from '../agents/agentParts';
import { SettingsAction, SettingsField, SettingsFormGroup, SettingsInput, SettingsToggleRow, useSettingsFormStyles } from '../SettingsFormParts';
import { focusRemoveButton } from '../SettingsOrderList';
import { SettingsPickerSheet, SettingsPickerTrigger } from '../SettingsOptionRow';
import { SettingsSegmentedControl } from '../SettingsSegmentedControl';
import { McpServerValueRow } from './McpServerValueRow';
import type { McpAddKind } from './useMcpServerEditor';

/** 서버 정의: 전송 방식, 주소나 명령, 값 행, 타임아웃과 도구 목록 캐시. */
export function McpServerDefinition({ value, secretNames, problemOf, onChange, onAdd, onUpdateUnit, onRemoveUnit, onReferenceRef, prefix = "mcp-server", embedded = false }: {
  embedded?: boolean;
  prefix?: string;
  value: DefinitionDraft;
  secretNames: string[];
  problemOf(unit: Unit): string | null;
  onChange(next: Partial<DefinitionDraft>): void;
  onAdd(kind: McpAddKind): void;
  onUpdateUnit(id: string, change: (unit: Unit) => Unit): void;
  onRemoveUnit(id: string): void;
  onReferenceRef?(index: number, input: TextInput | null): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const [typeSheet, setTypeSheet] = useState(false);
  const [addKind, setAddKind] = useState<McpAddKind>(value.type === 'stdio' ? 'env' : 'header');
  const removeHolders = useRef<(View | null)[]>([]);
  const addButton = useRef<View>(null);
  const removedAt = useRef<number | null>(null);
  useEffect(() => {
    if (removedAt.current === null) return;
    const index = removedAt.current;
    removedAt.current = null;
    if (!value.units.length) focusElement(addButton);
    else focusRemoveButton(removeHolders.current[Math.min(index, value.units.length - 1)] ?? null);
  }, [value.units.length]);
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

  const fields = <>
    <SettingsField label={translate('mcp:transport')}>
      <SettingsPickerTrigger testID={`${prefix}-type`} accessibilityLabel={translate('mcp:transport')}
        onPress={() => setTypeSheet(true)} chevronStyle={styles.body}>
        <Text style={styles.body}>{value.type}</Text>
      </SettingsPickerTrigger>
    </SettingsField>
    {stdio ? <Fragment key="address">
      <SettingsInput variant="code" label="command" testID={`${prefix}-command`}
        value={String(value.config.command ?? '')} onChangeText={command => setConfig('command', command)}/>
      <SettingsInput variant="code" multiline label={translate('mcp:args')} testID={`${prefix}-args`}
        value={args.join('\n')} onChangeText={text => setConfig('args', text ? text.split('\n') : [])}/>
      <SettingsInput variant="code" label="cwd" testID={`${prefix}-cwd`}
        value={String(value.config.cwd ?? '')} onChangeText={cwd => setConfig('cwd', cwd)}/>
    </Fragment> : <SettingsInput key="address" variant="code" label="URL" testID={`${prefix}-url`}
      value={value.url} onChangeText={url => onChange({ url })}/>}
    {value.units.map((unit, index) => <McpServerValueRow prefix={prefix} key={unit.id} unit={unit} index={index} secretNames={secretNames}
      problem={problemOf(unit)} onChange={next => onUpdateUnit(unit.id, () => next)}
      removeRef={node => { removeHolders.current[index] = node; }}
      referenceRef={node => onReferenceRef?.(index, node)}
      onRemove={() => { removedAt.current = index; onRemoveUnit(unit.id); }}/>)}
    <View style={{ gap: t.spacing.sm }}>
      {stdio ? null : <View>
        <Text style={styles.label}>{translate('mcp:authType')}</Text>
        <SettingsSegmentedControl id={`${prefix}-add-kind`} intrinsicOptions value={effectiveKind}
          onChange={next => setAddKind(next)} options={[
            { value: 'header', label: translate('mcp:header') },
            { value: 'bearer', label: 'Bearer' },
            { value: 'query', label: translate('mcp:query') },
          ]}/>
      </View>}
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
        <SettingsAction actionRef={addButton} onPress={() => onAdd(effectiveKind)} label={translate('mcp:addRow')} testID={`${prefix}-add-row`}/>
      </View>
    </View>
    <SettingsInput keyboardType="number-pad" label={translate('mcp:timeout')} testID={`${prefix}-timeout`}
      value={String(value.config.timeout ?? '')} onChangeText={text => setConfig('timeout', text ? Number(text) : undefined)}/>
    <SettingsToggleRow label={translate('mcp:cacheToolList')} testID={`${prefix}-cache-tools`}
      value={Boolean(value.config.cache_tools_list)} onValueChange={checked => setConfig('cache_tools_list', checked)} divider={false}/>
    {typeSheet ? <SettingsPickerSheet title={translate('mcp:transport')} onClose={() => setTypeSheet(false)}
      testID={`${prefix}-type-sheet`} closeTestID={`${prefix}-type-close`}>
      <GroupedGlassSheet>{types.map(type => <GroupedGlassRow key={type} testID={`${prefix}-type-option-${type}`}
        selected={type === value.type} accessibilityLabel={type} onPress={() => { onChange({ type }); setTypeSheet(false); }}
        style={{ padding: t.cardLayout.padding }}>
        <Text style={styles.body}>{type}</Text>
      </GroupedGlassRow>)}</GroupedGlassSheet>
    </SettingsPickerSheet> : null}
  </>;
  return embedded ? <View style={{ gap: t.spacing.md }}>{fields}</View>
    : <SettingsFormGroup title={translate('mcp:connectionAndAuth')}>{fields}</SettingsFormGroup>;
}
