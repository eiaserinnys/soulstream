import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { useTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { SettingsSaveResult } from '../SettingsAdminStates';
import { SettingsAction, SettingsFormGroup, SettingsNotice, settingsPanelPage, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsPageScroll } from '../SettingsPageScroll';
import { SettingsSection } from '../SettingsSection';
import { SettingsSegmentedControl } from '../SettingsSegmentedControl';
import type { SettingsAgentsDestination } from '../SettingsWorkspaceContext';
import { AgentExecutionTab } from './AgentExecutionTab';
import { AgentOverviewTab, AgentPortraitField } from './AgentOverviewTab';
import { AgentFace, useIdentifierStyle } from './agentParts';
import type { AgentDirectory } from './useAgentDirectory';
import type { AgentEditor, AgentEditorTab } from './useAgentEditor';
import type { AgentModelPresets } from './useAgentModelPresets';

export function AgentDetail({ serverUrl, destination, directory, editor, presets }: {
  serverUrl: string;
  destination: SettingsAgentsDestination;
  directory: AgentDirectory;
  editor: AgentEditor;
  presets: AgentModelPresets;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const identifier = useIdentifierStyle();
  const page = { ...settingsPanelPage(t, false), testID: 'settings-agent-detail-scroll' };

  if (destination.kind !== 'editor' && directory.profiles) return <SettingsPageScroll {...page}>
    <SettingsNotice text={translate('agents:profile.empty')}/>
  </SettingsPageScroll>;

  const agentId = destination.kind === 'editor' ? destination.agentId : undefined;
  const nodeAgentId = editor.nodeAgentId;
  const nodeAgent = directory.nodeAgents.find(agent => agent.id === nodeAgentId);
  const profile = editor.saved ?? directory.profiles?.find(item => item.agent_id === agentId);
  const id = nodeAgentId ?? agentId ?? editor.draft?.agent_id ?? '';
  const title = nodeAgentId ? nodeAgent?.name ?? nodeAgentId
    : profile ? profile.name || translate('agents:editor.newAgent') : agentId ?? '';
  const places = nodeAgentId ? nodeAgent?.nodeIds.length : profile?.node_bindings.length;
  const savedUrl = editor.savedPortraitUrl(id, nodeAgentId ? !!nodeAgent?.hasPortrait : !!profile?.has_portrait);
  const tabs: AgentEditorTab[] = ['overview', 'execution'];
  const tab = nodeAgentId ? 'overview' : editor.tab;
  const pending = destination.kind !== 'editor' || editor.loading;
  const deletable = !pending && !nodeAgentId && tab === 'overview' && !!editor.draft;

  const body = () => {
    if (pending) return <SettingsSection id="agent-pending" title="" flattened>
      <SettingsFormGroup>
        <Text style={[styles.label, { marginBottom: 0 }]}>{translate(tab === 'overview' ? 'agents:profile.agentId' : 'agents:profile.execution.model')}</Text>
        {editor.errors.length
          ? <View style={styles.actions}><SettingsAction testID="agent-reread" label={translate('agents:editor.retry')} onPress={editor.reload}/></View>
          : <FrameLoading testID="agent-loading" inline text={translate('accounts:common.loading')}/>}
      </SettingsFormGroup>
    </SettingsSection>;
    if (nodeAgentId) return <SettingsSection id="agent-node-overview" title="" flattened>
      <SettingsFormGroup><AgentPortraitField serverUrl={serverUrl} editor={editor} name={title} savedUrl={savedUrl}/></SettingsFormGroup>
    </SettingsSection>;
    return tab === 'overview'
      ? <AgentOverviewTab serverUrl={serverUrl} editor={editor} presets={presets} savedUrl={savedUrl}/>
      : <AgentExecutionTab editor={editor} presets={presets}/>;
  };

  return <SettingsPageScroll {...page}>
    <View testID="agent-detail-head" style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.md, minHeight: t.avatarSize.session }}>
      <AgentFace serverUrl={serverUrl} uri={savedUrl} name={title} large/>
      <View style={styles.grow}>
        {title ? <Text style={[t.foundation.typography.section, { color: t.colors.textPrimary }]}>{title}</Text> : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: t.spacing.sm }}>
          {id ? <Text selectable style={[identifier, { color: t.colors.textMuted }]}>{id}</Text> : null}
          {places === undefined ? null : <Text style={[t.foundation.typography.meta, { color: t.colors.textMuted }]}>{translate('agents:editor.runsOn', { count: places })}</Text>}
        </View>
      </View>
    </View>
    <SettingsSegmentedControl<AgentEditorTab> id="agent-tab" value={tab} onChange={editor.setTab}
      options={tabs.map(value => ({ value, label: translate(`agents:editor.tab.${value}`), dot: !!editor.changes[value], disabled: !!nodeAgentId && value !== 'overview' }))}/>
    {body()}
    <SettingsSaveResult testID="agent" savedText={editor.notice ?? undefined} conflictText={translate('agents:profile.conflict')} reloadLabel={translate('agents:reloadLatest')}
      style={deletable ? { marginTop: -t.spacing.xxl, marginBottom: t.spacing.xxl } : undefined}
      setting={{ errors: editor.errors, conflict: editor.conflict, saved: !!editor.notice, reload: editor.reload }}/>
    {deletable ? <View style={styles.actions}>
      <SettingsAction testID="agent-delete" label={translate('agents:editor.delete')} blocked={editor.saving || editor.conflict} onPress={editor.confirmDelete}/>
    </View> : null}
  </SettingsPageScroll>;
}
