import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import type { CardDispatchSettings, CardDispatchValue } from '../../api/adminSettingsEndpoints';
import { translate as appTranslate } from '../../i18n/appI18n';
import { readAdminFailure } from './adminSettingsFailure';
import { CardOrchestrationGroup, useCardOrchestrationSetting } from './CardOrchestrationGroup';
import { SettingsLoadState, SettingsSaveResult } from './SettingsAdminStates';
import { SettingsFormGroup, SettingsNumberRow, SettingsToggleRow } from './SettingsFormParts';
import { SettingsSection } from './SettingsSection';
import { useSettingsSaveScope } from './SettingsWorkspaceContext';
import { useAdminSetting } from './useAdminSetting';

type Payload = { settings: CardDispatchSettings; nodeIds: string[] };

const digits = (value: string) => value.replace(/[^0-9]/g, '');

/** Dispatch limits and the central policy share one screen but keep their own versions and results. */
export function CardDispatchSettingsSection({ flattened, serverUrl, active }: { flattened: boolean; serverUrl: string; active: boolean }) {
  const { t: translate } = useTranslation();
  const dispatch = useAdminSetting<Payload, CardDispatchValue>({
    serverUrl, active,
    read: async api => {
      const [{ settings }, { nodes }] = await Promise.all([api.getCardDispatchSettings(), api.listNodes()]);
      return { settings, nodeIds: nodes.map(node => node.nodeId) };
    },
    write: async (api, payload, value) => {
      const { settings } = await api.updateCardDispatchSettings({ expectedVersion: payload.settings.version, ...value });
      return { settings, nodeIds: payload.nodeIds };
    },
    toDraft: ({ settings }) => ({
      nodeConcurrency: settings.nodeConcurrency,
      reviewMeetsDependency: settings.reviewMeetsDependency ?? false,
      startReleasedDependents: settings.startReleasedDependents ?? false,
    }),
    describeLoadError: cause => `${appTranslate('jobs:dispatch.loadError')}\n${readAdminFailure(cause).message}`,
  });
  const orchestration = useCardOrchestrationSetting(serverUrl, active);
  const saving = dispatch.saving || orchestration.saving;
  useSettingsSaveScope('card-dispatch', {
    dirty: dispatch.dirty || orchestration.dirty,
    busy: saving,
    canSave: dispatch.canSave || orchestration.canSave,
    save: async () => { await dispatch.save(); await orchestration.save(); },
    discard: () => { dispatch.discard(); orchestration.discard(); },
  });

  const { payload, draft } = dispatch;
  const disabled = dispatch.loading || saving;
  const nodeKeys = payload && draft
    ? [...new Set(['default', ...payload.nodeIds, ...Object.keys(payload.settings.nodeConcurrency), ...Object.keys(draft.nodeConcurrency)])]
    : [];
  const setLimit = (key: string, text: string) => dispatch.change(current => {
    const nodeConcurrency = { ...current.nodeConcurrency };
    if (text === '' && key !== 'default') delete nodeConcurrency[key];
    else nodeConcurrency[key] = Number(text);
    return { ...current, nodeConcurrency };
  });

  return <SettingsSection id="card-dispatch" title={translate('jobs:dispatch.title')} flattened={flattened} fullWidthChildIndexes={[0, 1, 2]}>
    <SettingsFormGroup title={translate('jobs:dispatch.nodeLimit')}>
      <SettingsLoadState setting={dispatch} testID="card-dispatch"/>
      {draft ? <View>
        {nodeKeys.map(key => {
          const node = key === 'default' ? translate('jobs:dispatch.defaultLimit') : key;
          return <SettingsNumberRow key={key} label={node} accessibilityLabel={translate('jobs:dispatch.nodeLimitLabel', { node })}
            editable={!disabled}
            placeholder={String(draft.nodeConcurrency.default ?? '')}
            value={String(draft.nodeConcurrency[key] ?? '')}
            onChangeText={text => setLimit(key, digits(text))}/>;
        })}
      </View> : null}
    </SettingsFormGroup>
    {draft ? <SettingsFormGroup title={translate('jobs:dispatch.prerequisites')}>
      <SettingsToggleRow label={translate('jobs:dispatch.reviewMeetsDependency')} divider={false}
        value={draft.reviewMeetsDependency} disabled={disabled}
        onValueChange={reviewMeetsDependency => dispatch.change(current => ({ ...current, reviewMeetsDependency }))}/>
      <SettingsToggleRow label={translate('jobs:dispatch.startReleasedDependents')} help={translate('jobs:dispatch.startReleasedHelp')} divider={false}
        value={draft.startReleasedDependents} disabled={disabled}
        onValueChange={startReleasedDependents => dispatch.change(current => ({ ...current, startReleasedDependents }))}/>
      <SettingsSaveResult setting={dispatch} testID="card-dispatch"/>
    </SettingsFormGroup> : null}
    <CardOrchestrationGroup setting={orchestration} disabled={orchestration.loading || saving}/>
  </SettingsSection>;
}
