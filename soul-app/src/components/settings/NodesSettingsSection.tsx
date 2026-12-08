import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { clock24Options } from '../../../../packages/i18n/src/app';
import { findUsageSummaryNode } from '../../../../packages/soul-ui/src/lib/usage-summary';
import { createApiClient, type ApiClient } from '../../api/client';
import type { AppUsageSummaryNode, AppUsageSummarySnapshot } from '../../api/usageEndpoints';
import { getAppLocale } from '../../i18n/appI18n';
import { useAuthStore } from '../../store/authStore';
import { useTokens, type DesignTokens } from '../../theme';
import { DisclosureIcon } from '../DisclosureIcon';
import { FrameLoading } from '../FrameLoading';
import { GlassButton } from '../GlassSurface';
import { makeClaudePoolStyles } from './claudeAccountPoolStyles';
import { summarizeCogitoNodes, type CogitoNodeHealth } from './cogitoHealth';
import { SettingsAction, useSettingsFormStyles } from './SettingsFormParts';
import { SettingsDivider, SettingsSection } from './SettingsSection';

type NodeRow = Awaited<ReturnType<ApiClient['listNodes']>>['nodes'][number];
type Cogito = Map<string, CogitoNodeHealth> | 'failed' | null;

export function NodesSettingsSection({ flattened, serverUrl, active }: { flattened: boolean; serverUrl: string; active: boolean }) {
  return <NodeList key={serverUrl} flattened={flattened} serverUrl={serverUrl} active={active} />;
}

function NodeList({ flattened, serverUrl, active }: { flattened: boolean; serverUrl: string; active: boolean }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const pool = useMemo(() => makeClaudePoolStyles(t), [t]);
  const form = useSettingsFormStyles();
  const jwt = useAuthStore(state => state.jwt);
  const revision = useRef(0);
  const [nodes, setNodes] = useState<NodeRow[] | null>(null);
  const [nodesFailed, setNodesFailed] = useState(false);
  const [usage, setUsage] = useState<AppUsageSummarySnapshot | null>(null);
  const [usageFailed, setUsageFailed] = useState(false);
  const [cogito, setCogito] = useState<Cogito>(null);
  const [busy, setBusy] = useState(false);
  const [openCogito, setOpenCogito] = useState<ReadonlySet<string>>(new Set());
  const toggleCogito = (nodeId: string) => setOpenCogito(current => {
    const next = new Set(current);
    if (!next.delete(nodeId)) next.add(nodeId);
    return next;
  });

  const load = useCallback(async (refreshUsage: boolean) => {
    const request = ++revision.current;
    const api = createApiClient(serverUrl);
    const apply = <T,>(task: Promise<T>, done: (value: T) => void, failed: () => void) => task.then(
      value => { if (request === revision.current) done(value); },
      () => { if (request === revision.current) failed(); },
    );
    setBusy(true);
    setUsageFailed(false);
    await Promise.all([
      apply(api.listNodes(), result => { setNodes(result.nodes); setNodesFailed(false); }, () => setNodesFailed(true)),
      apply(api.getCogitoBriefs(), result => setCogito(summarizeCogitoNodes(result)), () => setCogito('failed')),
      apply(refreshUsage ? api.refreshUsageSummary() : api.getUsageSummary(), setUsage, () => setUsageFailed(refreshUsage)),
    ]);
    if (request === revision.current) setBusy(false);
  }, [serverUrl, jwt]);

  useEffect(() => {
    if (active && serverUrl) void load(false);
  }, [active, serverUrl, load]);
  useEffect(() => () => { ++revision.current; }, []);

  const cards = nodes?.map(node => {
    const connected = node.status !== 'disconnected';
    const dimmed = connected ? null : { color: t.colors.textDisabled };
    return <View key={node.nodeId} testID={`node-card-${node.nodeId}`}>
      <View style={pool.accountBlock}>
        <View accessible accessibilityLabel={`${node.nodeId}, ${translate(connected ? 'app-settings:nodesSettings.connected' : 'app-settings:nodesSettings.disconnected')}`} style={pool.accountHeaderRow}>
          <View style={[pool.statusDot, { backgroundColor: connected ? t.colors.success : t.colors.textDisabled }]} />
          <Text selectable style={[styles.name, dimmed]}>{node.nodeId}</Text>
        </View>
        <View style={styles.facts}>
          <Text style={[pool.metaText, dimmed]}>{translate('app-settings:nodesSettings.sessionCount', { count: node.sessionCount ?? 0 })}</Text>
          <UsageClock node={findUsageSummaryNode(usage, node.nodeId) as AppUsageSummaryNode | null} />
        </View>
      </View>
      <CogitoLine nodeId={node.nodeId} cogito={cogito} expanded={openCogito.has(node.nodeId)} onToggle={() => toggleCogito(node.nodeId)} />
    </View>;
  });

  return <View testID="settings-section-nodes">
    <View style={styles.toolbar}>
      {usageFailed || (nodesFailed && nodes) ? <Text accessibilityRole="alert" style={pool.refreshFailureText}>{translate('accounts:nodes.refreshError')}</Text> : null}
      <GlassButton
        testID="nodes-refresh"
        iconOnly
        size="compact"
        borderRadius={t.foundation.radius.capsule}
        accessibilityLabel={translate('accounts:nodes.refreshUsage')}
        busy={busy}
        onPress={() => void load(true)}
      >
        {busy
          ? <ActivityIndicator size="small" color={t.colors.accent} />
          : <Ionicons name="refresh" size={t.iconSize.compact} color={t.colors.textSecondary} />}
      </GlassButton>
    </View>
    {nodes === null ? (
      nodesFailed ? <View style={styles.state}>
        <Text accessibilityRole="alert" style={form.errorHelp}>{translate('app-settings:settingsContent.couldntLoadNodesTryAgain')}</Text>
        <SettingsAction testID="nodes-retry" label={translate('accounts:common.retry')} onPress={() => { setNodesFailed(false); void load(false); }} />
      </View> : <FrameLoading testID="nodes-loading" inline />
    ) : nodes.length === 0 ? (
      <View style={styles.state}><Text style={form.help}>{translate('accounts:nodes.empty')}</Text></View>
    ) : (
      <SettingsSection id="node-cards" title={translate('settings:tabs.nodes.label')} flattened={flattened} fullWidthChildIndexes={nodes.map((_, index) => index)}>
        {cards}
      </SettingsSection>
    )}
  </View>;
}

function UsageClock({ node }: { node: AppUsageSummaryNode | null }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const pool = useMemo(() => makeClaudePoolStyles(t), [t]);
  const time = clockLabel(node?.stale ? node.staleSince : node?.fetchedAt);
  if (!time) return null;
  return node?.stale
    ? <Text style={pool.blockedBadge}>{translate('accounts:nodes.stale', { time })}</Text>
    : <Text style={pool.metaText}>{translate('accounts:claude.updated', { time })}</Text>;
}

function CogitoLine({ nodeId, cogito, expanded, onToggle }: { nodeId: string; cogito: Cogito; expanded: boolean; onToggle(): void }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const own = useMemo(() => makeStyles(t), [t]);
  const styles = useMemo(() => makeClaudePoolStyles(t), [t]);
  const health = cogito instanceof Map ? cogito.get(nodeId) : undefined;
  if (cogito instanceof Map && !health) return null;
  const status = cogito === 'failed' ? 'failed' : health?.status ?? 'loading';
  const dot = {
    ok: t.colors.success, timeout: t.colors.warning, unavailable: t.colors.warning,
    error: t.colors.error, failed: t.colors.warning, loading: t.colors.textMuted,
  }[status];
  const badge = {
    ok: null, timeout: 'Timeout', unavailable: 'Unavailable', error: 'Error',
    failed: translate('app-settings:nodesSettings.unchecked'), loading: translate('accounts:common.checking'),
  }[status];
  const badgeStyle = status === 'error' ? [styles.statusBadge, styles.dangerBadge, { color: t.colors.errorText }]
    : status === 'loading' ? styles.statusBadge : styles.blockedBadge;
  const checked = clockLabel(health?.checkedAt);
  const lines = health ? [
    checked ? `${health.serviceStatus} / ${checked}` : health.serviceStatus,
    health.runtimeItems.map(item => item.replace(/ /g, '\u00a0')).join(' / '),
    health.dependencies ? `deps ${health.dependencies}` : '',
    health.warning ?? '',
  ].filter(Boolean) : [];
  const header = <View style={styles.accountHeaderRow}>
    <View style={[styles.statusDot, { backgroundColor: dot }]} />
    <View style={styles.accountIdentity}>
      <Text style={styles.providerName}>Cogito</Text>
    </View>
    {badge ? <Text style={badgeStyle}>{badge}</Text> : null}
    {health ? <DisclosureIcon expanded={expanded} /> : null}
  </View>;
  return <View testID={`node-cogito-${nodeId}`}>
    <SettingsDivider />
    {health
      ? <Pressable testID={`node-cogito-toggle-${nodeId}`} accessibilityRole="button" accessibilityState={{ expanded }} aria-expanded={expanded} onPress={onToggle} style={styles.providerHeaderRow}>{header}</Pressable>
      : <View style={styles.providerHeaderRow}>{header}</View>}
    {health && expanded ? <View style={[styles.accountBlock, own.cogitoDetail]}>
      {lines.map((line, index) => <Text key={index} selectable style={styles.metaText}>{line}</Text>)}
    </View> : null}
  </View>;
}

function clockLabel(value: string | null | undefined): string | null {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date.toLocaleTimeString(getAppLocale(), clock24Options) : null;
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    toolbar: { minHeight: t.hitTarget.min, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: t.spacing.sm, marginRight: -(t.hitTarget.min - t.foundation.iconFrame.compact) / 2, marginBottom: t.spacing.sm },
    name: { ...t.foundation.typography.body, flex: 1, minWidth: 0, fontWeight: '700', color: t.colors.textPrimary },
    facts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: t.spacing.sm },
    cogitoDetail: { paddingTop: 0 },
    state: { minHeight: t.foundation.minHeight.row, alignItems: 'center', justifyContent: 'center', gap: t.spacing.sm },
  });
}
