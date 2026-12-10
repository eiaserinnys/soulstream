import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import {
  AGENT_BACKENDS, AGENT_CONTEXT_SCOPES, AGENT_DEDICATED_PURPOSES, CLAUDE_PERMISSION_MODES, type OverrideField,
} from '../../../../../packages/wire-schema/src/agent_profile';
import { nodeUnion, placedNodeIds, withOverride } from '../../../../../packages/wire-schema/src/agent_profile_overrides';
import { useTokens } from '../../../theme';
import { SettingsInput, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsOptionRow, useSettingsPickerHeight } from '../SettingsOptionRow';
import { SettingsDivider } from '../SettingsSection';
import { SettingsSegmentedControl } from '../SettingsSegmentedControl';
import { AgentModelField } from './AgentModelField';
import { AgentNodeRow } from './AgentNodeRow';
import { AgentToolList } from './AgentToolList';
import type { AgentScopes } from './useAgentScopes';

const ENUM_OPTIONS: Partial<Record<OverrideField, readonly string[]>> = {
  backend: AGENT_BACKENDS,
  context_scope: AGENT_CONTEXT_SCOPES,
  dedicated_purpose: AGENT_DEDICATED_PURPOSES,
  claude_permission_mode: CLAUDE_PERMISSION_MODES,
};
const BOOLEAN_FIELDS: readonly OverrideField[] = ['claude_auto_memory_enabled', 'requires_trusted_execution'];
const TOOL_LIST_NAMES: Partial<Record<OverrideField, string>> = {
  allowed_tools: 'allowed',
  disallowed_tools: 'disallowed',
  always_load_tools: 'always-load',
};

/** 배치 노드마다 한 줄. 고른 값은 초안의 그 노드 덮어쓰기가 되고, 「기본값 따름」은 그 키를 지운다. */
export function AgentOverrideRows({ field, label, scopes }: { field: OverrideField; label: string; scopes: AgentScopes }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const draft = scopes.editor.draft!;
  const nodeIds = placedNodeIds(draft.node_bindings);
  return <View testID={`agent-scope-rows-${field}`} accessibilityLabel={translate('agents:scope.rows', { field: label })} style={{ gap: t.spacing.md, paddingTop: t.uiSpacing.xs, paddingBottom: t.spacing.md }}>
    {nodeIds.length === 0 ? <Text style={styles.help}>{translate('agents:assembly.noPlacedNodes')}</Text>
      : nodeIds.map(nodeId => <View key={`${draft.agent_id}:${nodeId}`} testID={`agent-scope-row-${field}-${nodeId}`} style={{ gap: t.spacing.sm }}>
        <SettingsDivider/>
        <AgentNodeRow variant="field" nodeId={nodeId} connected={scopes.connectedNodeIds.includes(nodeId)}
          control={<NodeControl field={field} nodeId={nodeId} name={translate('agents:scope.nodeField', { node: nodeId, field: label })} scopes={scopes}/>}/>
      </View>)}
  </View>;
}

function NodeControl({ field, nodeId, name, scopes }: { field: OverrideField; nodeId: string; name: string; scopes: AgentScopes }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const draft = scopes.editor.draft!;
  const pickerHeight = useSettingsPickerHeight();
  const { presets } = scopes;
  const value = draft.node_bindings.find(binding => binding.node_id === nodeId)?.overrides?.[field];
  const follow = translate('agents:scope.followDefault');
  const id = `agent-scope-${field}-${nodeId}`;
  const set = (next: unknown) => scopes.editor.change({ node_bindings: withOverride(draft.node_bindings, nodeId, field, next) });
  const segments = <T extends string>(selected: T, options: [T, string][], change: (next: T) => void) =>
    <SettingsSegmentedControl<T> id={id} intrinsicOptions value={selected}
      options={options.map(([option, text]) => ({ value: option, label: text, accessibilityLabel: `${name}: ${text}` }))} onChange={change}/>;

  if (field === 'default_preset') {
    const presetId = (value as string | undefined) ?? '';
    const connected = scopes.connectedNodeIds.includes(nodeId);
    const union = connected && presets.failedNodeIds.includes(nodeId)
      ? { ...nodeUnion(presets, nodeId, false, presetId), failedNodeIds: [nodeId] }
      : nodeUnion(presets, nodeId, connected, presetId);
    return <View style={{ paddingTop: t.spacing.xs }}><AgentModelField single testID={`agent-scope-model-${nodeId}`} label={name} value={presetId} emptyLabel={follow}
      presets={union} onChange={next => set(next || undefined)}/></View>;
  }
  if (field === 'max_turns') {
    return <SettingsInput label="" accessibilityLabel={name} keyboardType="number-pad" inputStyle={{ minHeight: pickerHeight }} placeholder={follow} value={value === undefined ? '' : String(value)}
      onChangeText={text => { const digits = text.replace(/\D/g, ''); set(digits ? Number(digits) : undefined); }}/>;
  }
  const toolList = TOOL_LIST_NAMES[field];
  if (toolList) {
    const items = value as string[] | undefined;
    return <View style={{ gap: t.spacing.sm }}>
      {segments<'unset' | 'custom'>(items === undefined ? 'unset' : 'custom', [['unset', follow], ['custom', translate('agents:scope.custom')]],
        next => set(next === 'unset' ? undefined : items ?? [...draft[field as 'allowed_tools'] ?? []]))}
      {items === undefined ? null : <AgentToolList name={`${toolList}-${nodeId}`} label={name} items={items} onChange={set}/>}
    </View>;
  }
  if (BOOLEAN_FIELDS.includes(field)) {
    return segments<'unset' | 'on' | 'off'>(value === undefined ? 'unset' : value ? 'on' : 'off',
      [['unset', follow], ['on', translate('agents:profile.execution.on')], ['off', translate('agents:profile.execution.off')]],
      next => set(next === 'unset' ? undefined : next === 'on'));
  }
  return <SettingsOptionRow label={name} pickerMode="picker" truncateSelected selected={(value as string | undefined) ?? ''} emptyLabel={follow}
    options={[{ id: '', label: follow }, ...ENUM_OPTIONS[field]!.map(option => ({ id: option, label: option }))]} onSelect={next => set(next || undefined)}/>;
}
