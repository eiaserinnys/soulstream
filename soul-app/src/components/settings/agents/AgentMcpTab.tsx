import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Text, View } from 'react-native';
import { mcpProfileName } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import { translate } from '../../../i18n/appI18n';
import { useTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { SettingsAction, SettingsFormGroup, SettingsListRow, useSettingsFormStyles } from '../SettingsFormParts';
import { useSettingsReveal } from '../SettingsPageScroll';
import { SettingsDivider, SettingsSection } from '../SettingsSection';
import { useSettingsWorkspace } from '../SettingsWorkspaceContext';
import { AgentMcpPreview } from './AgentMcpPreview';
import { isMcpForbidden, mcpRequestFailureText } from './agentMcpFailure';
import { AgentNodeRow } from './AgentNodeRow';
import { AgentPickField } from './AgentPickField';
import { focusElement, useIdentifierStyle } from './agentParts';
import type { AgentMcp } from './useAgentMcp';

export function AgentMcpTab({ mcp, placedNodeIds, focusNodeId, onFocusHandled }: {
  mcp: AgentMcp;
  placedNodeIds: string[];
  /** 노드 탭에서 건너온 노드 줄. */
  focusNodeId?: string;
  onFocusHandled(): void;
}) {
  const { t: text } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const identifier = useIdentifierStyle();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set(focusNodeId ? [focusNodeId] : []));
  const [busy, setBusy] = useState(false);
  const [forked, setForked] = useState(false);
  const { config } = mcp;
  const profileFields = useRef<Record<string, View | null>>({});
  const forkButtons = useRef<Record<string, View | null>>({});
  const workspace = useSettingsWorkspace();
  // 에이전트 초안과 MCP 프로필 초안이 각각 바뀌어 있으면 차례로 버림 확인을 거친다. 버리면 저장된 연결이 고른 값이다.
  const editInSettings = () => workspace?.guard('agents', () => workspace.guard('mcp', () => {
    const profileId = config?.managed_nodes.map(node => mcp.savedProfile(node.node_id)).find(Boolean);
    workspace.setDestination('mcp', profileId ? { kind: 'profile', profileId } : { kind: 'list', tab: 'profiles' });
    workspace.select('mcp');
  }));
  const focusLater = (field: Record<string, View | null>, nodeId: string) => setTimeout(() => focusElement({ current: field[nodeId] ?? null }), 100);

  const reveal = useSettingsReveal();
  const rows = useRef<Record<string, View | null>>({});
  const read = useRef(new Set<string>());
  /** 건너온 줄은 미리보기를 읽고 나면 한 번 더 보인다. */
  const following = useRef('');
  const show = (nodeId: string) => { const row = rows.current[nodeId]; if (row) reveal(row); };
  const previewRead = (nodeId: string) => {
    read.current.add(nodeId);
    if (following.current !== nodeId) return;
    following.current = '';
    setTimeout(() => show(nodeId), 60);
  };

  useEffect(() => {
    if (!focusNodeId || !config) return undefined;
    const timer = setTimeout(() => {
      onFocusHandled();
      const field = profileFields.current[focusNodeId];
      if (!field) return;
      if (!read.current.has(focusNodeId)) following.current = focusNodeId;
      show(focusNodeId);
      focusElement({ current: field });
    }, 60);
    return () => clearTimeout(timer);
  }, [focusNodeId, config]);

  const toggle = (nodeId: string) => setExpanded(current => {
    const next = new Set(current);
    if (next.has(nodeId)) next.delete(nodeId); else next.add(nodeId);
    return next;
  });
  const fork = async (nodeId: string) => {
    setBusy(true);
    const done = await mcp.fork(nodeId);
    setForked(done);
    setBusy(false);
    focusLater(done ? profileFields.current : forkButtons.current, nodeId);
  };
  const askFork = (nodeId: string, profileId: string) => {
    setForked(false);
    Alert.alert(translate('mcp:forkProfile'), translate('mcp:confirmFork', { node: nodeId, profile: mcpProfileName(config!, profileId) }), [
      { text: translate('mcp:cancel'), style: 'cancel', onPress: () => focusLater(forkButtons.current, nodeId) },
      { text: translate('mcp:fork'), onPress: () => void fork(nodeId) },
    ]);
  };

  const body = () => {
    if (!config) {
      if (!mcp.loadFailure) return <FrameLoading testID="agent-mcp-loading" inline text={text('mcp:loading')}/>;
      if (isMcpForbidden(mcp.loadFailure.cause)) return <Text style={styles.help}>{text('mcp:adminOnly')}</Text>;
      return <View style={{ gap: t.spacing.sm }}>
        <Text accessibilityRole="alert" style={styles.errorHelp}>{mcpRequestFailureText(mcp.loadFailure.cause)}</Text>
        <View style={styles.actions}><SettingsAction testID="agent-mcp-reload" label={text('mcp:reload')} accessibilityLabel={text('mcp:reload')} onPress={() => void mcp.reload()}/></View>
      </View>;
    }
    const managed = new Set(config.managed_nodes.map(node => node.node_id));
    const unmanaged = placedNodeIds.filter(nodeId => !managed.has(nodeId));
    return <>
      {forked ? <Text accessibilityRole="alert" style={styles.help}>{text('mcp:profileForked')}</Text> : null}
      {config.managed_nodes.length === 0 ? <Text style={styles.help}>{text('agents:mcpTab.noManagedNodes')}</Text>
        : <View testID="agent-mcp-nodes" style={{ gap: t.spacing.md }}>
          {config.managed_nodes.map(({ node_id: nodeId, connected }, index) => {
            const profileId = mcp.choice(nodeId);
            const others = profileId ? config.bindings.filter(item => item.mcp_profile_id === profileId && item.agent_id !== mcp.agentId) : [];
            return <View key={nodeId} style={{ gap: t.spacing.md }}>
              {index > 0 ? <SettingsDivider/> : null}
              <AgentNodeRow testID={`agent-mcp-node-${nodeId}`} rootRef={row => { rows.current[nodeId] = row; }} nodeId={nodeId} connected={connected} expanded={expanded.has(nodeId)} onToggle={() => toggle(nodeId)}
                control={<AgentPickField testID={`agent-mcp-profile-${nodeId}`} triggerRef={field => { profileFields.current[nodeId] = field; }} label={text('agents:mcpTab.nodeProfile', { node: nodeId })} selected={profileId}
                  selectedLabel={profileId ? mcpProfileName(config, profileId) : text('mcp:noConnection')}
                  options={[{ id: '', label: text('mcp:noConnection') }, ...config.profiles.map(item => ({ id: item.id, label: mcpProfileName(config, item.id) }))]}
                  onSelect={next => { setForked(false); mcp.choose(nodeId, next); }}/>}
                note={others.length ? <View style={{ gap: t.spacing.sm }}>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: t.spacing.sm }}>
                    <Text style={styles.help}>{text('mcp:sameProfile')}</Text>
                    {others.map((item, at) => <Text key={`${item.agent_id}:${item.node_id}`} selectable style={[styles.help, identifier]}>{`${item.agent_id} (${item.node_id})${at < others.length - 1 ? ',' : ''}`}</Text>)}
                  </View>
                  <View style={styles.actions}>
                    <SettingsAction testID={`agent-mcp-fork-${nodeId}`} actionRef={button => { forkButtons.current[nodeId] = button; }} label={text('mcp:forkForAgent')} blocked={mcp.changeCount > 0 || busy} onPress={() => askFork(nodeId, profileId)}/>
                  </View>
                  {mcp.changeCount > 0 ? <Text style={styles.help}>{text('agents:mcpTab.forkAfterSave')}</Text> : null}
                </View> : null}>
                <AgentMcpPreview mcp={mcp} nodeId={nodeId} onRead={() => previewRead(nodeId)}/>
              </AgentNodeRow>
            </View>;
          })}
        </View>}
      {unmanaged.length ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: t.spacing.sm }}>
        <Text style={styles.help}>{`${text('agents:mcpTab.unmanaged')}:`}</Text>
        {unmanaged.map((nodeId, at) => <Text key={nodeId} selectable style={[styles.help, identifier]}>{`${nodeId}${at < unmanaged.length - 1 ? ',' : ''}`}</Text>)}
      </View> : null}
    </>;
  };

  return <SettingsSection id="agent-mcp" title="" flattened>
    <SettingsFormGroup title={text('mcp:mcpProfile')}>
      <Text style={styles.help}>{text('agents:mcpTab.noDefault')}</Text>
      {body()}
      <SettingsListRow testID="agent-mcp-edit-in-settings" title={text('agents:mcpTab.editInSettings')} divider={false} onPress={editInSettings}/>
    </SettingsFormGroup>
  </SettingsSection>;
}
