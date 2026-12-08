import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, Text, View } from 'react-native';
import { describePresetNodes, type UnionPreset } from '../../../../../packages/wire-schema/src/agent_profile';
import type { ModelPresetAvailability } from '../../../../../packages/soul-ui/src/lib/model-preset-availability';
import { useTokens } from '../../../theme';
import { AppModalSurface } from '../../AppModalSurface';
import { FrameLoading } from '../../FrameLoading';
import { GlassButton } from '../../GlassSurface';
import { GroupedGlassRow, GroupedGlassSheet } from '../../planner/GroupedGlassSheet';
import { formatModelPresetMeta } from '../../sheets/newSessionSelection';
import { SettingsAction, SettingsInput, useSettingsFormStyles } from '../SettingsFormParts';
import { AgentNodeDots, useIdentifierStyle } from './agentParts';
import type { AgentModelPresets } from './useAgentModelPresets';

export function AgentModelField({ testID, label, value, emptyLabel, presets, onChange }: {
  testID: string;
  label: string;
  value: string;
  emptyLabel: string;
  presets: AgentModelPresets;
  onChange(presetId: string): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const identifier = useIdentifierStyle();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const describe = describePresetNodes<ModelPresetAvailability>({
    reasonOf: formatModelPresetMeta,
    absent: translate('agents:editor.model.absent'),
    available: translate('agents:editor.model.available'),
    unavailable: translate('agents:editor.model.unavailable'),
    allAvailable: translate('agents:editor.model.allAvailable', { nodes: presets.nodeIds.join(', ') }),
  });
  const all = presets.groups.flatMap(group => group.presets);
  const selected = all.find(preset => preset.id === value);
  const status = selected ? describe.summary(selected)
    : value && !presets.loading && presets.nodeIds.length > 0 ? translate('agents:editor.model.missing') : null;
  const needle = query.trim().toLocaleLowerCase();
  const groups = presets.groups
    .map(group => ({ ...group, presets: group.presets.filter(preset => !needle || `${preset.id}\n${preset.label}`.toLocaleLowerCase().includes(needle)) }))
    .filter(group => group.presets.length > 0);
  const search = translate('agents:editor.search', { count: all.length });
  const rowStyle = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: t.spacing.sm, padding: t.cardLayout.padding };
  const choose = (presetId: string) => { onChange(presetId); setOpen(false); };
  const option = (preset: UnionPreset<ModelPresetAvailability>) => {
    const reason = describe.reason(preset);
    return <GroupedGlassRow key={preset.id} testID={`agent-model-option-${preset.id}`} selected={preset.id === value}
      accessibilityLabel={[preset.id, preset.label !== preset.id ? preset.label : null, reason].filter(Boolean).join(' · ')}
      onPress={() => choose(preset.id)} style={rowStyle}>
      <View style={styles.grow}>
        <Text style={[identifier, { color: t.colors.textPrimary }]}>{preset.id}</Text>
        {preset.label !== preset.id ? <Text style={styles.help}>{preset.label}</Text> : null}
        {reason ? <Text style={styles.help}>{reason}</Text> : null}
      </View>
      <AgentNodeDots nodes={preset.nodes.map(node => ({ label: `${node.nodeId}: ${describe.text(node)}`, state: describe.state(node) }))}/>
    </GroupedGlassRow>;
  };

  return <View style={{ gap: t.spacing.xs }}>
    <Text style={[styles.label, { marginBottom: 0 }]}>{label}</Text>
    <GlassButton testID={testID} variant="paper" borderRadius={t.radius.floor} padding={{ horizontal: t.spacing.xs }} contentStyle={{ justifyContent: 'space-between' }}
      accessibilityLabel={`${label}: ${value || emptyLabel}`} onPress={() => { setQuery(''); setOpen(true); }}>
      <Text numberOfLines={1} style={[value ? [identifier, { color: t.colors.textPrimary }] : styles.body, { flexShrink: 1 }]}>{value || emptyLabel}</Text>
      <Text aria-hidden accessibilityElementsHidden importantForAccessibility="no" style={styles.body}>⌄</Text>
    </GlassButton>
    {status ? <Text style={styles.help}>{status}</Text> : null}
    {open ? <AppModalSurface visible modalId="modal_card_assignment" variant="expanded" presentationStyle="pageSheet" onRequestClose={() => setOpen(false)}>
      <View testID="agent-model-sheet" style={{ flex: 1, padding: t.cardLayout.padding, gap: t.spacing.md }}>
        <Text style={styles.heading}>{label}</Text>
        <SettingsInput label="" accessibilityLabel={search} placeholder={search} value={query} onChangeText={setQuery} autoCapitalize="none" autoCorrect={false}/>
        <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1 }} contentContainerStyle={{ gap: t.spacing.md }}>
          {!needle ? <GroupedGlassSheet>
            <GroupedGlassRow testID="agent-model-option-empty" selected={!value} accessibilityLabel={emptyLabel} onPress={() => choose('')} style={rowStyle}>
              <Text style={styles.body}>{emptyLabel}</Text>
            </GroupedGlassRow>
          </GroupedGlassSheet> : null}
          {groups.map(group => <View key={group.backend} style={{ gap: t.spacing.xs }}>
            <Text style={styles.label}>{group.backend}</Text>
            <GroupedGlassSheet>{group.presets.map(option)}</GroupedGlassSheet>
          </View>)}
          {presets.loading ? <FrameLoading inline text={translate('accounts:common.loading')}/> : null}
          {!presets.loading && groups.length === 0 && (needle || presets.failedNodeIds.length === 0)
            ? <Text style={styles.help}>{translate(presets.nodeIds.length === 0 ? 'agents:assignment.noNodes' : 'agents:editor.noMatch')}</Text> : null}
        </ScrollView>
        {presets.failedNodeIds.length > 0 ? <View style={{ gap: t.spacing.sm }}>
          <Text accessibilityRole="alert" style={styles.errorHelp}>{translate('agents:editor.model.loadFailed', { nodes: presets.failedNodeIds.join(', ') })}</Text>
          <View style={styles.actions}><SettingsAction testID="agent-model-retry" label={translate('agents:editor.retry')} onPress={presets.retry}/></View>
        </View> : null}
        {presets.nodeIds.length > 0 ? <Text style={styles.help}>{translate('agents:editor.model.legend', { nodes: presets.nodeIds.join(' · ') })}</Text> : null}
        <GlassButton testID="agent-model-close" accessibilityLabel={translate('ui:common.close')} onPress={() => setOpen(false)}><Text style={styles.body}>{translate('ui:common.close')}</Text></GlassButton>
      </View>
    </AppModalSurface> : null}
  </View>;
}
