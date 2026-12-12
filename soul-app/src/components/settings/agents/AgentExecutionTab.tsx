import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AGENT_BACKENDS, AGENT_CONTEXT_SCOPES, AGENT_DEDICATED_PURPOSES, type OverrideField } from '../../../../../packages/wire-schema/src/agent_profile';
import { SettingsField, SettingsFormGroup, SettingsInput } from '../SettingsFormParts';
import { SettingsOptionRow, useSettingsPickerHeight } from '../SettingsOptionRow';
import { SettingsSection } from '../SettingsSection';
import { SettingsSegmentedControl } from '../SettingsSegmentedControl';
import { AgentModelField } from './AgentModelField';
import { AgentScopedField } from './AgentScopedField';
import type { AgentScopes } from './useAgentScopes';

export function AgentExecutionTab({ scopes }: { scopes: AgentScopes }) {
  const { t: translate } = useTranslation();
  const { editor, presets } = scopes;
  const pickerHeight = useSettingsPickerHeight();
  const { draft } = editor;
  if (!draft) return null;
  const label = (name: string) => translate(`agents:profile.execution.${name}`);
  const unset = label('followNode');
  const field = (key: OverrideField, name: string, control: ReactNode) => <AgentScopedField field={key} scopes={scopes}>
    {pill => <SettingsField label={label(name)} trailing={pill}>{control}</SettingsField>}
  </AgentScopedField>;
  const choice = (key: OverrideField, name: string, selected: string | null, values: readonly string[], change: (next: string | null) => void) =>
    field(key, name, <SettingsOptionRow label={label(name)} pickerMode="picker" truncateSelected selected={selected ?? ''} emptyLabel={unset}
      options={[{ id: '', label: unset }, ...values.map(value => ({ id: value, label: value }))]} onSelect={value => change(value || null)}/>);
  const flag = (key: OverrideField, id: string, name: string, selected: boolean | null, change: (next: boolean | null) => void) =>
    field(key, name, <SettingsSegmentedControl id={id} value={selected === null ? 'unset' : selected ? 'on' : 'off'}
      options={(['unset', 'on', 'off'] as const).map(value => ({ value, label: value === 'unset' ? unset : label(value), accessibilityLabel: `${label(name)}: ${value === 'unset' ? unset : label(value)}` }))}
      onChange={value => change(value === 'unset' ? null : value === 'on')}/>);

  return <SettingsSection id="agent-execution" title="" flattened fullWidthChildIndexes={[0, 1]}>
    <SettingsFormGroup>
      <AgentScopedField field="default_preset" scopes={scopes}>
        {pill => <AgentModelField testID="agent-model-default" label={label('model')} value={draft.default_preset ?? ''} emptyLabel={translate('agents:unassigned')}
          presets={presets} trailing={pill} onChange={presetId => editor.change({ default_preset: presetId || null })}/>}
      </AgentScopedField>
      {choice('backend', 'backend', draft.backend, AGENT_BACKENDS, backend => editor.change({ backend }))}
      {field('max_turns', 'maxTurns', <SettingsInput label="" accessibilityLabel={label('maxTurns')} keyboardType="number-pad" inputStyle={{ minHeight: pickerHeight }} placeholder={unset}
        value={draft.max_turns === null ? '' : String(draft.max_turns)}
        onChangeText={text => { const digits = text.replace(/\D/g, ''); editor.change({ max_turns: digits ? Number(digits) : null }); }}/>)}
      {field('context_scope', 'contextScope', <SettingsSegmentedControl id="agent-context-scope" value={draft.context_scope ?? 'unset'}
        options={['unset', ...AGENT_CONTEXT_SCOPES].map(value => ({ value, label: value === 'unset' ? unset : value }))}
        onChange={value => editor.change({ context_scope: value === 'unset' ? null : value })}/>)}
      {choice('dedicated_purpose', 'dedicatedPurpose', draft.dedicated_purpose, AGENT_DEDICATED_PURPOSES, dedicated_purpose => editor.change({ dedicated_purpose }))}
    </SettingsFormGroup>
    <SettingsFormGroup>
      {flag('claude_auto_memory_enabled', 'agent-auto-memory', 'autoMemory', draft.claude_auto_memory_enabled, claude_auto_memory_enabled => editor.change({ claude_auto_memory_enabled }))}
      {flag('requires_trusted_execution', 'agent-trusted-execution', 'trustedExecution', draft.requires_trusted_execution, requires_trusted_execution => editor.change({ requires_trusted_execution }))}
    </SettingsFormGroup>
  </SettingsSection>;
}
