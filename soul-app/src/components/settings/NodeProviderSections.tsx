import { clock24Options } from '../../../../packages/i18n/src/app';
import { getAppLocale } from '../../i18n/appI18n';
import { useTranslation } from 'react-i18next';
import { translate } from '../../i18n/appI18n';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { findUsageSummaryNode } from '../../../../packages/soul-ui/src/lib/usage-summary';
import { createApiClient, type ApiClient } from '../../api/client';
import type {
  AppUsageSummaryNode,
  AppUsageSummaryProvider,
  AppUsageSummarySnapshot,
} from '../../api/usageEndpoints';
import { useAuthStore } from '../../store/authStore';
import { useTokens } from '../../theme';
import { GlassButton } from '../GlassSurface';
import type { ClaudeCentralPoolApi } from './ClaudeAccountPoolSection';
import type { ClaudeCentralSettingsApi } from './ClaudeCentralReceiveRow';
import { ClaudeProviderSection, type ClaudeProviderApi } from './ClaudeProviderSection';
import { makeClaudePoolStyles } from './claudeAccountPoolStyles';
import { ProviderQuotaGrid, providerQuotaCells } from './ProviderQuotaGrid';
import { SettingsDivider, SettingsSection } from './SettingsSection';
import { useSettingsWorkspace } from './SettingsWorkspaceContext';

export type NodeProviderSectionsApi = ClaudeProviderApi & Pick<
  ApiClient,
  'getUsageSummary' | 'refreshUsageSummary'
> & Partial<ClaudeCentralPoolApi & ClaudeCentralSettingsApi>;

/** 중앙 풀 화면을 그릴 수 있는 API인지 런타임에 가른다. 옛 시험 대역은 이 함수들이 없다. */
export type CentralCapableApi = NodeProviderSectionsApi & ClaudeCentralPoolApi;

export function hasCentralPool(api: NodeProviderSectionsApi): api is CentralCapableApi {
  return typeof api.getCentralClaudeAuthAccounts === 'function'
    && typeof api.patchCentralClaudeAuthAccount === 'function'
    && typeof api.deleteCentralClaudeAuthAccount === 'function'
    && typeof api.startCentralClaudeAuthLogin === 'function'
    && typeof api.getCentralClaudeAuthLogin === 'function'
    && typeof api.submitCentralClaudeAuthLoginCode === 'function'
    && typeof api.cancelCentralClaudeAuthLogin === 'function';
}

function hasCentralSettings(api: NodeProviderSectionsApi): api is NodeProviderSectionsApi & ClaudeCentralSettingsApi {
  return typeof api.getClaudeCentralSettings === 'function'
    && typeof api.putClaudeCentralReceive === 'function';
}

const providerOrder = ['opencode_go', 'codex', 'antigravity'] as const;

const providerLabels: Record<(typeof providerOrder)[number], string> = {
  opencode_go: 'OpenCode Go',
  codex: 'Codex',
  antigravity: 'Antigravity',
};

function nodeUpdatedLabel(node: AppUsageSummaryNode | null, loading: boolean): string | null {
  if (loading) return translate('persistent:usage.waitingUpdate');
  if (!node) return null;
  const source = node.stale ? node.staleSince ?? node.fetchedAt : node.fetchedAt;
  if (!source) return null;
  const date = new Date(source);
  if (!Number.isFinite(date.getTime())) return null;
  const clock = date.toLocaleTimeString(getAppLocale(), clock24Options);
  return node.stale ? translate('app-settings:nodeProviderSections.collectionDelayedValue1', { value1: clock }) : translate('app-settings:nodeProviderSections.value1Refreshed', { value1: clock });
}

function ProviderStatusRow({
  provider,
  value,
}: {
  provider: (typeof providerOrder)[number];
  value: AppUsageSummaryProvider;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeClaudePoolStyles(t), [t]);
  const cells = providerQuotaCells(value);
  const dotColor = value.status === 'error' ? t.colors.error
    : value.status === 'not_configured' ? t.colors.textMuted
      : t.colors.success;
  return <View testID={`provider-row-${provider}`} style={styles.accountBlock}>
    <View style={styles.accountHeaderRow}>
      <View style={styles.accountIdentity}>
        <View style={[styles.statusDot, { backgroundColor: dotColor }]} />
        <Text style={styles.providerName}>{providerLabels[provider]}</Text>
        {value.status === 'not_configured' ? <Text style={styles.rowMeta}>{translate('accounts:common.unconfigured')}</Text> : null}
        {value.status === 'error' ? <Text style={[styles.statusBadge, styles.dangerBadge, { marginLeft: 'auto' }]}>{translate('accounts:providers.loadError')}</Text> : null}
      </View>
    </View>
    {value.status === 'auto' && cells.some(Boolean)
      ? <ProviderQuotaGrid prefix={`provider-quota-${provider}`} cells={cells} />
      : null}
  </View>;
}

export function NodeProviderSections({
  nodeId,
  serverUrl,
  apiClient,
  centralRevision = 0,
}: {
  nodeId: string;
  serverUrl: string;
  apiClient?: NodeProviderSectionsApi;
  /** 중앙 계정이 바뀔 때마다 늘어난다. 늘어나면 이 노드의 목록과 사용량을 다시 읽는다. */
  centralRevision?: number;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const workspace = useSettingsWorkspace();
  const styles = useMemo(() => makeClaudePoolStyles(t), [t]);
  const api = useMemo(() => apiClient ?? createApiClient(serverUrl), [apiClient, serverUrl]);
  const centralSettingsApi = hasCentralSettings(api) ? api : undefined;
  const jwt = useAuthStore(state => state.jwt);
  const revision = useRef(0);
  const [summary, setSummary] = useState<AppUsageSummarySnapshot | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [claudeReloadKey, setClaudeReloadKey] = useState(0);

  useEffect(() => {
    const request = ++revision.current;
    setSummary(null);
    setLoadingSummary(true);
    setRefreshing(false);
    setRefreshFailed(false);
    if (!nodeId) {
      setLoadingSummary(false);
      return;
    }
    void api.getUsageSummary().then(result => {
      if (request !== revision.current) return;
      setSummary(result);
      setLoadingSummary(false);
    }).catch(() => {
      if (request === revision.current) setLoadingSummary(false);
    });
    return () => { ++revision.current; };
  }, [api, nodeId, jwt]);

  async function refreshSummary() {
    if (refreshing) return;
    const scope = revision.current;
    setRefreshing(true);
    setRefreshFailed(false);
    try {
      const result = await api.refreshUsageSummary();
      if (scope !== revision.current) return;
      setSummary(result);
      setClaudeReloadKey(value => value + 1);
    } catch {
      if (scope === revision.current) setRefreshFailed(true);
    } finally {
      if (scope === revision.current) setRefreshing(false);
    }
  }

  const reloadAfterTokenChange = useCallback(async () => {
    const scope = revision.current;
    setClaudeReloadKey(value => value + 1);
    try {
      const result = await api.getUsageSummary();
      if (scope === revision.current) setSummary(result);
    } catch { /* the previous gauges stay visible */ }
  }, [api]);

  // 중앙 계정이 바뀐 뒤에는 이 노드가 받는 목록과 사용량도 달라진다. 처음 그릴 때는 부르지 않는다.
  const seenCentralRevision = useRef(centralRevision);
  useEffect(() => {
    if (centralRevision === seenCentralRevision.current) return;
    seenCentralRevision.current = centralRevision;
    void reloadAfterTokenChange();
  }, [centralRevision, reloadAfterTokenChange]);

  const node = findUsageSummaryNode(summary, nodeId) as AppUsageSummaryNode | null;
  const updated = nodeUpdatedLabel(node, loadingSummary);
  const rows: React.ReactNode[] = [<ClaudeProviderSection
    key="claude"
    nodeId={nodeId}
    api={api}
    summaryProvider={node?.providers.claude ?? null}
    loadingSummary={loadingSummary}
    reloadKey={claudeReloadKey}
    onTokenDeleted={() => void reloadAfterTokenChange()}
    centralSettingsApi={centralSettingsApi}
  />];
  for (const provider of providerOrder) {
    const value = node?.providers[provider];
    if (value) rows.push(<ProviderStatusRow key={provider} provider={provider} value={value} />);
  }
  const separated = rows.flatMap((row, index) => index === 0
    ? [row]
    : [<SettingsDivider key={`divider-${index}`} />, row]);

  const content = <View testID="provider-panel" style={styles.accountList}>
    <View style={styles.listHeaderRow}>
      {updated ? <Text testID="provider-panel-updated" style={node?.stale ? styles.blockedBadge : styles.metaText}>{updated}</Text> : null}
      {refreshFailed ? <Text testID="provider-panel-refresh-error" style={styles.refreshFailureText}>{translate('app-settings:nodeProviderSections.couldntRefresh')}</Text> : null}
      <GlassButton
        testID="provider-panel-refresh"
        iconOnly
        size="compact"
        borderRadius={t.foundation.radius.capsule}
        accessibilityLabel={translate('app-settings:nodeProviderSections.refreshUsage')}
        onPress={() => void refreshSummary()}
        busy={refreshing}
      >
        {refreshing
          ? <ActivityIndicator size="small" color={t.colors.accent} />
          : <Ionicons name="refresh" size={t.iconSize.compact} color={t.colors.textSecondary} />}
      </GlassButton>
    </View>
    {separated}
  </View>;

  return workspace
    ? <SettingsSection id="provider-groups" title={translate('app-settings:nodeProviderSections.aiConnectionsAndUsage')} flattened>{content}</SettingsSection>
    : content;
}
