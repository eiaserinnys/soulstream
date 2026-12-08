import { useTranslation } from 'react-i18next';

import type { CardOrchestrationPayload } from '../../api/adminSettingsEndpoints';
import { parseOrchestrationPolicy, type OrchestrationCandidate, type OrchestrationPolicy } from '../../../../packages/wire-schema/src/card_orchestration';
import { translate as appTranslate } from '../../i18n/appI18n';
import { SettingsLoadState, SettingsSaveResult } from './SettingsAdminStates';
import { SettingsFieldPair, SettingsFormGroup, SettingsInput, SettingsNotice, SettingsToggleRow } from './SettingsFormParts';
import { moveItem, SettingsOrderList } from './SettingsOrderList';
import { useSettingsWorkspace } from './SettingsWorkspaceContext';
import { useAdminSetting } from './useAdminSetting';

function policyProblem(policy: OrchestrationPolicy): string | null {
  try { parseOrchestrationPolicy(policy); return null; } catch { return appTranslate('app-settings:cardDispatchSettings.checkThePolicy'); }
}

export function useCardOrchestrationSetting(serverUrl: string, active: boolean) {
  return useAdminSetting<CardOrchestrationPayload, OrchestrationPolicy>({
    serverUrl, active,
    read: api => api.getCardOrchestrationSettings(),
    write: (api, payload, policy) => api.updateCardOrchestrationSettings({ expectedVersion: payload.settings.version, policy: parseOrchestrationPolicy(policy) }),
    toDraft: payload => payload.settings.policy,
    validate: policyProblem,
  });
}

const FIELDS = [
  { key: 'agentId', label: 'jobs:dispatch.agentProfile', aria: 'jobs:dispatch.priorityAgent' },
  { key: 'modelPreset', label: 'jobs:dispatch.modelPreset', aria: 'jobs:dispatch.priorityPreset' },
  { key: 'nodeId', label: 'jobs:dispatch.executionNode', aria: 'jobs:dispatch.priorityNode' },
] as const;
const FOLDERS = [
  { key: 'sessionFolderId', label: 'jobs:dispatch.archiveFolderOptional', aria: 'jobs:dispatch.archiveFolder', placeholder: 'jobs:dispatch.archiveFolderPlaceholder' },
  { key: 'systemFolderParentId', label: 'jobs:dispatch.parentFolderOptional', aria: 'jobs:dispatch.parentFolder', placeholder: 'jobs:dispatch.parentFolderPlaceholder' },
] as const;

export function CardOrchestrationGroup({ setting, disabled }: { setting: ReturnType<typeof useCardOrchestrationSetting>; disabled: boolean }) {
  const { t: translate } = useTranslation();
  const { payload, draft } = setting;
  const wide = useSettingsWorkspace()?.wide ?? false;
  const updateCandidates = (update: (current: OrchestrationCandidate[]) => OrchestrationCandidate[]) =>
    setting.change(current => ({ ...current, candidates: update(current.candidates) }));
  const updateCandidate = (index: number, patch: Partial<OrchestrationCandidate>) =>
    updateCandidates(current => current.map((item, position) => position === index ? { ...item, ...patch } : item));

  return <SettingsFormGroup title={translate('jobs:dispatch.centralTitle')}>
    <SettingsNotice text={translate('jobs:dispatch.centralHelp')}/>
    <SettingsLoadState setting={setting} testID="card-orchestration"/>
    {draft && payload ? <>
      <SettingsToggleRow label={translate('jobs:dispatch.enableAutomatic')} divider={false} value={draft.enabled} disabled={disabled}
        onValueChange={enabled => setting.change(current => ({ ...current, enabled }))}/>
      <SettingsNotice text={translate('jobs:dispatch.usageFreshness')}/>
      <SettingsOrderList
        disabled={disabled}
        addLabel={translate('jobs:dispatch.addCandidate')}
        addTestID="card-orchestration-add"
        onAdd={() => updateCandidates(current => [...current, { agentId: '', nodeId: '', modelPreset: '', minimumRemainingPercent: 15 }])}
        onMove={(index, delta) => updateCandidates(current => moveItem(current, index, delta))}
        onRemove={index => updateCandidates(current => current.filter((_, position) => position !== index))}
        rows={draft.candidates.map((item, index) => {
          const priority = { priority: index + 1 };
          const textField = (field: typeof FIELDS[number]) => <SettingsInput label={translate(field.label)} accessibilityLabel={translate(field.aria, priority)}
            autoCapitalize="none" autoCorrect={false} editable={!disabled} value={item[field.key]}
            onChangeText={value => updateCandidate(index, { [field.key]: value })}/>;
          return {
            name: translate('jobs:dispatch.priority', priority),
            labels: { up: translate('jobs:dispatch.movePriorityUp', priority), down: translate('jobs:dispatch.movePriorityDown', priority), remove: translate('jobs:dispatch.removePriority', priority) },
            content: <>
              <SettingsFieldPair sideBySide={wide}>{textField(FIELDS[0])}{textField(FIELDS[1])}</SettingsFieldPair>
              <SettingsFieldPair sideBySide={wide}>
                {textField(FIELDS[2])}
                <SettingsInput label={translate('jobs:dispatch.minRemaining')} accessibilityLabel={translate('jobs:dispatch.priorityMinRemaining', priority)}
                  keyboardType="number-pad" editable={!disabled} value={String(item.minimumRemainingPercent)}
                  onChangeText={value => updateCandidate(index, { minimumRemainingPercent: Number(value.replace(/[^0-9]/g, '')) })}/>
              </SettingsFieldPair>
            </>,
          };
        })}
      />
      {FOLDERS.map(folder => <SettingsInput key={folder.key} label={translate(folder.label)} accessibilityLabel={translate(folder.aria)}
        placeholder={translate(folder.placeholder)} autoCapitalize="none" autoCorrect={false} editable={!disabled}
        value={draft[folder.key] ?? ''}
        onChangeText={value => setting.change(current => ({ ...current, [folder.key]: value || null }))}/>)}
      <SettingsNotice text={translate('jobs:dispatch.archiveFolderHelp')}/>
      <SettingsNotice text={translate('jobs:dispatch.policyVersion', { version: payload.settings.version, state: payload.status?.state ? ` · ${payload.status.state}` : '', reason: payload.status?.reason ? ` · ${payload.status.reason}` : '' })}/>
    </> : null}
    <SettingsSaveResult setting={setting} testID="card-orchestration" savedText={translate('jobs:dispatch.policySaved')}/>
  </SettingsFormGroup>;
}
