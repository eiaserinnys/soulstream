import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SelectedModelPresetName } from '../sheets/SelectedModelPresetName';
import { ActionSheetIOS, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import type { ApiClient } from '../../api/client';
import type { CardAssignment } from '../../api/cardTypes';
import { useSettingsStore } from '../../store/settingsStore';
import { useSessionStore } from '../../store/sessionStore';
import { buildPlannerContextPresentation } from '../../lib/planner-context-presentation';
import { cardErrorText } from '../../lib/card-server-error';
import { useNewSessionSelection } from '../sheets/useNewSessionSelection';
import { buildNodeActionSheet, buildAgentActionSheet, buildModelPresetActionSheet,
  resolveNodeActionSheetSelection, resolveAgentActionSheetSelection, resolveModelPresetActionSheetSelection } from '../sheets/newSessionSelection';
import { AppModalSurface } from '../AppModalSurface';
import { GlassButton } from '../GlassSurface';
import { useTokens } from '../../theme';
import { FolderSelectionSheet } from './FolderSelectionSheet';
import { cardStyles } from './Card.styles';

export function CardAssignmentSheet({ api, value, onClose, onSave, mode = 'assignment', includeFolder = true, folderOnly = false, startAfterSave = false }: {
  api: ApiClient | null; value: CardAssignment; onClose(): void;
  onSave(value: CardAssignment): Promise<void>; mode?: 'assignment' | 'move' | 'edit'; includeFolder?: boolean; folderOnly?: boolean; startAfterSave?: boolean;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => cardStyles(t), [t]);
  const folders = useSessionStore((state) => state.catalog.folders).filter((folder) => !folder.archived && folder.id !== 'llm' && folder.id !== 'claude');
  const settingsNodeId = useSettingsStore((state) => state.nodeId);
  const [pickingFolder, setPickingFolder] = useState(false);
  const [defaults, setDefaults] = useState(value);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selection = useNewSessionSelection({ visible: true, api, folders, settingsNodeId,
    preserveAgentOnNodeChange: mode === 'edit', defaultFolderId: defaults.folderId, defaultNodeId: mode === 'edit' ? defaults.nodeId : defaults.nodeId ?? settingsNodeId,
    defaultAgentId: defaults.agentId, defaultModelPresetId: defaults.modelPreset });
  const [pickedFolderId, setPickedFolderId] = useState<string | null>(mode === 'assignment' && !value.agentId && value.folderId ? value.folderId : null);
  useEffect(() => {
    if (!api || !pickedFolderId) return;
    let current = true;
    setPending(true);
    setError(null);
    void api.getPlannerFolder(pickedFolderId,{includeCompleted:false}).then(async (detail) => {
      const parent = folders.find((folder) => folder.id === detail.folder.parentFolderId);
      const inherited = parent?.projectPageId ? await api.getPlannerFolder(parent.id, { includeCompleted: false }) : null;
      const { assignment } = buildPlannerContextPresentation({ projectName: parent?.name ?? translate('cards:folder'),
        projectBlocks: inherited?.canOpenPage === false ? [] : inherited?.blocks ?? [],
        folderBlocks: detail.canOpenPage === false ? [] : detail.blocks });
      if (current) setDefaults({ folderId: pickedFolderId, nodeId: assignment?.nodeId ?? null,
        agentId: assignment?.agentId ?? null, modelPreset: assignment?.modelPreset ?? null });
    }).catch((cause) => { if (current) setError(cardErrorText(cause)); })
      .finally(() => { if (current) setPending(false); });
    return () => { current = false; };
  // Catalog is already the selection inventory; changing it must not reset a draft.
  }, [api, pickedFolderId]);
  const pickFolder = () => setPickingFolder(true);
  const pickNode = () => {
    const sheet = buildNodeActionSheet(selection.nodes);
    ActionSheetIOS.showActionSheetWithOptions(sheet, (index) => {
      const result = resolveNodeActionSheetSelection(index, selection.nodes, sheet.cancelButtonIndex);
      if (!result.cancelled) selection.setSelectedNodeId(result.nodeId);
    });
  };
  const pickAgent = () => {
    const sheet = buildAgentActionSheet(selection.agents);
    ActionSheetIOS.showActionSheetWithOptions(sheet, (index) => {
      const result = resolveAgentActionSheetSelection(index, selection.agents, sheet.cancelButtonIndex);
      if (!result.cancelled) selection.setAgentId(result.agentId);
    });
  };
  const pickModel = () => {
    const sheet = buildModelPresetActionSheet(selection.modelPresets);
    ActionSheetIOS.showActionSheetWithOptions(sheet, (index) => {
      const result = resolveModelPresetActionSheetSelection(index, selection.modelPresets, sheet.cancelButtonIndex);
      if (!result.cancelled) selection.setSelectedModelPresetId(result.modelPresetId);
    });
  };
  const save = async () => {
    if (!selection.selectedFolderId || pending) return;
    setPending(true); setError(null);
    try {
      await onSave({ folderId: selection.selectedFolderId, nodeId: mode === 'edit' && !startAfterSave ? selection.selectedNodeId : selection.effectiveNodeId ?? null,
        agentId: selection.agentId, modelPreset: startAfterSave ? selection.effectiveModelPresetId : selection.selectedModelPresetId });
      onClose();
    } catch (cause) { setError(cardErrorText(cause)); }
    finally { setPending(false); }
  };
  const rows = [...(includeFolder || mode === 'move' ? [{ label: translate('cards:folder'), value: selection.selectedFolderName, pick: pickFolder }] : []),
    ...(mode === 'move' || folderOnly ? [] : [{ label: translate('cards:node'), value: selection.selectedNodeName, pick: pickNode },
      { label: translate('cards:agent'), value: selection.selectedAgentName, pick: pickAgent },
      { label: translate('cards:model'), value: <SelectedModelPresetName selection={selection} />, valueLines: 2, pick: pickModel }])];
  if (pickingFolder) return <FolderSelectionSheet api={api} onClose={() => setPickingFolder(false)} onSelect={(id) => {
    if (mode !== 'assignment' || folderOnly) selection.setSelectedFolderId(id);
    else setPickedFolderId(id);
  }} />;
  return <AppModalSurface visible modalId="modal_card_assignment" variant="expanded" presentationStyle="pageSheet" onRequestClose={onClose}>
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={styles.heading}>{translate(folderOnly ? 'cards:selectFolder' : mode === 'move' ? 'folders:move.title' : 'app-cards:assignment.title')}</Text>
      {rows.map((row) => <TouchableOpacity key={row.label} style={styles.row} disabled={pending} onPress={row.pick}>
        <Text style={styles.body}>{row.label}</Text><Text style={[styles.body, { flex: 1, textAlign: 'right' }]} numberOfLines={row.valueLines ?? 1}>{row.value}</Text>
      </TouchableOpacity>)}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {selection.modelPresetSelectionInvalid && mode !== 'move' && !folderOnly ? <Text style={styles.error}>{translate('app-cards:assignment.modelUnavailable')}</Text> : null}
      <View style={styles.actions}>
        <GlassButton onPress={onClose}><Text style={styles.body}>{translate('cards:cancel')}</Text></GlassButton>
        <GlassButton onPress={() => { void save(); }} busy={pending} disabled={!selection.selectedFolderId || (startAfterSave && (!selection.effectiveNodeId || !selection.agentId || !selection.effectiveModelPreset?.available)) || (mode !== 'move' && !folderOnly && ((mode !== 'edit' && !selection.agentId) || selection.modelPresetSelectionInvalid))}>
          <Text style={styles.actionText}>{translate('cards:confirm')}</Text>
        </GlassButton>
      </View>
    </ScrollView>
  </AppModalSurface>;
}
