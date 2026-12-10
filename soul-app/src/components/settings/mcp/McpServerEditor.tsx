import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Text, View, type TextInput } from 'react-native';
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
import { McpAddProfiles } from './McpAddProfiles';
import { McpServerOverrides } from './McpServerOverrides';
import { McpServerTest } from './McpServerTest';
import { McpHistorySheet } from './McpHistorySheet';
import { McpIcon } from './McpIcon';
import { McpIconPicker } from './McpIconPicker';
import { McpServerDefinition } from './McpServerDefinition';
import type { McpConfigSetting } from './useMcpConfig';
import { useMcpServerEditor } from './useMcpServerEditor';

/** 서버 하나의 편집: ID(저장 뒤 잠김), 이름, 아이콘, 정의, 대상 노드, 쓰는 프로필, 이력과 지우기. 저장은 화면의 저장 줄이 한다. */
export function McpServerEditor(props: {
  serverUrl: string;
  setting: McpConfigSetting;
  config: McpConfig;
  serverId: string | undefined;
  setDestination(next: SettingsMcpDestination): void;
  onDeleted(): void;
  onCreated(id: string): void;
  created: string | null;
  dismissCreated(): void;
}) {
  const { serverUrl, config } = props;
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const identifier = useIdentifierStyle();
  const workspace = useSettingsWorkspace();
  const referenceInputs = useRef<Record<string, (TextInput | null)[]>>({});
  const nameInput = useRef<TextInput>(null);
  const successLine = useRef<View>(null);
  const [added, setAdded] = useState(false);
  useEffect(() => { if (added) setTimeout(() => focusElement(successLine), 0); }, [added]);
  const editor = useMcpServerEditor({
    ...props,
    focusReference: (index, node) => {
      const input = referenceInputs.current[node ?? "base"]?.[index];
      if (!input) return;
      input.focus();
      if (Platform.OS === 'web') (input as unknown as { scrollIntoView?(options: { block: string }): void }).scrollIntoView?.({ block: 'center' });
    },
  });
  const deleteButton = useRef<View>(null);
  const iconButton = useRef<View>(null);
  const [iconPicker, setIconPicker] = useState(false);
  const closeIconPicker = () => { setIconPicker(false); setTimeout(() => focusElement(iconButton), 0); };
  const [history, setHistory] = useState(false);
  const { base, isNew, value, idProblem } = editor;
  useEffect(() => { if (editor.dirty) setAdded(false); }, [editor.dirty, value]);
  const profiles = base ? config.profiles.filter(profile => profile.mcp_servers.includes(base.id)) : [];


  return <SettingsPageScroll {...settingsPanelPage(t, false)} testID="settings-mcp-server-scroll">
    <View testID="mcp-server-view" style={{ gap: t.spacing.md }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm, minHeight: t.hitTarget.min }}>
        <View testID="mcp-server-icon"><McpIcon server={{ id: value.id || 'M', icon: value.icon }} serverUrl={serverUrl}/></View>
        <View style={{ flex: 1, minWidth: 0, justifyContent: 'center' }}>
          <WrappedText accessibilityRole="header"
            style={[t.foundation.typography.section, !base?.name && base && identifier, { color: t.colors.textPrimary }]}>
            {base ? base.name || base.id : translate('mcp:newServer')}
          </WrappedText>
          {base ? <Text style={styles.help}>{translate('mcp:serverVersion', { transport: base.type, revision: base.version })}</Text> : null}
        </View>
        <SettingsAction actionRef={iconButton} testID="mcp-choose-icon" label={translate('mcp:chooseIcon')} onPress={() => setIconPicker(true)}/>
      </View>
      {added ? <View ref={successLine} tabIndex={-1} accessible accessibilityRole="text" testID="mcp-added-profiles"><Text style={styles.help}>{translate('mcp:addedToProfiles')}</Text></View> : null}
      <SettingsSection id="mcp-server-fields" title="" flattened
        fullWidthChildIndexes={props.created && config.profiles.length ? [0, 1, 2, 3] : [0, 1, 2]}
        surfaceTestIDs={props.created && config.profiles.length ? { 0: 'mcp-add-profiles-card' } : undefined}>
        {props.created && config.profiles.length ? <McpAddProfiles serverId={props.created} serverUrl={serverUrl} config={config} setting={props.setting}
          onLater={() => { props.dismissCreated(); setTimeout(() => focusElement(nameInput), 0); }}
          onSuccess={() => { props.dismissCreated(); setAdded(true); }}/> : null}
        <SettingsFormGroup>
          <View>
            <SettingsInput variant="code" label={translate('mcp:serverId')} testID="mcp-server-id" inputRef={editor.idInput}
              value={value.id} locked={!isNew} onChangeText={id => editor.change({ id })}/>
            {idProblem ? <WrappedText accessibilityRole="alert" style={styles.errorHelp}>{idProblem}</WrappedText> : null}
          </View>
          <SettingsInput label={translate('mcp:transportName')} testID="mcp-server-name" inputRef={nameInput} value={value.name} onChangeText={name => { setAdded(false); editor.change({ name }); }}/>
        </SettingsFormGroup>
        <View>
          <McpServerDefinition value={value} secretNames={config.secrets.map(secret => secret.name)} problemOf={editor.unitProblem}
            onChange={next => { setAdded(false); editor.change(next); }} onAdd={editor.addUnit} onUpdateUnit={editor.updateUnit} onRemoveUnit={editor.removeUnit}
            onReferenceRef={(index, input) => { (referenceInputs.current.base ??= [])[index] = input; }}/>
        </View>
        <SettingsFormGroup title={translate('mcp:nodesAndOverrides')}>
          <View style={{ gap: t.spacing.xl }}>
            <View testID="mcp-server-node-group">{config.managed_nodes.map((node, index) => <SettingsCheckRow key={node.node_id} testID={`mcp-server-node-${node.node_id}`}
              label={node.node_id} identifierLabel checked={value.nodeScope.includes(node.node_id)}
              divider={index < config.managed_nodes.length - 1} onPress={() => editor.toggleNode(node.node_id)}/>)}</View>
            <McpServerOverrides value={value} secretNames={config.secrets.map(secret => secret.name)} toggle={editor.toggleOverride}
              change={editor.changeOverride} problemOf={editor.unitProblem}
              onReferenceRef={(node, index, input) => { (referenceInputs.current[node] ??= [])[index] = input; }}/>
            <McpServerTest serverUrl={serverUrl} config={config} value={value} isNew={isNew} dirty={editor.dirty} validate={editor.validate} serializedOverrides={editor.serializedOverrides}/>
            {base ? <View testID="mcp-server-profile-group">
              <Text style={styles.label}>{translate('mcp:usingProfiles')}</Text>
              {profiles.length ? profiles.map((profile, index) => <SettingsListRow key={profile.id} testID={`mcp-server-profile-${profile.id}`}
                title={profile.name || profile.id} identifierTitle={!profile.name} divider={index < profiles.length - 1}
                onPress={() => workspace?.guard('mcp', () => props.setDestination({ kind: 'profile', profileId: profile.id }))}/>)
                : <WrappedText style={styles.help}>{translate('mcp:none')}</WrappedText>}
            </View> : null}
          </View>
        </SettingsFormGroup>
      </SettingsSection>
      <SettingsSaveResult testID="mcp-latest" savedText={translate('mcp:saved')} conflictText={editor.conflict ?? undefined} reloadLabel={translate('mcp:reload')}
        setting={{ errors: editor.errors, conflict: editor.conflict !== null, saved: editor.saved, reload: () => void editor.reread() }}/>
      {base ? <>
        <SettingsSection id="mcp-server-history" title="" flattened>
          <SettingsListRow testID="mcp-server-history" title={translate('app-settings:mcpSettings.history')} divider={false} selected={false} onPress={() => setHistory(true)}/>
        </SettingsSection>
        <View style={styles.actions}>
          <SettingsAction actionRef={deleteButton} testID="mcp-server-delete" label={translate('mcp:delete')}
            blocked={editor.busy || editor.conflict !== null}
            onPress={() => editor.confirmDelete(() => setTimeout(() => focusElement(deleteButton), 0))}/>
        </View>
      </> : null}
    </View>
    {iconPicker ? <McpIconPicker serverUrl={serverUrl} id={value.id} name={value.name} url={value.url} value={value.icon} onChange={icon => editor.change({ icon })} onClose={closeIconPicker}/> : null}
    {history && base ? <McpHistorySheet serverUrl={serverUrl} config={config} target="server" targetId={base.id}
      onClose={() => setHistory(false)} onReread={props.setting.refresh} onRestored={() => { setHistory(false); void editor.restored(); }}/> : null}
  </SettingsPageScroll>;
}
