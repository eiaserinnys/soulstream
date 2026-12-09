import Ionicons from '@expo/vector-icons/Ionicons';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View, type TextInput } from 'react-native';
import type { AgentProfileNodeBinding } from '../../../../../packages/wire-schema/src/agent_profile';
import { useTokens } from '../../../theme';
import { GlassButton } from '../../GlassSurface';
import { SettingsAction, SettingsFormGroup, SettingsInput, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsDivider, SettingsSection } from '../SettingsSection';
import { AgentNodeRow } from './AgentNodeRow';
import { AgentPickField } from './AgentPickField';
import { focusElement, revealElement } from './agentParts';
import type { AgentEditor } from './useAgentEditor';

/** 노드 연결(바인딩) 편집: 노드 고르기, 작업 폴더, 빼기, 「노드 연결 추가」. 노드를 바꾸면 그 줄은 노드와 작업 폴더만 남는다. */
export function AgentNodesTab({ editor, connectedNodeIds }: { editor: AgentEditor; connectedNodeIds: string[] }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const addButton = useRef<View>(null);
  const triggers = useRef<(View | null)[]>([]);
  const inputs = useRef<(TextInput | null)[]>([]);
  const groups = useRef<Record<string, View | null>>({});
  const focus = useRef<'added' | 'removed' | null>(null);
  const { draft } = editor;
  const rows = draft?.node_bindings ?? [];
  const validate = editor.validateBindings;
  const options = Array.from(new Set([...connectedNodeIds, ...(editor.saved?.node_bindings ?? []).map(binding => binding.node_id), ...rows.map(row => row.node_id).filter(Boolean)]));

  useEffect(() => {
    const target = focus.current;
    focus.current = null;
    if (target === 'added') focusElement({ current: triggers.current[rows.length - 1] ?? null });
    else if (target === 'removed') focusElement(addButton);
  }, [rows.length]);
  useEffect(() => {
    if (!editor.bindingFocus) return undefined;
    const timer = setTimeout(() => {
      const first = rows.findIndex(row => !row.node_id.trim() || !row.workspace_dir.trim());
      editor.consumeBindingFocus();
      if (first < 0) return;
      const nodeEmpty = !rows[first]!.node_id.trim();
      focusElement({ current: nodeEmpty ? triggers.current[first] ?? null : inputs.current[first] ?? null });
      revealElement({ current: groups.current[`${nodeEmpty ? 'node' : 'folder'}-${first}`] ?? null });
    }, 60);
    return () => clearTimeout(timer);
  }, [editor.bindingFocus]);
  if (!draft) return null;

  const change = (next: AgentProfileNodeBinding[]) => editor.change({ node_bindings: next });
  const update = (index: number, next: AgentProfileNodeBinding) => change(rows.map((row, at) => at === index ? next : row));
  const error = (key: string) => <Text accessibilityRole="alert" style={styles.errorHelp}>{translate(`agents:profile.binding.${key}`)}</Text>;

  return <SettingsSection id="agent-nodes" title="" flattened>
    <SettingsFormGroup title={translate('agents:profile.binding.title')}>
      {rows.map((row, index) => {
        const number = index + 1;
        const nodeError = validate && !row.node_id.trim();
        const folderError = validate && !row.workspace_dir.trim();
        return <View key={index} testID="agent-binding-row" style={{ gap: t.spacing.md }}>
          {index > 0 ? <SettingsDivider/> : null}
          <AgentNodeRow nodeId={row.node_id} label={translate('agents:editor.tab.nodes')} connected={connectedNodeIds.includes(row.node_id)}
            action={<GlassButton testID={`agent-binding-remove-${number}`} iconOnly size="compact" borderRadius={t.foundation.radius.capsule}
              accessibilityLabel={translate('agents:profile.binding.remove', { number })}
              onPress={() => { focus.current = 'removed'; change(rows.filter((_, at) => at !== index)); }}>
              {({ contentColor }) => <Ionicons name="trash-outline" size={t.iconSize.standard} color={contentColor}/>}
            </GlassButton>}
            control={<View style={{ gap: t.spacing.sm }}>
              <View ref={group => { groups.current[`node-${index}`] = group; }} style={{ gap: t.spacing.sm }}>
              <AgentPickField testID={`agent-binding-node-${number}`} label={translate('agents:profile.binding.node', { number })} identifiers invalid={nodeError}
                triggerRef={node => { triggers.current[index] = node; }}
                selected={row.node_id} selectedLabel={row.node_id || translate('agents:profile.binding.choose')}
                options={options.map(node_id => ({ id: node_id, label: node_id, disabled: rows.some((other, at) => at !== index && other.node_id === node_id) }))}
                onSelect={node_id => update(index, { node_id, workspace_dir: row.workspace_dir })}/>
              {nodeError ? error('nodeRequired') : null}
              </View>
              <View ref={group => { groups.current[`folder-${index}`] = group; }} style={{ gap: t.spacing.sm }}>
              <SettingsInput variant="code" label={translate('agents:profile.binding.workspaceLabel')} accessibilityLabel={translate('agents:profile.binding.workspace', { number })}
                inputRef={input => { inputs.current[index] = input; }}
                value={row.workspace_dir} onChangeText={workspace_dir => update(index, { ...row, workspace_dir })}/>
              {folderError ? error('workspaceRequired') : null}
              </View>
            </View>}/>
        </View>;
      })}
      <View style={styles.actions}>
        <SettingsAction actionRef={addButton} testID="agent-binding-add" label={translate('agents:profile.binding.add')}
          onPress={() => { focus.current = 'added'; change([...rows, { node_id: '', workspace_dir: '' }]); }}/>
      </View>
    </SettingsFormGroup>
  </SettingsSection>;
}
