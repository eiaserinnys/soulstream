import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTokens } from '../../../theme';
import { useSettingsWorkspace, type SettingsAgentsDestination, type SettingsWorkspaceState } from '../SettingsWorkspaceContext';
import { AgentDetail } from './AgentDetail';
import { AgentList } from './AgentList';
import { useAgentDirectory } from './useAgentDirectory';
import { useAgentEditor } from './useAgentEditor';
import { useAgentModelPresets } from './useAgentModelPresets';

interface Props { serverUrl: string; active: boolean }

export function AgentsSettingsSection(props: Props) {
  const workspace = useSettingsWorkspace();
  return workspace ? <AgentsWorkspace {...props} workspace={workspace}/> : null;
}

function AgentsWorkspace({ serverUrl, active, workspace }: Props & { workspace: SettingsWorkspaceState }) {
  const t = useTokens();
  const visible = active && (workspace.screenActive ?? true);
  const destination = workspace.destinations.agents;
  const setDestination = (next: SettingsAgentsDestination) => workspace.setDestination('agents', next);
  const directory = useAgentDirectory(serverUrl, visible);
  const presets = useAgentModelPresets(serverUrl, directory.nodeIds, visible);
  const editor = useAgentEditor({ serverUrl, visible, directory, destination, setDestination });
  const split = workspace.columns;
  const first = directory.profiles?.[0]?.agent_id;

  useEffect(() => {
    if (visible && split && destination.kind === 'list' && first) setDestination({ kind: 'editor', agentId: first });
  }, [visible, split, destination.kind, first]);

  const select = (next: SettingsAgentsDestination) => {
    const same = destination.kind === 'editor' && next.kind === 'editor'
      && destination.agentId === next.agentId && destination.nodeAgentId === next.nodeAgentId;
    if (!same) workspace.guard('agents', () => setDestination(next));
  };
  const listHidden = !split && destination.kind !== 'list';

  return <View testID="agents-panel" style={{ flex: 1, minHeight: 0, flexDirection: split ? 'row' : 'column' }}>
    <View testID="agents-list-pane" style={split
      ? { width: t.tabletShell.folderPane.minWidth, borderRightWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border }
      : { flex: listHidden ? 0 : 1, minHeight: 0 }}>
      <AgentList serverUrl={serverUrl} directory={directory} hidden={listHidden} selected={split ? destination : null} onSelect={select}/>
    </View>
    {split || destination.kind === 'editor' ? <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
      <AgentDetail key={editor.targetKey ?? 'none'} serverUrl={serverUrl} destination={destination} directory={directory} editor={editor} presets={presets}/>
    </View> : null}
  </View>;
}
