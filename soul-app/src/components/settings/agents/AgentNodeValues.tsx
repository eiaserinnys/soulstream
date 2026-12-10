import { useTranslation } from 'react-i18next';
import { Text, TouchableOpacity, View } from 'react-native';
import { OVERRIDE_FIELDS, profileBody } from '../../../../../packages/wire-schema/src/agent_profile';
import { mcpProfileName } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import { OVERRIDE_LABEL_KEYS, overrideValueText } from '../../../../../packages/wire-schema/src/agent_profile_overrides';
import { useTokens } from '../../../theme';
import { useContextTranslate, WrappedText } from '../context/contextText';
import { isMcpForbidden } from './agentMcpFailure';
import { useIdentifierStyle } from './agentParts';
import type { AssemblyCountOf } from './useAgentAssemblyCounts';
import type { AgentScopes } from './useAgentScopes';

interface Value {
  key: string;
  label: string;
  value: string;
  source?: 'default' | 'node';
  tone?: 'muted' | 'error';
  identifier?: boolean;
  open?(): void;
}

/** 배치 노드 한 곳에서 적용되는 값 줄: 덮어쓸 수 있는 칸, MCP 프로필, 지침 조립. 누르면 그 값의 탭으로 간다. */
export function AgentNodeValues({ nodeId, scopes, assembly }: { nodeId: string; scopes: AgentScopes; assembly: AssemblyCountOf }) {
  const { t: translate } = useTranslation();
  const text = useContextTranslate();
  const t = useTokens();
  const identifier = useIdentifierStyle();
  const { editor, connectedNodeIds } = scopes;
  const body = profileBody(editor.draft!);
  const own = body.node_bindings.find(binding => binding.node_id === nodeId)?.overrides ?? {};

  const fields = OVERRIDE_FIELDS.map((field): Value => {
    const differs = field in own;
    return {
      key: field,
      label: text(OVERRIDE_LABEL_KEYS[field]),
      value: overrideValueText(field, differs ? own[field] : body[field], text),
      source: differs ? 'node' : 'default',
      identifier: field === 'default_preset' && !!(differs ? own[field] : body[field]),
      open: () => scopes.openField(field),
    };
  });

  const mcp = (): Value[] => {
    const { config, loadFailure } = editor.mcp;
    if (!config && (!loadFailure || isMcpForbidden(loadFailure.cause))) return [];
    const row = { key: 'mcp', label: translate('mcp:mcpProfile') };
    const open = () => scopes.openMcpNode(nodeId);
    if (!config) return [{ ...row, value: translate('agents:assembly.failed'), tone: 'error', open }];
    if (!config.managed_nodes.some(node => node.node_id === nodeId)) return [{ ...row, value: '–', tone: 'muted' }];
    const profileId = editor.mcp.choice(nodeId);
    return [profileId ? { ...row, value: mcpProfileName(config, profileId), source: 'node', open }
      : { ...row, value: translate('mcp:noConnection'), tone: 'muted', open }];
  };

  const assemblyValue = (): Value => {
    const row = { key: 'assembly', label: translate('agents:matrix.assembly'), open: () => scopes.openAssemblyNode(nodeId) };
    if (!connectedNodeIds.includes(nodeId)) return { ...row, value: translate('agents:node.disconnected'), tone: 'muted' };
    const count = assembly(nodeId);
    if (count.status === 'loading') return { ...row, value: translate('agents:matrix.loading'), tone: 'muted' };
    if (count.status === 'error') return { ...row, value: translate('agents:assembly.failed'), tone: 'error' };
    return { ...row, value: translate('agents:matrix.applied', { count: count.included }) };
  };

  const meta = t.foundation.typography.meta;
  const colors = { muted: t.colors.textMuted, error: t.colors.errorText };
  const fit = { flexShrink: 1, maxWidth: '100%' as const };
  const layout = { flexDirection: 'row' as const, flexWrap: 'wrap' as const, alignItems: 'center' as const, columnGap: t.spacing.sm, minHeight: t.hitTarget.min, paddingVertical: t.spacing.xxs };

  return <View>
    <Text style={[meta, { color: t.colors.textMuted, marginTop: t.spacing.sm }]}>{translate('agents:matrix.effective')}</Text>
    {[...fields, ...mcp(), assemblyValue()].map(row => {
      const testID = `agent-node-value-${nodeId}-${row.key}`;
      const content = <>
        <WrappedText testID={`${testID}-label`} style={[t.foundation.typography.body, fit, { flexGrow: 1, color: t.colors.textSecondary }]}>{row.label}</WrappedText>
        <WrappedText testID={`${testID}-value`} style={[row.identifier ? identifier : t.foundation.typography.body, fit,
          { color: row.tone ? colors[row.tone] : t.colors.textPrimary, fontWeight: row.source === 'node' ? '700' : undefined }]}>{row.value}</WrappedText>
        {row.source ? <Text testID={`${testID}-source`} style={[meta, { color: row.source === 'node' ? t.colors.textPrimary : t.colors.textMuted,
          paddingHorizontal: t.spacing.xs, borderRadius: t.radius.capsule, backgroundColor: row.source === 'node' ? t.colors.accentTint : t.colors.surfaceMuted }]}>
          {translate(row.source === 'node' ? 'agents:matrix.nodeOnly' : 'agents:matrix.fromDefault')}
        </Text> : null}
      </>;
      return row.open
        ? <TouchableOpacity key={row.key} testID={testID} accessibilityRole="button" accessibilityLabel={`${nodeId} ${row.label}: ${row.value}`} onPress={row.open} style={[layout, { minHeight: t.hitTarget.min, flexDirection: 'row' }]}>{content}</TouchableOpacity>
        : <View key={row.key} testID={testID} style={layout}>{content}</View>;
    })}
  </View>;
}
