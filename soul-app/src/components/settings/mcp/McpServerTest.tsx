import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import type { Definition, McpConfig, McpTestResult } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import { mcpRequestErrorText } from '../../../../../packages/wire-schema/src/agent_profile_mcp_errors';
import { writeDefinition } from '../../../../../packages/wire-schema/src/agent_profile_mcp_definition';
import { createApiClient } from '../../../api/client';
import { translateShared } from '../../../i18n/appI18n';
import { useTokens } from '../../../theme';
import { GroupedGlassRow, GroupedGlassSheet } from '../../planner/GroupedGlassSheet';
import { useIdentifierStyle } from '../agents/agentParts';
import { WrappedText } from '../context/contextText';
import { SettingsAction, SettingsField, SettingsListRow, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsPickerSheet, SettingsPickerTrigger } from '../SettingsOptionRow';
import { mcpRequestFailure } from './mcpFailure';
import type { McpServerDraft } from './useMcpServerEditor';

export function McpServerTest({ serverUrl, config, value, isNew, dirty, validate, serializedOverrides }: {
  serverUrl: string; config: McpConfig; value: McpServerDraft; isNew: boolean; dirty: boolean; validate(): boolean; serializedOverrides(): Record<string, Definition>;
}) {
  const { t } = useTranslation();
  const tokens = useTokens();
  const styles = useSettingsFormStyles();
  const identifier = useIdentifierStyle();
  const nodes = config.managed_nodes.filter(node => isNew || value.nodeScope.includes(node.node_id));
  const [node, setNode] = useState(nodes[0]?.node_id ?? '');
  const [sheet, setSheet] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<McpTestResult | null>(null);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(false);
  const current = useRef('');
  const signature = JSON.stringify([value, node]);
  current.current = signature;
  useEffect(() => { if (!nodes.some(item => item.node_id === node)) setNode(nodes[0]?.node_id ?? ''); }, [nodes.map(item => item.node_id).join('|'), node]);
  useEffect(() => { setResult(null); setError(''); setExpanded(false); }, [signature]);
  const run = async () => {
    if (testing || !node || !validate()) return;
    setTesting(true); setError(''); setResult(null);
    try {
      const response = await createApiClient(serverUrl).testMcpServer(!isNew && !dirty
        ? { node_id: node, server_id: value.id }
        : { node_id: node, draft_server: { id: value.id.trim() || 'draft', ...writeDefinition(value), node_scope: value.nodeScope, node_overrides: serializedOverrides() } });
      if (current.current === signature) setResult(response);
    } catch (cause) { if (current.current === signature) setError(mcpRequestErrorText(mcpRequestFailure(cause), translateShared)); }
    finally { setTesting(false); }
  };
  const stage = result && !result.ok ? {
    config: 'mcp:testConfigError', connect: 'mcp:testConnectError', initialize: 'mcp:testInitializeError',
    list_tools: 'mcp:testListToolsError', timeout: 'mcp:testTimeout',
  }[result.error_stage] : null;
  return <View testID="mcp-server-test-group" style={{ gap: tokens.spacing.md }}>
    <Text style={styles.heading}>{t('mcp:testConnection')}</Text>
    {nodes.length ? <SettingsField label={t('mcp:testNode')}>
      <SettingsPickerTrigger testID="mcp-server-test-node" accessibilityLabel={t('mcp:testNode')} onPress={() => setSheet(true)} chevronStyle={styles.body}>
        <Text style={[styles.body, identifier]}>{node}</Text>
      </SettingsPickerTrigger>
    </SettingsField> : <Text style={styles.help}>{t('mcp:none')}</Text>}
    <View style={{ alignItems: 'flex-end' }}>
      <SettingsAction testID="mcp-server-test" label={t('mcp:testConnection')} busy={testing} blocked={!node} onPress={() => void run()}/>
    </View>
    {testing ? <Text accessibilityLiveRegion="polite" style={styles.help}>{t('mcp:testingConnection')}</Text> : null}
    {error ? <WrappedText accessibilityRole="alert" style={styles.errorHelp}>{error}</WrappedText> : null}
    {result?.ok ? <View testID="mcp-server-test-success" accessibilityLiveRegion="polite" style={{ gap: tokens.spacing.xs }}>
      <WrappedText style={styles.body}>{t('mcp:testSuccess', { latency: result.latency_ms })}{result.server_info ? ` · ${result.server_info.name}${result.server_info.version ? ` ${result.server_info.version}` : ''}` : ''}</WrappedText>
      <Text style={styles.body}>{t('mcp:toolCount', { count: result.tool_count })}</Text>
      {result.tools.length ? <WrappedText selectable style={[styles.body, identifier]}>{(expanded ? result.tools : result.tools.slice(0, 10)).join(', ')}</WrappedText> : null}
      {result.tools.length > 10 ? <View style={{ alignItems: 'flex-end' }}>
        <SettingsListRow testID="mcp-server-tools-disclosure" divider={false} expanded={expanded}
          title={expanded ? t('app-settings:mcpSettings.hideTools') : `${t('mcp:showTools')} · ${t('mcp:remainingCount', { count: result.tool_count - 10 })}`}
          onPress={() => setExpanded(!expanded)}/>
      </View> : result.tool_count > result.tools.length
        ? <WrappedText style={styles.help}>{t('mcp:remainingCount', { count: result.tool_count - result.tools.length })}</WrappedText> : null}
    </View> : result && !result.ok ? <View>
      <WrappedText style={styles.body}>{t(stage!)}</WrappedText>
      {result.error_message && result.error_message !== `MCP ${result.error_stage} failed` ? <WrappedText style={styles.help}>{result.error_message}</WrappedText> : null}
    </View> : null}
    {sheet ? <SettingsPickerSheet title={t('mcp:testNode')} onClose={() => setSheet(false)} testID="mcp-server-test-node-sheet">
      <GroupedGlassSheet>{nodes.map(item => <GroupedGlassRow key={item.node_id} testID={`mcp-server-test-node-${item.node_id}`}
        selected={node === item.node_id} accessibilityLabel={item.node_id} onPress={() => { setNode(item.node_id); setSheet(false); }}>
        <Text style={[styles.body, identifier]}>{item.node_id}</Text>
      </GroupedGlassRow>)}</GroupedGlassSheet>
    </SettingsPickerSheet> : null}
  </View>;
}
