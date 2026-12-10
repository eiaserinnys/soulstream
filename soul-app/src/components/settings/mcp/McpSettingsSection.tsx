import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { McpConfig } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import { useTokens } from '../../../theme';
import { mcpTabOf, useSettingsWorkspace, type SettingsMcpDestination, type SettingsMcpTab, type SettingsWorkspaceState } from '../SettingsWorkspaceContext';
import { McpList } from './McpList';
import { McpProfileEditor } from './McpProfileEditor';
import { McpSecretView } from './McpSecretView';
import { McpServerEditor } from './McpServerEditor';
import { useMcpConfig } from './useMcpConfig';

interface Props { serverUrl: string; active: boolean }

export function McpSettingsSection(props: Props) {
  const workspace = useSettingsWorkspace();
  return workspace ? <McpWorkspace {...props} workspace={workspace}/> : null;
}

/** 목적지가 가리키는 항목. 새 프로필과 목록은 ID가 없다. */
const itemId = (destination: SettingsMcpDestination) => destination.kind === 'server' ? destination.serverId
  : destination.kind === 'profile' ? destination.profileId
    : destination.kind === 'secret' ? destination.name : undefined;

function itemsOf(config: McpConfig, tab: SettingsMcpTab): SettingsMcpDestination[] {
  if (tab === 'servers') return config.servers.map(server => ({ kind: 'server', serverId: server.id }));
  if (tab === 'profiles') return config.profiles.map(profile => ({ kind: 'profile', profileId: profile.id }));
  return config.secrets.map(secret => ({ kind: 'secret', name: secret.name }));
}

function McpWorkspace({ serverUrl, active, workspace }: Props & { workspace: SettingsWorkspaceState }) {
  const t = useTokens();
  const visible = active && (workspace.screenActive ?? true);
  const destination = workspace.destinations.mcp;
  const setDestination = (next: SettingsMcpDestination) => workspace.setDestination('mcp', next);
  const setting = useMcpConfig(serverUrl, visible);
  const config = setting.payload;
  const tab = mcpTabOf(destination);
  const split = workspace.columns;
  const [focusList, setFocusList] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const items = config ? itemsOf(config, tab) : [];
  const selected = itemId(destination);
  useEffect(() => {
    if (created && (destination.kind !== 'server' || selected !== created)) setCreated(null);
  }, [created, destination.kind, selected]);
  const first = items[0] && itemId(items[0]);
  const missing = !!config && selected !== undefined && !items.some(item => itemId(item) === selected);

  useEffect(() => {
    if (!visible) return;
    if (missing) setDestination({ kind: 'list', tab });
    else if (split && destination.kind === 'list' && items[0]) setDestination(items[0]);
  }, [visible, split, destination.kind, tab, first, missing]);

  const select = (next: SettingsMcpDestination) => {
    if (destination.kind !== next.kind || selected !== itemId(next)) workspace.guard('mcp', () => { setCreated(null); setDestination(next); });
  };
  const selectTab = (next: SettingsMcpTab) => {
    if (next !== tab) workspace.guard('mcp', () => { setCreated(null); setDestination({ kind: 'list', tab: next }); });
  };

  const detail = () => {
    if (!config) return null;
    if (destination.kind === 'profile') {
      return <McpProfileEditor serverUrl={serverUrl} setting={setting} config={config} profileId={destination.profileId} setDestination={setDestination} onDeleted={() => setFocusList(true)}/>;
    }
    if (destination.kind === 'server') {
      const found = destination.serverId === undefined ? undefined : config.servers.find(item => item.id === destination.serverId);
      if (destination.serverId === undefined) return <McpServerEditor key="new" serverUrl={serverUrl} setting={setting} config={config} serverId={undefined} setDestination={setDestination} onCreated={id => setCreated(config.profiles.length ? id : null)} created={null} dismissCreated={() => setCreated(null)} onDeleted={() => setFocusList(true)}/>;
      return found ? <McpServerEditor key={found.id} serverUrl={serverUrl} setting={setting} config={config} serverId={found.id} setDestination={setDestination} onCreated={id => setCreated(config.profiles.length ? id : null)} created={created === found.id ? created : null} dismissCreated={() => setCreated(null)} onDeleted={() => setFocusList(true)}/> : null;
    }
    const secret = destination.kind === 'secret' ? config.secrets.find(item => item.name === destination.name) : undefined;
    return secret ? <McpSecretView key={secret.name} secret={secret}/> : null;
  };
  const listHidden = !split && destination.kind !== 'list';

  return <View testID="mcp-panel" style={{ flex: 1, minHeight: 0, flexDirection: split ? 'row' : 'column' }}>
    <View testID="mcp-list-pane" style={split
      ? { width: t.tabletShell.folderPane.minWidth, borderRightWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border }
      : { flex: listHidden ? 0 : 1, minHeight: 0 }}>
      <McpList serverUrl={serverUrl} setting={setting} tab={tab} hidden={listHidden} selectedId={split ? selected : undefined} onTab={selectTab} onSelect={select}
        focusRequested={focusList} onFocused={() => setFocusList(false)}/>
    </View>
    {destination.kind !== 'list' ? <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>{detail()}</View>
      : split ? <View style={{ flex: 1 }}/> : null}
  </View>;
}
