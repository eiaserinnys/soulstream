import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, TouchableOpacity, View } from 'react-native';
import { CLAUDE_PERMISSION_MODES, type AgentProfileToolLimits } from '../../../../../packages/wire-schema/src/agent_profile';
import { useTokens } from '../../../theme';
import { SettingsField, SettingsFormGroup, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsOptionRow } from '../SettingsOptionRow';
import { SettingsSection } from '../SettingsSection';
import { SettingsSegmentedControl } from '../SettingsSegmentedControl';
import { AgentScopedField } from './AgentScopedField';
import { AgentToolList } from './AgentToolList';
import type { AgentScopes } from './useAgentScopes';

type ListField = keyof Pick<AgentProfileToolLimits, 'allowed_tools' | 'disallowed_tools' | 'always_load_tools'>;
const LISTS: { name: string; field: ListField; label: 'allowed' | 'disallowed' | 'alwaysLoad' }[] = [
  { name: 'allowed', field: 'allowed_tools', label: 'allowed' },
  { name: 'disallowed', field: 'disallowed_tools', label: 'disallowed' },
  { name: 'always-load', field: 'always_load_tools', label: 'alwaysLoad' },
];

export function AgentToolsTab({ scopes }: { scopes: AgentScopes }) {
  const { editor } = scopes;
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const { draft } = editor;
  if (!draft) return null;
  const label = (key: string) => translate(`agents:profile.toolLimit.${key}`);
  const unset = label('followNode');

  return <SettingsSection id="agent-tools" title="" flattened fullWidthChildIndexes={[0, 1, 2, 3]}>
    <SettingsFormGroup>
      <View>
        <Text style={styles.help}>{label('summary')}</Text>
        <TouchableOpacity testID="agent-tools-details" accessibilityRole="button" accessibilityState={{ expanded: detailsOpen }} aria-expanded={detailsOpen}
          onPress={() => setDetailsOpen(open => !open)} style={{ minHeight: t.hitTarget.min, minWidth: t.hitTarget.min, justifyContent: 'center', alignSelf: 'flex-start' }}>
          <Text style={[styles.body, { color: t.colors.link }]}>{label('details')}</Text>
        </TouchableOpacity>
        {detailsOpen ? <Text selectable style={styles.help}>{label('scope')}</Text> : null}
      </View>
      <AgentScopedField field="claude_permission_mode" scopes={scopes}>
        {pill => <SettingsField label={label('permissionMode')} trailing={pill}>
          <SettingsOptionRow label={label('permissionMode')} pickerMode="picker" truncateSelected selected={draft.claude_permission_mode ?? ''} emptyLabel={unset}
            options={[{ id: '', label: unset }, ...CLAUDE_PERMISSION_MODES.map(mode => ({ id: mode, label: mode }))]}
            onSelect={mode => editor.change({ claude_permission_mode: mode || null })}/>
        </SettingsField>}
      </AgentScopedField>
    </SettingsFormGroup>
    {LISTS.map(({ name, field, label: key }) => {
      const items = draft[field];
      const change = (next: string[] | null) => editor.change({ [field]: next });
      return <SettingsFormGroup key={name}>
        <AgentScopedField field={field} scopes={scopes}>
          {pill => <>
            <SettingsField label={label(key)} trailing={pill}>
              <SettingsSegmentedControl id={`agent-tools-${name}`} value={items === null ? 'unset' : 'custom'}
                options={(['unset', 'custom'] as const).map(value => ({ value, label: value === 'unset' ? unset : label('custom'), accessibilityLabel: `${label(key)}: ${value === 'unset' ? unset : label('custom')}` }))}
                onChange={value => change(value === 'unset' ? null : items ?? [])}/>
            </SettingsField>
            {items === null ? null : <AgentToolList name={name} label={label(key)} items={items} onChange={change}/>}
          </>}
        </AgentScopedField>
      </SettingsFormGroup>;
    })}
  </SettingsSection>;
}
