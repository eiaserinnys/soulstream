import { getAppLocale, translate } from '../../i18n/appI18n';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Text, View } from 'react-native';
import type { ReactNode } from 'react';

import type { PersistentTurnUsageMode } from '../../../../packages/wire-schema/src/persistent_session_settings';
import type {
  PersistentSessionInstruction,
  PersistentSessionResource,
} from '../../api/persistentSessionEndpoints';
import type { ModelPresetAvailability } from '../../../../packages/soul-ui/src/lib/model-preset-availability';
import { formatModelPresetUnavailableReason } from '../sheets/newSessionSelection';
import { effortOptionsForPreset, reasoningEffortLabel } from '../../../../packages/soul-ui/src/lib/reasoning-effort';
import {
  SettingsField as Field,
  SettingsFormGroup as Group,
  SettingsAction as Action,
  SettingsInput as Input,
  SettingsListRow,
  SettingsNotice as Notice,
  SettingsReadOnlyField as ReadOnlyField,
  SettingsToggleRow,
  useSettingsFormStyles,
} from './SettingsFormParts';
import { SettingsOptionRow as OptionRow } from './SettingsOptionRow';
import { SettingsSection } from './SettingsSection';
import { SettingsSegmentedControl } from './SettingsSegmentedControl';
import { useTokens } from '../../theme';

export type PersistentSessionDisplayField =
  | 'show_character'
  | 'animate_character'
  | 'show_generation_separator'
  | 'show_jev_candidates'
  | 'show_work_details'
  | 'notify_node_connected'
  | 'turn_usage_mode';

export type PersistentSessionDisplayValues = Omit<Record<PersistentSessionDisplayField, boolean>, 'turn_usage_mode'> & {
  turn_usage_mode: PersistentTurnUsageMode;
};
export type PersistentSessionDisplayValue = boolean | PersistentTurnUsageMode;
export type PersistentSessionEditorSection = 'account-model' | 'display';

export function PersistentSessionInstructionsFields({
  title = translate('jobs:instructions.title'),
  instructions,
  loading,
  loadError,
  mutationError,
  editingId,
  editingText,
  addingText,
  busy,
  onRetry,
  onEditStart,
  onEditText,
  onEditSave,
  onEditCancel,
  onDelete,
  onAddText,
  onAdd,
}: {
  title?: string;
  instructions: PersistentSessionInstruction[];
  loading: boolean;
  loadError: boolean;
  mutationError: string | null;
  editingId: string | null;
  editingText: string;
  addingText: string;
  busy: boolean;
  onRetry(): void;
  onEditStart(instruction: PersistentSessionInstruction): void;
  onEditText(value: string): void;
  onEditSave(): void;
  onEditCancel(): void;
  onDelete(instruction: PersistentSessionInstruction): void;
  onAddText(value: string): void;
  onAdd(): void;
}) {
  const { t: translate } = useTranslation();
  const styles = useSettingsFormStyles();
  const t = useTokens();
  const formatDate = (value: string) => new Date(value).toLocaleDateString(getAppLocale(), { year: 'numeric', month: 'numeric', day: 'numeric' });
  const detail = (instruction: PersistentSessionInstruction) => [
    instruction.source_turns.length ? instruction.source_turns.join(', ') : null,
    formatDate(instruction.updated_at),
  ].filter(Boolean).join(' · ');

  return <Group title={title}>
    {loading ? <ActivityIndicator color={t.colors.accent} /> : null}
    {loadError ? <View style={styles.block}>
      <Text accessibilityRole="alert" style={styles.error}>{translate('persistent:usage.error')}</Text>
      <Action label={translate('ui:common.retry')} disabled={busy} onPress={onRetry} testID="persistent-instructions-retry" />
    </View> : null}
    {!loading && !loadError && instructions.length === 0 ? <Notice text={translate('jobs:instructions.empty')} /> : null}
    {!loadError ? instructions.map((instruction) => editingId === instruction.id
      ? <View key={instruction.id} style={{ gap: t.spacing.sm }} testID={`persistent-instruction-edit-${instruction.id}`}>
        <Input
          label={translate('cards:instructions')}
          value={editingText}
          onChangeText={onEditText}
          onSubmitEditing={onEditSave}
          returnKeyType="done"
          blurOnSubmit
          editable={!busy}
          testID={`persistent-instruction-input-${instruction.id}`}
        />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.spacing.sm }}>
          <Action label={translate('accounts:common.save')} disabled={busy} primary onPress={onEditSave} testID={`persistent-instruction-save-${instruction.id}`} />
          <Action label={translate('ui:common.cancel')} disabled={busy} onPress={onEditCancel} testID={`persistent-instruction-cancel-${instruction.id}`} />
        </View>
      </View>
      : <View key={instruction.id} style={{ gap: t.spacing.xs }} testID={`persistent-instruction-${instruction.id}`}>
        <SettingsListRow title={instruction.text} detail={detail(instruction)} onPress={() => onEditStart(instruction)} disabled={busy} testID={`persistent-instruction-open-${instruction.id}`} />
        <View style={{ flexDirection: 'row', gap: t.spacing.sm }}>
          <Action label={translate('ui:common.delete')} disabled={busy} onPress={() => onDelete(instruction)} testID={`persistent-instruction-delete-${instruction.id}`} />
        </View>
      </View>) : null}
    {!loadError ? <View style={{ gap: t.spacing.sm }}>
      <Input
        label={translate('app-settings:persistentSessionSettingsFields.newInstruction')}
        value={addingText}
        placeholder={translate('app-settings:persistentSessionSettingsFields.addStandingInstruction')}
        onChangeText={onAddText}
        onSubmitEditing={onAdd}
        returnKeyType="done"
        blurOnSubmit
        editable={!busy}
        testID="persistent-instruction-add-input"
      />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.spacing.sm }}>
        <Action label={translate('jobs:common.add')} disabled={busy || !addingText.trim()} primary onPress={onAdd} testID="persistent-instruction-add" />
      </View>
      {mutationError ? <Text accessibilityRole="alert" style={styles.error}>{mutationError}</Text> : null}
    </View> : null}
  </Group>;
}

export function persistentSessionRuntimeLabels(session: PersistentSessionResource, presets: ModelPresetAvailability[]) {
  const presetLabel = (id: string | null) => id ? presets.find((item) => item.id === id)?.label ?? id : translate('jobs:persistent.unknownModel');
  const current = session.runtime.current_model;
  const pending = session.runtime.pending;
  return {
    currentModel: [current.model_preset ? presetLabel(current.model_preset) : null, current.model].filter(Boolean).join(' · ') || translate('jobs:persistent.unknownModel'),
    pending: pending ? translate('app-settings:persistentSessionSettingsFields.value1FromTheNextRun', { value1: presetLabel(pending.target_model_preset) }) : translate('app-settings:persistentSessionSettingsFields.noPendingChanges'),
  };
}

export function PersistentSessionRuntimeFields({ session, presets, modelNotice = null }: {
  session: PersistentSessionResource;
  presets: ModelPresetAvailability[];
  /** Note under the pending change: the save queued nothing, or the session moves to another node at the next chat it gets while idle. */
  modelNotice?: string | null;
}) {
  const { t: translate } = useTranslation();
  const runtime = persistentSessionRuntimeLabels(session, presets);
  return <Group title={translate('app-settings:persistentSessionSettingsFields.currentDetails')}>
    <ReadOnlyField label={translate('jobs:persistent.currentModel')} value={runtime.currentModel} />
    <ReadOnlyField label={translate('jobs:persistent.pendingChange')} value={runtime.pending} />
    {modelNotice ? <Notice text={modelNotice} /> : null}
  </Group>;
}

/**
 * Reasoning effort of a persistent session's default model, below the model choice.
 * `value` null follows the preset default, which the row shows as chosen. Presets without efforts show nothing.
 */
export function PersistentModelEffortRow({ preset, value, onSelect }: {
  preset: ModelPresetAvailability | undefined;
  value: string | null;
  onSelect(value: string): void;
}) {
  const { t: translate } = useTranslation();
  const efforts = effortOptionsForPreset(preset);
  if (!efforts.length) return null;
  const label = translate('sessions:reasoningEffort');
  return <Field label={label}>
    <OptionRow label={label} selected={value ?? preset?.default_effort ?? ''} options={efforts.map((effort) => ({ id: effort, label: reasoningEffortLabel(effort) }))} onSelect={onSelect} emptyLabel={label} />
  </Field>;
}

export function PersistentSessionSettingsFields({
  section,
  session,
  name,
  onNameChange,
  modelPreset,
  onModelChange,
  modelEffort,
  onEffortChange,
  modelNode,
  nodeOptions,
  onNodeChange,
  modelPresets,
  presets,
  display,
  displaySaving,
  onDisplayChange,
  loadingTargets,
  targetsError,
  onRetryTargets,
  modelError,
  defaultsNotice,
  nodeMissing,
  modelNotice,
  quota,
}: {
  section: PersistentSessionEditorSection;
  session: PersistentSessionResource;
  name: string;
  onNameChange(value: string): void;
  modelPreset: string;
  onModelChange(value: string): void;
  modelEffort: string | null;
  onEffortChange(value: string): void;
  /** Node the default model runs on; the row shows only when there is more than one node to choose. */
  modelNode: string;
  nodeOptions: readonly string[];
  onNodeChange(value: string): void;
  /** Models of the chosen node, for the model and effort rows. `presets` stays the session's own node's list. */
  modelPresets: ModelPresetAvailability[];
  presets: ModelPresetAvailability[];
  display: PersistentSessionDisplayValues;
  displaySaving: boolean;
  onDisplayChange(field: PersistentSessionDisplayField, value: PersistentSessionDisplayValue): void;
  loadingTargets: boolean;
  targetsError: string | null;
  onRetryTargets(): void;
  modelError: string | null;
  defaultsNotice: string | null;
  nodeMissing: boolean;
  modelNotice: string | null;
  quota?: ReactNode;
}) {
  const { t: translate } = useTranslation();
  const styles = useSettingsFormStyles();
  const t = useTokens();
  const accountFields = <>
    <Input label={translate('jobs:persistent.name')} value={name} onChangeText={onNameChange} />
    <ReadOnlyField label={translate('agents:profile.label')} value={session.agent_name ?? session.agent_id ?? translate('app-settings:persistentSessionSettingsFields.noProfileInformation')} />
    {nodeMissing ? <Text accessibilityRole="alert" style={styles.error}>{translate('jobs:persistent.unknownNode')}</Text> : null}
    {targetsError ? <View><Text accessibilityRole="alert" style={styles.error}>{targetsError}</Text><Action label={translate('ui:common.retry')} onPress={onRetryTargets} testID="persistent-targets-retry" /></View> : null}
    {defaultsNotice ? <Notice text={defaultsNotice} /> : null}
    {nodeOptions.length > 1 ? <Field label={translate('jobs:dispatch.executionNode')}>
      <OptionRow label={translate('jobs:dispatch.executionNode')} selected={modelNode} options={nodeOptions.map((nodeId) => ({ id: nodeId, label: nodeId }))} onSelect={onNodeChange} emptyLabel={translate('agents:assignment.noNodesOption')} />
    </Field> : null}
    <Field label={translate('jobs:common.defaultModel')}>
      <OptionRow label={translate('jobs:common.defaultModel')} loading={loadingTargets} selected={modelPreset} options={modelPresets.map((preset) => ({
        id: preset.id,
        label: preset.label,
        available: preset.available,
        reason: formatModelPresetUnavailableReason(preset),
      }))} onSelect={onModelChange} emptyLabel={translate('app-settings:persistentSessionSettingsFields.noModelsAreAvailable')} />
    </Field>
    <PersistentModelEffortRow preset={modelPresets.find((preset) => preset.id === modelPreset)} value={modelEffort} onSelect={onEffortChange} />
    {modelError ? <Text accessibilityRole="alert" style={styles.error}>{modelError}</Text> : null}
    {!modelPreset && !loadingTargets ? <Notice text={translate('app-settings:persistentSessionSettingsFields.chooseADefaultModelToSave')} /> : null}
  </>;
  const displayFields = <>
    <SettingsToggleRow
      label={translate('persistent:session.showCharacter')}
      value={display.show_character}
      disabled={displaySaving}
      testID="persistent-show-character"
      onValueChange={(value) => onDisplayChange('show_character', value)}
    />
    <SettingsToggleRow
      label={translate('jobs:persistent.animateCharacter')}
      value={display.animate_character}
      disabled={displaySaving}
      testID="persistent-animate-character"
      onValueChange={(value) => onDisplayChange('animate_character', value)}
    />
    <SettingsToggleRow
      label={translate('jobs:persistent.showGenerationSeparator')}
      value={display.show_generation_separator}
      disabled={displaySaving}
      testID="persistent-show-generation-separator"
      help={translate('app-settings:persistentSessionSettingsFields.historyIsKeptWhenDisplayIsOff')}
      onValueChange={(value) => onDisplayChange('show_generation_separator', value)}
    />
    <SettingsToggleRow
      label={translate('jobs:persistent.showJevCandidates')}
      value={display.show_jev_candidates}
      disabled={displaySaving}
      testID="persistent-show-jev-candidates"
      help={translate('app-settings:persistentSessionSettingsFields.showCandidatesBelowYourMessage')}
      onValueChange={(value) => onDisplayChange('show_jev_candidates', value)}
    />
    <SettingsToggleRow
      label={translate('jobs:persistent.showWorkDetails')}
      value={display.show_work_details}
      disabled={displaySaving}
      testID="persistent-show-work-details"
      help={translate('jobs:persistent.workDetailsHelp')}
      onValueChange={(value) => onDisplayChange('show_work_details', value)}
    />
    <SettingsToggleRow
      label={translate('jobs:persistent.notifyNodeConnected')}
      value={display.notify_node_connected}
      disabled={displaySaving}
      testID="persistent-notify-node-connected"
      help={translate('jobs:persistent.notifyNodeConnectedHelp')}
      onValueChange={(value) => onDisplayChange('notify_node_connected', value)}
    />
    <View style={{ gap: t.spacing.xs }}>
      <Text style={styles.label}>{translate('jobs:persistent.turnUsage')}</Text>
      <SettingsSegmentedControl<PersistentTurnUsageMode>
        id="persistent-turn-usage"
        value={display.turn_usage_mode}
        disabled={displaySaving}
        options={[
          { value: 'collapsed', label: translate('jobs:persistent.collapsed') },
          { value: 'expanded', label: translate('jobs:persistent.expanded') },
          { value: 'hidden', label: translate('jobs:persistent.hidden') },
        ]}
        onChange={(value) => onDisplayChange('turn_usage_mode', value)}
      />
    </View>
  </>;

  if (section === 'account-model') {
    return <SettingsSection id="persistent-editor-groups" title="" flattened fullWidthChildIndexes={quota ? [2] : []}>
      <Group>{accountFields}</Group>
      <PersistentSessionRuntimeFields session={session} presets={presets} modelNotice={modelNotice} />
      {quota}
    </SettingsSection>;
  }
  return <SettingsSection id="persistent-editor-display" title="" flattened>{session.persistent ? <Group>
    {displayFields}
  </Group> : null}</SettingsSection>;
}
