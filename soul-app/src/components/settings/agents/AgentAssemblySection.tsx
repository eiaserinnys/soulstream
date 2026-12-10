import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import type { AssemblyTarget } from '../../../../../packages/wire-schema/src/agent_profile_context';
import type { ProfileDraft } from '../../../../../packages/wire-schema/src/agent_profile';
import { useTokens } from '../../../theme';
import { SettingsFormGroup, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsDivider } from '../SettingsSection';
import { AgentAssemblyNode } from './AgentAssemblyNode';

/** 조립 결과: 배치 노드마다 한 줄. 펼친 노드만 읽는다. */
export function AgentAssemblySection({ serverUrl, target, draft, nodeIds, connectedNodeIds, focusNodeId, onFocusHandled }: {
  serverUrl: string;
  target: AssemblyTarget;
  draft: ProfileDraft | null;
  nodeIds: string[];
  connectedNodeIds: string[];
  focusNodeId?: string;
  onFocusHandled(): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const backendOf = (nodeId: string) => draft?.node_bindings.find(binding => binding.node_id === nodeId)?.overrides?.backend ?? draft?.backend ?? 'claude';
  return <SettingsFormGroup title={translate('agents:assembly.title')}>
    {nodeIds.length === 0 ? <Text style={styles.help}>{translate('agents:assembly.noPlacedNodes')}</Text>
      : <View style={{ gap: t.spacing.md }}>
        {nodeIds.map((nodeId, index) => <View key={nodeId} style={{ gap: t.spacing.md }}>
          {index > 0 ? <SettingsDivider/> : null}
          <AgentAssemblyNode serverUrl={serverUrl} nodeId={nodeId} connected={connectedNodeIds.includes(nodeId)} target={target} initialBackend={backendOf(nodeId)}
            focused={focusNodeId === nodeId} onFocusHandled={onFocusHandled}/>
        </View>)}
      </View>}
  </SettingsFormGroup>;
}
