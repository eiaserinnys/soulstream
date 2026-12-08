import { useTranslation } from 'react-i18next';

import type { SummarySettingsPayload } from '../../api/adminSettingsEndpoints';
import type { SummaryPart, SummarySettingsValue } from '../../../../packages/wire-schema/src/summary_settings';
import type { ModelPresetAvailability } from '../../../../packages/soul-ui/src/lib/model-preset-availability';
import { asRecord } from '../../../../packages/wire-schema/src/json_record';
import { translate as appTranslate } from '../../i18n/appI18n';
import { readAdminFailure } from './adminSettingsFailure';
import { SettingsLoadState, SettingsSaveResult } from './SettingsAdminStates';
import { SettingsFormGroup, SettingsNotice, SettingsToggleRow } from './SettingsFormParts';
import { loadDefaultNodeModelPresets, SettingsModelPresetField } from './SettingsModelPresetField';
import { moveItem, SettingsOrderList } from './SettingsOrderList';
import { SettingsSection } from './SettingsSection';
import { useSettingsSaveScope } from './SettingsWorkspaceContext';
import { useAdminSetting } from './useAdminSetting';

const SUMMARY_MODELS_MAX = 5;
const PARTS = [
  { key: 'turn', titleKey: 'jobs:summary.turn' },
  { key: 'session', titleKey: 'jobs:summary.session' },
] as const;
type Payload = SummarySettingsPayload & { presets: ModelPresetAvailability[] };

function issueText(issue: unknown): string | undefined {
  const entry = asRecord(issue);
  const params = asRecord(entry?.params);
  const part = PARTS.find(({ key }) => key === params?.section);
  if (!entry || !params || !part) return undefined;
  const title = appTranslate(part.titleKey);
  const { limit, model } = params;
  switch (entry.code) {
    case 'empty_enabled': return appTranslate('jobs:summary.emptyEnabled', { title });
    case 'model_limit': return typeof limit === 'number' ? appTranslate('jobs:summary.issue.modelLimit', { title, limit }) : undefined;
    case 'model_missing': return typeof model === 'string' ? appTranslate('jobs:summary.issue.modelMissing', { title, model }) : undefined;
    case 'model_unsupported': return typeof model === 'string' ? appTranslate('jobs:summary.issue.modelUnsupported', { title, model }) : undefined;
    case 'model_duplicate': return typeof model === 'string' ? appTranslate('jobs:summary.issue.modelDuplicate', { title, model }) : undefined;
  }
  return undefined;
}

function saveErrors(cause: unknown): string[] {
  const failure = readAdminFailure(cause);
  if (failure.code === 'SUMMARY_SETTINGS_INVALID' && failure.issues?.length) {
    const messages = failure.issues.map(issueText);
    if (messages.every((message): message is string => message !== undefined)) return messages;
  }
  return [failure.message];
}

/** The two cases the server would refuse, stopped before sending: an enabled empty list or an unfilled row. */
function draftProblem(value: SummarySettingsValue): string | null {
  for (const { key, titleKey } of PARTS) {
    const title = appTranslate(titleKey);
    const part = value[key];
    if (part.model_presets.some(id => id === '')) return appTranslate('jobs:summary.missingModel', { title });
    if (part.enabled && part.model_presets.length === 0) return appTranslate('jobs:summary.emptyEnabled', { title });
  }
  return null;
}

export function SummarySettingsSection({ flattened, serverUrl, active }: { flattened: boolean; serverUrl: string; active: boolean }) {
  const { t: translate } = useTranslation();
  const setting = useAdminSetting<Payload, SummarySettingsValue>({
    serverUrl, active,
    read: async api => {
      const [summaries, presets] = await Promise.all([api.getSummarySettings(), loadDefaultNodeModelPresets(api)]);
      return { ...summaries, presets };
    },
    write: async (api, payload, value) => ({ ...await api.updateSummarySettings({ value, expectedVersion: payload.version }), presets: payload.presets }),
    toDraft: payload => payload.value,
    validate: draftProblem,
    describeLoadError: cause => {
      const failure = readAdminFailure(cause);
      return failure.serverMessage ? failure.message : appTranslate('jobs:summary.loadError', { status: failure.status });
    },
    describeSaveError: saveErrors,
  });
  const { payload, draft } = setting;
  const disabled = setting.loading || setting.saving;
  useSettingsSaveScope('summaries', { dirty: setting.dirty, busy: setting.saving, canSave: setting.canSave, save: setting.save, discard: setting.discard });
  const presets = payload?.presets.filter(preset => payload.selectable_preset_ids.includes(preset.id)) ?? [];
  const updatePart = (key: keyof SummarySettingsValue, update: (part: SummaryPart) => Partial<SummaryPart>) =>
    setting.change(current => ({ ...current, [key]: { ...current[key], ...update(current[key]) } }));

  return <SettingsSection id="summaries" title={translate('jobs:summary.title')} flattened={flattened} fullWidthChildIndexes={[0, 1, 2]}>
    {draft && !setting.loadError ? null : <SettingsFormGroup><SettingsLoadState setting={setting} testID="summaries"/></SettingsFormGroup>}
    {draft ? PARTS.map(({ key, titleKey }) => {
      const title = translate(titleKey);
      const part = draft[key];
      return <SettingsFormGroup key={key} title={title}>
        <SettingsToggleRow label={translate('jobs:summary.enabled')} accessibilityLabel={translate('jobs:summary.enablePart', { title })} divider={false}
          help={key === 'session' ? translate('jobs:summary.sessionHelp') : undefined}
          value={part.enabled} disabled={disabled} onValueChange={enabled => updatePart(key, () => ({ enabled }))}/>
        <SettingsNotice text={translate('jobs:summary.modelOrder')}/>
        <SettingsOrderList
          disabled={disabled}
          maximum={SUMMARY_MODELS_MAX}
          addLabel={translate('jobs:summary.addModel')}
          addAccessibilityLabel={translate('jobs:summary.addPartModel', { title })}
          addTestID={`summaries-add-${key}`}
          onAdd={() => updatePart(key, current => ({ model_presets: [...current.model_presets, ''] }))}
          onMove={(index, delta) => updatePart(key, current => ({ model_presets: moveItem(current.model_presets, index, delta) }))}
          onRemove={index => updatePart(key, current => ({ model_presets: current.model_presets.filter((_, position) => position !== index) }))}
          rows={part.model_presets.map((presetId, index) => {
            const position = { title, number: index + 1 };
            return {
              name: translate('jobs:summary.modelNumber', position),
              labels: { up: translate('jobs:summary.moveUp', position), down: translate('jobs:summary.moveDown', position), remove: translate('jobs:summary.removeModel', position) },
              content: <SettingsModelPresetField label={translate('jobs:summary.partModel', position)} value={presetId} presets={presets} disabled={disabled}
                onSelect={next => updatePart(key, current => ({ model_presets: current.model_presets.map((id, at) => at === index ? next : id) }))}/>,
            };
          })}
        />
      </SettingsFormGroup>;
    }) : null}
    {setting.errors.length || setting.conflict || setting.saved
      ? <SettingsFormGroup><SettingsSaveResult setting={setting} testID="summaries"/></SettingsFormGroup> : null}
  </SettingsSection>;
}
