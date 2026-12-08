import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import type { PersistentDefaultModel, PersistentDefaultsPayload, PersistentDefaultsValue } from '../../api/adminSettingsEndpoints';
import type { ModelPresetAvailability } from '../../../../packages/soul-ui/src/lib/model-preset-availability';
import { reasoningEffortLabel } from '../../../../packages/soul-ui/src/lib/reasoning-effort';
import { PERSISTENT_FALLBACK_MODELS_MAX } from '../../../../packages/wire-schema/src/persistent_session_settings';
import { translate as appTranslate } from '../../i18n/appI18n';
import { useTokens } from '../../theme';
import { readAdminFailure } from './adminSettingsFailure';
import { SettingsLoadState, SettingsSaveResult } from './SettingsAdminStates';
import { SettingsField, SettingsFormGroup, SettingsNotice } from './SettingsFormParts';
import { loadDefaultNodeModelPresets, SettingsModelPresetField } from './SettingsModelPresetField';
import { SettingsOptionRow } from './SettingsOptionRow';
import { moveItem, SettingsOrderList } from './SettingsOrderList';
import { SettingsSection } from './SettingsSection';
import { useSettingsSaveScope, useSettingsWorkspace } from './SettingsWorkspaceContext';
import { useAdminSetting } from './useAdminSetting';

type Payload = PersistentDefaultsPayload & { presets: ModelPresetAvailability[] };

export function PersistentDefaultsSettingsSection({ flattened, serverUrl, active }: { flattened: boolean; serverUrl: string; active: boolean }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const columns = useSettingsWorkspace()?.columns ?? false;
  const setting = useAdminSetting<Payload, PersistentDefaultsValue>({
    serverUrl, active,
    read: async api => {
      const [defaults, presets] = await Promise.all([api.getPersistentDefaults(), loadDefaultNodeModelPresets(api)]);
      return { ...defaults, presets };
    },
    write: async (api, payload, value) => ({ ...await api.updatePersistentDefaults({ value, expectedVersion: payload.version }), presets: payload.presets }),
    toDraft: payload => payload.value,
    describeLoadError: cause => {
      const failure = readAdminFailure(cause);
      return failure.serverMessage ? failure.message : appTranslate('jobs:defaults.loadError', { status: failure.status });
    },
  });
  const { payload, draft } = setting;
  const disabled = setting.loading || setting.saving;
  useSettingsSaveScope('persistent-defaults', { dirty: setting.dirty, busy: setting.saving, canSave: setting.canSave, save: setting.save, discard: setting.discard });

  const rows: PersistentDefaultModel[] = draft ? [{ model_preset: draft.model_preset, reasoning_effort: draft.reasoning_effort }, ...draft.fallback_models] : [];
  const updateRows = (update: (current: PersistentDefaultModel[]) => PersistentDefaultModel[]) => setting.change(current => {
    const [first, ...fallback_models] = update([{ model_preset: current.model_preset, reasoning_effort: current.reasoning_effort }, ...current.fallback_models]);
    return { ...current, ...first!, fallback_models };
  });
  const updateRow = (index: number, patch: Partial<PersistentDefaultModel>) =>
    updateRows(current => current.map((row, position) => position === index ? { ...row, ...patch } : row));

  return <SettingsSection id="persistent-defaults" title={translate('jobs:defaults.title')} flattened={flattened} fullWidthChildIndexes={[0]}>
    <SettingsFormGroup>
      <SettingsLoadState setting={setting} testID="persistent-defaults"/>
      {draft && payload ? <>
        <SettingsNotice text={translate(payload.source === 'catalog' ? 'jobs:defaults.catalogSource' : 'jobs:defaults.savedSource')}/>
        <SettingsOrderList
          disabled={disabled}
          maximum={PERSISTENT_FALLBACK_MODELS_MAX + 1}
          addLabel={translate('jobs:defaults.addFallback')}
          addTestID="persistent-defaults-add"
          onAdd={() => updateRows(current => [...current, { model_preset: '', reasoning_effort: null }])}
          onMove={(index, delta) => updateRows(current => moveItem(current, index, delta))}
          onRemove={index => updateRows(current => current.filter((_, position) => position !== index))}
          rows={rows.map((row, index) => {
            const number = { number: index };
            const efforts = [...payload.presets.find(preset => preset.id === row.model_preset)?.supported_efforts ?? []];
            if (row.reasoning_effort && !efforts.includes(row.reasoning_effort)) efforts.unshift(row.reasoning_effort);
            const effortLabel = index ? translate('jobs:defaults.fallbackEffort', number) : translate('jobs:defaults.effort');
            return {
              fixed: index === 0,
              name: index ? translate('jobs:defaults.fallbackNumber', number) : translate('jobs:defaults.primary'),
              labels: index
                ? { up: translate('jobs:defaults.moveUp', number), down: translate('jobs:defaults.moveDown', number), remove: translate('jobs:defaults.removeFallback', number) }
                : { up: translate('jobs:defaults.primaryMoveUp'), down: translate('jobs:defaults.primaryMoveDown'), remove: translate('jobs:defaults.primaryRemove') },
              content: <View style={{ flexDirection: columns ? 'row' : 'column', alignItems: columns ? 'flex-start' : 'stretch', gap: t.spacing.sm }}>
                <View style={columns ? { flex: 1, minWidth: 0 } : undefined}>
                  <SettingsField label={translate('jobs:common.model')}>
                    <SettingsModelPresetField
                      label={index ? translate('jobs:defaults.fallbackModel', number) : translate('jobs:common.defaultModel')}
                      value={row.model_preset} presets={payload.presets} disabled={disabled}
                      onSelect={model_preset => updateRow(index, { model_preset, reasoning_effort: null })}/>
                  </SettingsField>
                </View>
                <View style={columns ? { flex: 1, minWidth: 0 } : undefined}>
                  <SettingsField label={translate('sessions:reasoningEffort')}>
                    <SettingsOptionRow label={effortLabel} pickerMode="picker" disabled={disabled} emptyLabel={effortLabel}
                      selected={row.reasoning_effort ?? ''}
                      options={[{ id: '', label: translate('sessions:default') }, ...efforts.map(effort => ({ id: effort, label: reasoningEffortLabel(effort) }))]}
                      onSelect={effort => updateRow(index, { reasoning_effort: effort || null })}/>
                  </SettingsField>
                </View>
              </View>,
            };
          })}
        />
      </> : null}
      <SettingsSaveResult setting={setting} testID="persistent-defaults"/>
    </SettingsFormGroup>
  </SettingsSection>;
}
