import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import type { McpConfig } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import { useTokens } from '../../../theme';
import { focusElement, useIdentifierStyle } from '../agents/agentParts';
import { WrappedText } from '../context/contextText';
import { SettingsSaveResult } from '../SettingsAdminStates';
import { SettingsCheckRow } from '../SettingsCheckRow';
import { SettingsAction, SettingsFormGroup, SettingsInput, SettingsListRow, settingsPanelPage, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsPageScroll } from '../SettingsPageScroll';
import { SettingsSection } from '../SettingsSection';
import { useSettingsWorkspace, type SettingsMcpDestination } from '../SettingsWorkspaceContext';
import { IdentifierSentence } from './IdentifierSentence';
import { McpHistorySheet } from './McpHistorySheet';
import type { McpConfigSetting } from './useMcpConfig';
import { useMcpProfileEditor } from './useMcpProfileEditor';

/** 프로필 하나의 편집: ID(저장 뒤 잠김), 이름, 설명, 서버, 소속과 연결, 이력, 지우기. 저장은 화면의 저장 줄이 한다. */
export function McpProfileEditor(props: {
  serverUrl: string;
  setting: McpConfigSetting;
  config: McpConfig;
  profileId: string | undefined;
  setDestination(next: SettingsMcpDestination): void;
}) {
  const { serverUrl, config, profileId } = props;
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const identifier = useIdentifierStyle();
  const workspace = useSettingsWorkspace();
  const editor = useMcpProfileEditor(props);
  const deleteButton = useRef<View>(null);
  const [history, setHistory] = useState(false);
  const { base, isNew, value, idProblem } = editor;
  const bindings = config.bindings.filter(item => item.mcp_profile_id === profileId);

  const openAgent = (agentId: string) => workspace?.guard('mcp', () => workspace.guard('agents', () => {
    workspace.setDestination('agents', { kind: 'editor', agentId, tab: 'mcp' });
    workspace.select('agents');
  }));
  const toggle = (id: string) => editor.change({
    mcp_servers: value.mcp_servers.includes(id) ? value.mcp_servers.filter(item => item !== id) : [...value.mcp_servers, id],
  });

  return <SettingsPageScroll {...settingsPanelPage(t, false)} testID="settings-mcp-profile-scroll">
    <View style={{ justifyContent: 'center', minHeight: t.hitTarget.min }}>
      <Text accessibilityRole="header" numberOfLines={1} style={[t.foundation.typography.section, !base?.name && base && identifier, { color: t.colors.textPrimary }]}>
        {base ? base.name || base.id : translate('mcp:newProfile')}
      </Text>
      {base ? <Text style={styles.help}>{translate('mcp:revision', { revision: base.version })}</Text> : null}
    </View>
    <SettingsSection id="mcp-profile-fields" title="" flattened fullWidthChildIndexes={[0, 1, 2]}>
      <SettingsFormGroup>
        <View>
          <SettingsInput variant="code" label={translate('mcp:profileId')} testID="mcp-profile-id" inputRef={editor.idInput}
            value={value.id} locked={!isNew} onChangeText={id => editor.change({ id })}/>
          {idProblem ? <WrappedText accessibilityRole="alert" style={styles.errorHelp}>{idProblem}</WrappedText> : null}
        </View>
        <SettingsInput label={translate('mcp:name')} testID="mcp-profile-name" value={value.name} onChangeText={name => editor.change({ name })}/>
        <SettingsInput label={translate('mcp:description')} testID="mcp-profile-description" value={value.description} onChangeText={description => editor.change({ description })}/>
      </SettingsFormGroup>
      <SettingsFormGroup title={translate('mcp:server')}>
        {config.servers.length ? <View>{config.servers.map((server, index) => <SettingsCheckRow key={server.id} testID={`mcp-profile-server-${server.id}`}
          label={server.name || server.id} identifierLabel={!server.name} checked={value.mcp_servers.includes(server.id)}
          divider={index < config.servers.length - 1} onPress={() => toggle(server.id)}/>)}</View>
          : <WrappedText style={styles.help}>{translate('mcp:emptyList')}</WrappedText>}
      </SettingsFormGroup>
      {base ? <SettingsFormGroup title={translate('mcp:membership')}>
        {base.node_scope.length
          ? <IdentifierSentence textKey="mcp:memberNodesValue" slot="nodes" value={base.node_scope.join(', ')} style={styles.help}/>
          : <WrappedText style={styles.help}>{translate('mcp:memberNodesValue', { nodes: translate('mcp:noMemberNodes') })}</WrappedText>}
        <View>
          <WrappedText style={styles.help}>{bindings.length ? translate('mcp:boundAgents') : `${translate('mcp:boundAgents')} ${translate('mcp:none')}`}</WrappedText>
          {bindings.map((binding, index) => <SettingsListRow key={`${binding.agent_id}:${binding.node_id}`} testID={`mcp-profile-binding-${binding.agent_id}-${binding.node_id}`}
            title={`${binding.agent_id} (${binding.node_id})`} identifierTitle divider={index < bindings.length - 1} onPress={() => openAgent(binding.agent_id)}/>)}
        </View>
      </SettingsFormGroup> : null}
    </SettingsSection>
    <SettingsSaveResult testID="mcp-latest" savedText={translate('mcp:saved')} conflictText={editor.conflict ?? undefined} reloadLabel={translate('mcp:reload')}
      setting={{ errors: editor.errors, conflict: editor.conflict !== null, saved: editor.saved, reload: () => void editor.reread() }}/>
    {base ? <>
      <SettingsSection id="mcp-profile-history" title="" flattened>
        <SettingsListRow testID="mcp-profile-history" title={translate('app-settings:mcpSettings.history')} divider={false} selected={false} onPress={() => setHistory(true)}/>
      </SettingsSection>
      <View style={styles.actions}>
        <SettingsAction actionRef={deleteButton} testID="mcp-profile-delete" label={translate('mcp:delete')} blocked={editor.busy || editor.conflict !== null}
          onPress={() => editor.confirmDelete(() => setTimeout(() => focusElement(deleteButton), 0))}/>
      </View>
    </> : null}
    {history && base ? <McpHistorySheet serverUrl={serverUrl} config={config} profileId={base.id} onClose={() => setHistory(false)}
      onReread={props.setting.refresh} onRestored={() => { setHistory(false); void editor.restored(); }}/> : null}
  </SettingsPageScroll>;
}
