import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActionSheetIOS, Text, View } from 'react-native';
import { createApiClient } from '../../api/client';
import { ApiHttpError } from '../../api/clientCore';
import type { DefaultExecutionNodePayload } from '../../api/nodeSettingsEndpoints';
import { translate as translateNow } from '../../i18n/appI18n';
import { useAuthStore } from '../../store/authStore';
import { FrameLoading } from '../FrameLoading';
import { buildNodeActionSheet, resolveNodeActionSheetSelection } from '../sheets/newSessionSelection';
import { settingsServerFailure } from './settingsServerFailure';
import { SettingsAction, SettingsFormGroup, SettingsListRow, SettingsNotice, useSettingsFormStyles } from './SettingsFormParts';

export function useDefaultExecutionNode(serverUrl: string) {
  const jwt = useAuthStore(state => state.jwt);
  const revision = useRef(0);
  const [payload, setPayload] = useState<DefaultExecutionNodePayload | null>(null);
  const [selected, setSelected] = useState('');
  const [connected, setConnected] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);

  const savedNodeId = payload?.value?.nodeId ?? '';
  const changed = Boolean(payload && selected && selected !== savedNodeId);

  const load = useCallback(async () => {
    const request = ++revision.current;
    setLoading(true);
    try {
      const api = createApiClient(serverUrl);
      const [next, list] = await Promise.all([api.getDefaultExecutionNode(), api.listNodes()]);
      if (request !== revision.current) return;
      setPayload(next);
      setSelected(next.value?.nodeId ?? '');
      setConnected(list.nodes.filter(node => node.status === 'connected').map(node => node.nodeId).sort());
      setError(null); setLoadFailed(false); setConflict(false); setSaved(false);
    } catch (cause) {
      if (request !== revision.current) return;
      setLoadFailed(true);
      setError(settingsServerFailure(cause).message ?? translateNow('admin:nodePlacement.defaultNode.loadError'));
    } finally {
      if (request === revision.current) setLoading(false);
    }
  }, [serverUrl, jwt]);

  async function save() {
    if (!payload || !changed || conflict || loading) return;
    setError(null); setSaved(false);
    try {
      const result = await createApiClient(serverUrl).updateDefaultExecutionNode({ value: { nodeId: selected }, expectedVersion: payload.version });
      setPayload(result);
      setSelected(result.value?.nodeId ?? '');
      setSaved(true);
    } catch (cause) {
      if (cause instanceof ApiHttpError && cause.status === 409) setConflict(true);
      else setError(settingsServerFailure(cause).message ?? translateNow('admin:nodePlacement.defaultNode.saveError'));
    }
  }

  return {
    payload, selected, connected, loading, error, loadFailed, conflict, saved, changed, load, save,
    sendable: changed && !conflict && !loading,
    choose: (nodeId: string) => { setSelected(nodeId); setError(null); setSaved(false); },
    discard: () => { setSelected(savedNodeId); setError(null); setSaved(false); },
  };
}

export function DefaultExecutionNodeSection({ setting, disabled }: { setting: ReturnType<typeof useDefaultExecutionNode>; disabled: boolean }) {
  const { t: translate } = useTranslation();
  const form = useSettingsFormStyles();
  const { payload, selected, connected, loading, error, loadFailed, conflict, saved } = setting;
  const title = translate('admin:nodePlacement.defaultNode.title');

  const pick = () => {
    const nodes = connected.map(nodeId => ({ nodeId }));
    const sheet = buildNodeActionSheet(nodes, { auto: false });
    ActionSheetIOS.showActionSheetWithOptions(sheet, index => {
      const picked = resolveNodeActionSheetSelection(index, nodes, sheet.cancelButtonIndex, { auto: false });
      if (!picked.cancelled && picked.nodeId) setting.choose(picked.nodeId);
    });
  };
  const value = selected || translate('admin:nodePlacement.defaultNode.unset');
  const mark = selected && !connected.includes(selected) ? translate('admin:nodePlacement.defaultNode.disconnectedMark') : undefined;

  return <SettingsFormGroup title={title}>
    <SettingsNotice text={translate('admin:nodePlacement.defaultNode.description')} />
    {loading && !payload ? <FrameLoading testID="default-node-loading" inline /> : null}
    {payload ? <SettingsListRow testID="default-node-row" accessibilityLabel={[title, value, mark].filter(Boolean).join(', ')}
      title={value} detail={mark} divider={false} disabled={disabled || loading || connected.length === 0} onPress={pick} /> : null}
    {payload && !payload.value ? <SettingsNotice text={translate('admin:nodePlacement.defaultNode.unsetHelp')} /> : null}
    {conflict ? <Text accessibilityRole="alert" style={form.errorHelp}>{translate('jobs:common.conflict')}</Text> : null}
    {error ? <Text accessibilityRole="alert" selectable style={form.errorHelp}>{error}</Text> : null}
    {saved ? <SettingsNotice text={translate('jobs:common.saved')} /> : null}
    {conflict || loadFailed ? <View style={form.actions}>
      <SettingsAction testID="default-node-reload" label={translate('jobs:common.reload')} disabled={loading || disabled} onPress={() => void setting.load()} />
    </View> : null}
  </SettingsFormGroup>;
}
