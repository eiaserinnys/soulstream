import { useEffect, useRef, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import type { McpConfig } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import { useTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { AgentNodeDots, focusElement, useIdentifierStyle } from '../agents/agentParts';
import { WrappedText } from '../context/contextText';
import { SettingsAction, SettingsListRow, settingsPanelPage, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsPageScroll } from '../SettingsPageScroll';
import { SettingsSection } from '../SettingsSection';
import { SettingsSegmentedControl } from '../SettingsSegmentedControl';
import type { SettingsMcpDestination, SettingsMcpTab } from '../SettingsWorkspaceContext';
import { McpIcon } from './McpIcon';
import type { McpConfigSetting } from './useMcpConfig';

interface Props {
  serverUrl: string;
  setting: McpConfigSetting;
  tab: SettingsMcpTab;
  hidden: boolean;
  selectedId: string | undefined;
  onTab(tab: SettingsMcpTab): void;
  onSelect(next: SettingsMcpDestination): void;
  focusRequested: boolean;
  onFocused(): void;
}

/** 목록: 저장 리비전과 노드별 적용 상태, 서버와 프로필과 비밀 세 탭. */
export function McpList({ serverUrl, setting, tab, hidden, selectedId, onTab, onSelect, focusRequested, onFocused }: Props) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const config = setting.payload;
  const firstServer = useRef<View>(null);
  const newServer = useRef<View>(null);
  const firstProfile = useRef<View>(null);
  const newProfile = useRef<View>(null);
  useEffect(() => {
    if (!focusRequested) return;
    const timer = setTimeout(() => {
      if (tab === 'servers') focusElement(config?.servers.length ? firstServer : newServer);
      else focusElement(config?.profiles.length ? firstProfile : newProfile);
      onFocused();
    }, 0);
    return () => clearTimeout(timer);
  }, [focusRequested, tab, config?.servers.length, config?.profiles.length]);

  return <SettingsPageScroll {...settingsPanelPage(t, hidden)} testID="settings-mcp-list-scroll">
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: t.spacing.sm, minHeight: t.hitTarget.min }}>
      <Text accessibilityRole="header" style={[styles.heading, styles.grow]}>{translate('mcp:settings')}</Text>
      <SettingsAction testID="mcp-head-reload" label={translate('mcp:reload')} onPress={setting.reload}/>
    </View>
    {setting.loadError ? <WrappedText accessibilityRole="alert" selectable style={styles.errorHelp}>{setting.loadError}</WrappedText> : null}
    {!config ? setting.loadError ? null : <FrameLoading testID="mcp-loading" inline text={translate('mcp:loading')}/> : <>
      <NodeStatus config={config}/>
      <SettingsSegmentedControl id="mcp-tab" intrinsicOptions value={tab} onChange={onTab} options={[
        { value: 'servers', label: translate('mcp:server') },
        { value: 'profiles', label: translate('mcp:profile') },
        { value: 'secrets', label: translate('mcp:secret') },
      ]}/>
      {tab === 'servers' ? <View style={styles.actions}>
        <SettingsAction actionRef={newServer} testID="mcp-server-new" label={translate('mcp:addServer')} onPress={() => onSelect({ kind: 'server' })}/>
      </View> : null}
      {tab === 'profiles' ? <View style={styles.actions}>
        <SettingsAction actionRef={newProfile} testID="mcp-profile-new" label={translate('mcp:addProfile')} onPress={() => onSelect({ kind: 'profile' })}/>
      </View> : null}
      <SettingsSection id={`mcp-${tab}`} title="" flattened>
        <View><McpRows serverUrl={serverUrl} config={config} tab={tab} selectedId={selectedId} onSelect={onSelect} firstServer={firstServer} firstProfile={firstProfile}/></View>
      </SettingsSection>
    </>}
  </SettingsPageScroll>;
}

function NodeStatus({ config }: { config: McpConfig }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const identifier = useIdentifierStyle();
  return <View style={{ gap: t.spacing.xs }}>
    <WrappedText style={styles.help}>{translate('mcp:storedRevision', { revision: config.current_revision })}</WrappedText>
    {config.managed_nodes.map(node => {
      const applied = node.ack?.revision ?? node.applied_revision;
      const pending = applied < config.current_revision;
      const status = !node.connected ? translate('mcp:offline') : translate(pending ? 'mcp:pendingRevision' : 'mcp:revision', { revision: applied });
      return <View key={node.node_id} testID={`mcp-node-${node.node_id}`} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: t.spacing.sm }}>
        <AgentNodeDots nodes={[{ label: status, state: !node.connected ? 'off' : pending ? 'warning' : 'on' }]}/>
        <Text selectable style={[styles.body, identifier]}>{node.node_id}</Text>
        <Text style={styles.help}>{status}</Text>
      </View>;
    })}
  </View>;
}

function McpRows({ serverUrl, config, tab, selectedId, onSelect, firstServer, firstProfile }: { serverUrl: string; config: McpConfig; tab: SettingsMcpTab; selectedId: string | undefined; onSelect(next: SettingsMcpDestination): void; firstServer: RefObject<View | null>; firstProfile: RefObject<View | null> }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const empty = <View style={{ padding: t.cardLayout.padding }}><WrappedText style={styles.help}>{translate('mcp:emptyList')}</WrappedText></View>;
  const row = (id: string, last: boolean) => ({ selected: selectedId === id, divider: !last });

  if (tab === 'servers') {
    return config.servers.length ? <>{config.servers.map((server, index) => <SettingsListRow key={server.id} testID={`mcp-server-row-${server.id}`}
      {...row(server.id, index === config.servers.length - 1)} leading={<McpIcon server={server} serverUrl={serverUrl}/>}
      title={server.id} identifierTitle wrapDetail detail={[server.name, server.type].filter(Boolean).join(' · ')} rowRef={index === 0 ? firstServer : undefined}
      onPress={() => onSelect({ kind: 'server', serverId: server.id })}/>)}</> : empty;
  }
  if (tab === 'profiles') {
    return config.profiles.length ? <>{config.profiles.map((profile, index) => <SettingsListRow key={profile.id} testID={`mcp-profile-row-${profile.id}`}
      {...row(profile.id, index === config.profiles.length - 1)} title={profile.name || profile.id} identifierTitle={!profile.name}
      rowRef={index === 0 ? firstProfile : undefined} detail={profile.name ? [profile.id] : undefined} trailing={<Text style={styles.help}>{translate('app-settings:mcpSettings.serverCount', { count: profile.mcp_servers.length })}</Text>}
      onPress={() => onSelect({ kind: 'profile', profileId: profile.id })}/>)}</> : empty;
  }
  return config.secrets.length ? <>{config.secrets.map((secret, index) => {
    const used = secret.servers.length ? secret.servers : secret.profiles;
    return <SettingsListRow key={secret.name} testID={`mcp-secret-row-${secret.name}`}
      {...row(secret.name, index === config.secrets.length - 1)} title={secret.name} identifierTitle
      detail={used.length ? used : translate('mcp:unused')} onPress={() => onSelect({ kind: 'secret', name: secret.name })}/>;
  })}</> : empty;
}
