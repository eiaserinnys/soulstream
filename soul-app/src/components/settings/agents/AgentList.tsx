import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { useDuoSideBand } from '../../../navigation/duoSideBand';
import { useTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { GlassButton } from '../../GlassSurface';
import { SettingsAction, SettingsInput, SettingsListRow, SettingsNotice, settingsPanelPage, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsPageScroll } from '../SettingsPageScroll';
import { SettingsSection } from '../SettingsSection';
import type { SettingsAgentsDestination } from '../SettingsWorkspaceContext';
import { AgentFace, AgentNodeDots, useIdentifierStyle } from './agentParts';
import type { AgentDirectory } from './useAgentDirectory';
import { useSavedPortraitUrl } from './useAgentEditor';

export function AgentList({ serverUrl, directory, hidden, selected, onSelect }: {
  serverUrl: string;
  directory: AgentDirectory;
  hidden: boolean;
  selected: SettingsAgentsDestination | null;
  onSelect(next: SettingsAgentsDestination): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const identifier = useIdentifierStyle();
  const duo = useDuoSideBand();
  const savedPortraitUrl = useSavedPortraitUrl();
  const [query, setQuery] = useState('');
  const needle = query.trim().toLocaleLowerCase();
  const matches = (id: string, name: string) => !needle || `${name}\n${id}`.toLocaleLowerCase().includes(needle);
  const profiles = directory.profiles?.filter(profile => matches(profile.agent_id, profile.name)) ?? [];
  const nodeAgents = directory.nodeAgents.filter(agent => matches(agent.id, agent.name));
  const search = directory.profiles
    ? translate('agents:editor.search', { count: directory.profiles.length + directory.nodeAgents.length })
    : translate('app-settings:settingsOptionRow.search');
  const chosen = selected?.kind === 'editor' ? selected : null;
  const dots = (nodeIds: string[]) => <AgentNodeDots nodes={nodeIds.map(nodeId => ({ label: nodeId, state: directory.nodeIds?.includes(nodeId) ? 'on' : 'off' }))}/>;
  const row = (kind: 'profile' | 'node', id: string, name: string, hasPortrait: boolean, nodeIds: string[], last: boolean) =>
    <SettingsListRow key={id} testID={`agent-row-${id}`} title={name} detail={id} detailStyle={identifier} divider={!last}
      selected={(kind === 'profile' ? chosen?.agentId : chosen?.nodeAgentId) === id}
      leading={<AgentFace serverUrl={serverUrl} uri={savedPortraitUrl(id, hasPortrait)} name={name}/>}
      trailing={dots(nodeIds)}
      onPress={() => onSelect(kind === 'profile' ? { kind: 'editor', agentId: id } : { kind: 'editor', nodeAgentId: id })}/>;

  return <SettingsPageScroll {...settingsPanelPage(t, hidden)} testID="settings-agents-list-scroll">
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm }}>
      <View style={styles.grow}>
        <SettingsInput label="" accessibilityLabel={search} placeholder={search} value={query} onChangeText={setQuery} autoCapitalize="none" autoCorrect={false}/>
      </View>
      {!duo ? <View style={{ marginRight: -(t.hitTarget.min - t.foundation.iconFrame.compact) / 2 }}>
        <GlassButton testID="agent-create" iconOnly size="compact" borderRadius={t.foundation.radius.capsule} accessibilityLabel={translate('agents:editor.newAgent')} onPress={() => onSelect({ kind: 'editor' })}>
          {({ contentColor }) => <Ionicons name="add" size={t.iconSize.standard} color={contentColor}/>}
        </GlassButton>
      </View> : null}
    </View>
    {directory.error ? <View style={{ gap: t.spacing.sm }}>
      <Text accessibilityRole="alert" selectable style={styles.errorHelp}>{directory.error}</Text>
      <View style={styles.actions}><SettingsAction testID="agents-retry" label={translate('agents:editor.retry')} onPress={() => void directory.reload()}/></View>
    </View> : null}
    {directory.profiles || !directory.error ? <SettingsSection id="agent-profiles" title="" flattened>
      {!directory.profiles ? <View style={{ padding: t.cardLayout.padding }}><FrameLoading testID="agents-loading" inline text={translate('accounts:common.loading')}/></View>
        : profiles.length ? <View>{profiles.map((profile, index) => row('profile', profile.agent_id, profile.name, profile.has_portrait, (profile.node_bindings ?? []).map(binding => binding.node_id), index === profiles.length - 1))}</View>
          : <View style={{ padding: t.cardLayout.padding }}><SettingsNotice text={translate(needle ? 'agents:editor.noMatch' : 'agents:profile.empty')}/></View>}
    </SettingsSection> : null}
    {nodeAgents.length ? <View style={{ gap: t.spacing.sm }}>
      <Text style={styles.heading}>{translate('agents:profile.nodeSettings')}</Text>
      <SettingsSection id="agent-node-profiles" title="" flattened>
        <View>{nodeAgents.map((agent, index) => row('node', agent.id, agent.name, agent.hasPortrait, agent.nodeIds, index === nodeAgents.length - 1))}</View>
      </SettingsSection>
    </View> : null}
  </SettingsPageScroll>;
}
