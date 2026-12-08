import { useTranslation } from 'react-i18next';
import { AGENT_BACKENDS, AGENT_CONTEXT_SCOPES, AGENT_DEDICATED_PURPOSES } from '../../../../../packages/wire-schema/src/agent_profile';
import { SettingsField, SettingsFormGroup, SettingsInput } from '../SettingsFormParts';
import { SettingsOptionRow } from '../SettingsOptionRow';
import { SettingsSection } from '../SettingsSection';
import { SettingsSegmentedControl } from '../SettingsSegmentedControl';
import { AgentModelField } from './AgentModelField';
import type { AgentEditor } from './useAgentEditor';
import type { AgentModelPresets } from './useAgentModelPresets';

export function AgentExecutionTab({ editor, presets }: { editor: AgentEditor; presets: AgentModelPresets }) {
  const { t: translate } = useTranslation();
  const { draft } = editor;
  if (!draft) return null;
  const label = (name: string) => translate(`agents:profile.execution.${name}`);
  const unset = label('followNode');
  const choice = (name: string, selected: string | null, values: readonly string[], change: (next: string | null) => void) =>
    <SettingsField label={label(name)}>
      <SettingsOptionRow label={label(name)} pickerMode="picker" truncateSelected selected={selected ?? ''} emptyLabel={unset}
        options={[{ id: '', label: unset }, ...values.map(value => ({ id: value, label: value }))]} onSelect={value => change(value || null)}/>
    </SettingsField>;
  const flag = (id: string, name: string, selected: boolean | null, change: (next: boolean | null) => void) =>
    <SettingsField label={label(name)}>
      <SettingsSegmentedControl id={id} value={selected === null ? 'unset' : selected ? 'on' : 'off'}
        options={(['unset', 'on', 'off'] as const).map(value => ({ value, label: value === 'unset' ? unset : label(value), accessibilityLabel: `${label(name)}: ${value === 'unset' ? unset : label(value)}` }))}
        onChange={value => change(value === 'unset' ? null : value === 'on')}/>
    </SettingsField>;

  return <SettingsSection id="agent-execution" title="" flattened fullWidthChildIndexes={[0, 1]}>
    <SettingsFormGroup>
      <AgentModelField testID="agent-model-default" label={label('model')} value={draft.default_preset ?? ''} emptyLabel={translate('agents:unassigned')}
        presets={presets} onChange={presetId => editor.change({ default_preset: presetId || null })}/>
      {choice('backend', draft.backend, AGENT_BACKENDS, backend => editor.change({ backend }))}
      <SettingsInput label={label('maxTurns')} keyboardType="number-pad" placeholder={unset} value={draft.max_turns === null ? '' : String(draft.max_turns)}
        onChangeText={text => { const digits = text.replace(/\D/g, ''); editor.change({ max_turns: digits ? Number(digits) : null }); }}/>
      <SettingsField label={label('contextScope')}>
        <SettingsSegmentedControl id="agent-context-scope" value={draft.context_scope ?? 'unset'}
          options={['unset', ...AGENT_CONTEXT_SCOPES].map(value => ({ value, label: value === 'unset' ? unset : value }))}
          onChange={value => editor.change({ context_scope: value === 'unset' ? null : value })}/>
      </SettingsField>
      {choice('dedicatedPurpose', draft.dedicated_purpose, AGENT_DEDICATED_PURPOSES, dedicated_purpose => editor.change({ dedicated_purpose }))}
    </SettingsFormGroup>
    <SettingsFormGroup>
      {flag('agent-auto-memory', 'autoMemory', draft.claude_auto_memory_enabled, claude_auto_memory_enabled => editor.change({ claude_auto_memory_enabled }))}
      {flag('agent-trusted-execution', 'trustedExecution', draft.requires_trusted_execution, requires_trusted_execution => editor.change({ requires_trusted_execution }))}
    </SettingsFormGroup>
  </SettingsSection>;
}
