import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View, type TextInput } from 'react-native';
import type { AgentProfileNodeBinding } from '../../../../../packages/wire-schema/src/agent_profile';
import { placedNodeIds } from '../../../../../packages/wire-schema/src/agent_profile_overrides';
import { useTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { GlassButton } from '../../GlassSurface';
import { WrappedText } from '../context/contextText';
import { SettingsAction, SettingsFormGroup, SettingsInput, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsDivider, SettingsSection } from '../SettingsSection';
import { AgentNodeRow } from './AgentNodeRow';
import { AgentNodeValues } from './AgentNodeValues';
import { focusElement, revealElement } from './agentParts';
import type { AssemblyCountOf } from './useAgentAssemblyCounts';
import type { AgentScopes } from './useAgentScopes';

/**
 * 노드별 구역: 배치한 노드와 연결됐지만 배치하지 않은 노드를 하나씩 쌓는다.
 * 배치한 노드 구역은 작업 폴더를 고치고 그 노드에서 적용되는 값을 보인다.
 */
export function AgentNodesTab({ scopes, nodesLoading, assembly }: { scopes: AgentScopes; nodesLoading: boolean; assembly: AssemblyCountOf }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const { editor, connectedNodeIds } = scopes;
  const inputs = useRef<Record<string, TextInput | null>>({});
  const folders = useRef<Record<string, View | null>>({});
  const placeButtons = useRef<Record<string, View | null>>({});
  const focus = useRef<{ nodeId: string; target: 'folder' | 'place' } | null>(null);
  const { draft } = editor;
  const rows = draft?.node_bindings ?? [];
  const placed = placedNodeIds(rows);
  const nodeIds = [...placed, ...connectedNodeIds.filter(nodeId => !placed.includes(nodeId))];
  const validate = editor.validateBindings;

  useEffect(() => {
    const next = focus.current;
    focus.current = null;
    if (!next) return;
    focusElement({ current: (next.target === 'folder' ? inputs.current[next.nodeId] : placeButtons.current[next.nodeId]) ?? null });
  }, [placed.length]);
  useEffect(() => {
    if (!editor.bindingFocus) return undefined;
    const timer = setTimeout(() => {
      const empty = rows.find(row => !row.workspace_dir.trim());
      editor.consumeBindingFocus();
      if (!empty) return;
      focusElement({ current: inputs.current[empty.node_id] ?? null });
      revealElement({ current: folders.current[empty.node_id] ?? null });
    }, 60);
    return () => clearTimeout(timer);
  }, [editor.bindingFocus]);
  if (!draft) return null;

  const change = (next: AgentProfileNodeBinding[]) => editor.change({ node_bindings: next });
  const section = (nodeId: string) => {
    const binding = rows.find(row => row.node_id === nodeId);
    const number = placed.indexOf(nodeId) + 1;
    const folderLabel = translate('agents:profile.binding.workspaceLabel');
    const folderError = validate && !!binding && !binding.workspace_dir.trim();
    return <View testID={`agent-node-section-${nodeId}`} style={{ gap: t.spacing.sm }}>
      <AgentNodeRow nodeId={nodeId} connected={connectedNodeIds.includes(nodeId)}/>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: t.spacing.sm, minHeight: t.hitTarget.min }}>
        <WrappedText style={[styles.body, { flexGrow: 1, flexShrink: 1, color: t.colors.textSecondary }]}>{translate('agents:matrix.placement')}</WrappedText>
        {binding ? <>
          <Text style={styles.body}>{translate('agents:matrix.placed')}</Text>
          <GlassButton testID={`agent-node-remove-${nodeId}`} iconOnly size="compact" borderRadius={t.foundation.radius.capsule}
            accessibilityLabel={translate('agents:profile.binding.remove', { number })}
            onPress={() => { focus.current = { nodeId, target: 'place' }; change(rows.filter(row => row.node_id !== nodeId)); }}>
            {({ contentColor }) => <Ionicons name="trash-outline" size={t.iconSize.standard} color={contentColor}/>}
          </GlassButton>
        </> : <>
          <Text style={[styles.body, { color: t.colors.textMuted }]}>{translate('agents:matrix.unplaced')}</Text>
          <SettingsAction testID={`agent-node-place-${nodeId}`} actionRef={button => { placeButtons.current[nodeId] = button; }}
            label={translate('agents:matrix.place')} accessibilityLabel={translate('agents:matrix.placeNode', { node: nodeId })}
            onPress={() => { focus.current = { nodeId, target: 'folder' }; change([...rows, { node_id: nodeId, workspace_dir: '' }]); }}/>
        </>}
      </View>
      {binding ? <>
        <View ref={group => { folders.current[nodeId] = group; }} style={{ gap: t.spacing.sm }}>
          <SettingsInput variant="code" label={folderLabel} accessibilityLabel={translate('agents:scope.nodeField', { node: nodeId, field: folderLabel })}
            inputRef={input => { inputs.current[nodeId] = input; }} value={binding.workspace_dir}
            onChangeText={workspace_dir => change(rows.map(row => row.node_id === nodeId ? { ...row, workspace_dir } : row))}/>
          {folderError ? <Text accessibilityRole="alert" style={styles.errorHelp}>{translate('agents:profile.binding.workspaceRequired')}</Text> : null}
        </View>
        <AgentNodeValues nodeId={nodeId} scopes={scopes} assembly={assembly}/>
      </> : null}
    </View>;
  };

  return <SettingsSection id="agent-nodes" title="" flattened>
    <SettingsFormGroup title={translate('agents:profile.binding.title')}>
      {nodeIds.map((nodeId, index) => <View key={nodeId} style={{ gap: t.spacing.md }}>
        {index > 0 ? <SettingsDivider/> : null}
        {section(nodeId)}
      </View>)}
      {nodesLoading ? <FrameLoading testID="agent-nodes-loading" inline text={translate('accounts:common.loading')}/>
        : nodeIds.length === 0 ? <Text style={styles.help}>{translate('agents:assignment.noNodes')}</Text> : null}
    </SettingsFormGroup>
  </SettingsSection>;
}
