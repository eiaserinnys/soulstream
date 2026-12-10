import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import type { AgentMcpPreview as Preview } from '../../../api/agentMcpEndpoints';
import { useTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { SettingsAction, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsSegmentedControl } from '../SettingsSegmentedControl';
import { isMcpUnavailable, mcpRequestFailureText } from './agentMcpFailure';
import { useIdentifierStyle } from './agentParts';
import type { AgentMcp } from './useAgentMcp';

type Variant = 'normal' | 'restricted';

/** 펼친 노드 줄의 실행 미리보기. 펼친 줄만 읽는다. */
export function AgentMcpPreview({ mcp, nodeId, onRead }: { mcp: AgentMcp; nodeId: string; onRead?(): void }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const identifier = useIdentifierStyle();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [failure, setFailure] = useState<{ cause: unknown } | null>(null);
  const [reading, setReading] = useState(true);
  const [variant, setVariant] = useState<Variant>('normal');
  const [attempt, setAttempt] = useState(0);
  const profileId = mcp.choice(nodeId);
  const saved = mcp.savedProfile(nodeId);
  const disconnecting = !profileId && !!saved;
  const override = profileId && profileId !== saved ? profileId : undefined;

  useEffect(() => {
    if (!reading) onRead?.();
  }, [reading]);

  useEffect(() => {
    if (disconnecting) return;
    let active = true;
    setReading(true);
    mcp.preview(nodeId, override).then(result => {
      if (!active) return;
      setPreview(result);
      setFailure(null);
      setReading(false);
      if (!result.isolation_enabled) setVariant('normal');
    }, cause => {
      if (!active) return;
      setFailure({ cause });
      setReading(false);
    });
    return () => { active = false; };
  }, [mcp.agentId, nodeId, disconnecting, override, mcp.config?.current_revision, attempt]);

  const meta = styles.help;
  if (disconnecting) return <Text style={styles.help}>{translate('mcp:disconnectOnSave')}</Text>;
  if (failure) return <View style={{ gap: t.spacing.sm }}>
    <Text accessibilityRole="alert" style={styles.errorHelp}>{isMcpUnavailable(failure.cause) ? translate('agents:node.disconnected') : mcpRequestFailureText(failure.cause)}</Text>
    <View style={styles.actions}>
      <SettingsAction testID={`agent-mcp-retry-${nodeId}`} label={translate('mcp:retry')} accessibilityLabel={translate('mcp:retry')} busy={reading} onPress={() => setAttempt(value => value + 1)}/>
    </View>
  </View>;
  const current = preview?.[variant];
  if (!preview || !current) return <FrameLoading inline text={translate('mcp:loadingPreview')}/>;

  const upToDate = preview.applied_mode === 'central' && preview.applied_revision === preview.current_revision;
  const revision = preview.applied_mode !== 'central' ? translate('mcp:localSettings')
    : upToDate ? translate('mcp:centralRevision', { revision: preview.applied_revision })
      : translate('mcp:olderRevision', { applied: preview.applied_revision, current: preview.current_revision });
  return <View style={{ gap: t.spacing.sm }}>
    {preview.isolation_enabled ? <SettingsSegmentedControl<Variant> id={`agent-mcp-variant-${nodeId}`} value={variant}
      options={(['normal', 'restricted'] as const).map(value => ({ value, label: translate(`agents:mcpTab.${value}`) }))} onChange={setVariant}/> : null}
    <Text selectable style={meta}>
      {preview.default_preset ? translate('mcp:defaultPreset', { preset: preview.default_preset }) : translate('mcp:noDefaultPreset')}{' · '}{translate('mcp:backend', { backend: preview.effective_backend })}
    </Text>
    <Text style={[meta, { color: upToDate ? t.colors.successText : t.colors.warningText }]}>{revision}</Text>
    {!current.runnable ? <Text accessibilityRole="alert" style={styles.errorHelp}>{current.blocked_reason ?? translate('mcp:cannotRun')}</Text>
      : current.servers.map(row => <View key={row.server_id} style={{ gap: t.spacing.xxs }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: t.spacing.sm }}>
          <Text selectable style={[styles.body, { fontWeight: '700' }]}>{row.name}</Text>
          <Text selectable style={[identifier, { color: t.colors.textMuted }]}>{row.type}</Text>
        </View>
        <Text style={[meta, { color: row.included ? t.colors.successText : t.colors.warningText }]}>
          {[
            row.node_override ? translate('mcp:nodeOverrideApplied') : null,
            variant === 'restricted' && row.server_id === 'soulstream' ? translate('mcp:requiredForIsolation') : null,
            translate(row.included ? 'mcp:included' : 'mcp:excluded'),
          ].filter(Boolean).join(' · ')}
        </Text>
        {!row.included && row.excluded_reason ? <Text selectable style={meta}>{row.excluded_reason}</Text> : null}
      </View>)}
  </View>;
}
