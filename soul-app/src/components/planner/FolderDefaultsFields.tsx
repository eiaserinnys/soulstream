import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ActionSheetIOS, Text } from 'react-native';
import type { ApiClient } from '../../api/client';
import { nodeDisplayName, type FolderExecutionDefaults } from '../../lib/folder-settings';
import { useTokens } from '../../theme';
import { SelectedModelPresetName } from '../sheets/SelectedModelPresetName';
import { useNewSessionSelection } from '../sheets/useNewSessionSelection';
import {
  buildAgentActionSheet,
  buildModelPresetActionSheet,
  buildNodeActionSheet,
  resolveAgentActionSheetSelection,
  resolveModelPresetActionSheetSelection,
  resolveNodeActionSheetSelection,
} from '../sheets/newSessionSelection';
import { GroupedGlassSheet } from './GroupedGlassSheet';
import { SessionSelectionRow } from './SessionSelectionRow';
import { makeStyles } from './SessionSuccessionSheet.styles';

export interface FolderDefaultsFieldsChange {
  value: FolderExecutionDefaults;
  valid: boolean;
}

/** Node, agent and model rows of the folder's own execution defaults. The value at mount is read once. */
export function FolderDefaultsFields({ api, initial, disabled, onChange }: {
  api: ApiClient | null;
  initial: FolderExecutionDefaults;
  disabled?: boolean;
  onChange(change: FolderDefaultsFieldsChange): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const opening = useRef(initial).current;
  const selection = useNewSessionSelection({
    visible: true, api, folders: [], settingsNodeId: null,
    defaultNodeId: opening.nodeId, defaultAgentId: opening.agentId, defaultModelPresetId: opening.modelPreset,
  });
  const node = selection.selectedNodeId;
  const agent = selection.agentId;
  const model = selection.selectedModelPresetId;
  const selectedAgent = selection.agents.find((item) => item.id === agent);
  const agentKnown = !agent || selection.agents.length === 0 || Boolean(selectedAgent);
  const valid = Boolean(node && agent && agentKnown && !selection.modelPresetSelectionInvalid);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  useEffect(() => {
    onChangeRef.current({ value: { nodeId: node, agentId: agent, modelPreset: model }, valid });
  }, [agent, model, node, valid]);

  const pickNode = () => {
    const sheet = buildNodeActionSheet(selection.nodes);
    ActionSheetIOS.showActionSheetWithOptions(sheet, (index) => {
      const picked = resolveNodeActionSheetSelection(index, selection.nodes, sheet.cancelButtonIndex);
      if (!picked.cancelled) {
        selection.setSelectedNodeId(picked.nodeId);
        selection.setAgentId(null);
        selection.setSelectedModelPresetId(null);
      }
    });
  };
  const pickAgent = () => {
    const sheet = buildAgentActionSheet(selection.agents);
    ActionSheetIOS.showActionSheetWithOptions(sheet, (index) => {
      const picked = resolveAgentActionSheetSelection(index, selection.agents, sheet.cancelButtonIndex);
      if (!picked.cancelled) selection.setAgentId(picked.agentId);
    });
  };
  const pickModel = () => {
    const sheet = buildModelPresetActionSheet(selection.modelPresets);
    ActionSheetIOS.showActionSheetWithOptions(sheet, (index) => {
      const picked = resolveModelPresetActionSheetSelection(index, selection.modelPresets, sheet.cancelButtonIndex);
      if (!picked.cancelled) selection.setSelectedModelPresetId(picked.modelPresetId);
    });
  };
  const unset = <Text style={{ color: t.colors.textTertiary }}>{translate('app-planner:settings.choose')}</Text>;
  return <GroupedGlassSheet testID="folder-defaults-fields">
    <SessionSelectionRow testID="folder-defaults-node" label={translate('folders:settings.node')} accessibilityLabel={translate('app-planner:settings.defaultNode')} styles={styles}
      value={node ? nodeDisplayName(node, selection.nodes) : unset} disabled={disabled} onPress={pickNode} />
    <SessionSelectionRow testID="folder-defaults-agent" label={translate('cards:agent')} accessibilityLabel={translate('app-planner:settings.defaultAgent')} styles={styles}
      value={agent ? selectedAgent?.name || agent : unset} disabled={disabled || !node} onPress={pickAgent} />
    <SessionSelectionRow testID="folder-defaults-model" label={translate('cards:model')} accessibilityLabel={translate('cards:defaultModel')} styles={styles} valueLines={2}
      value={agent || model ? <SelectedModelPresetName selection={selection} /> : unset} disabled={disabled || !node} onPress={pickModel} />
  </GroupedGlassSheet>;
}
