import { clock24Options } from '../../../../packages/i18n/src/app';
import { getAppLanguage, getAppLocale, translate, translateShared } from '../../i18n/appI18n';
import { useTranslation } from 'react-i18next';
import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { ApiClient } from '../../api/client';
import type { HistoricalMessage } from '../../api/historyTypes';
import type { PersistentSessionResource } from '../../api/persistentSessionEndpoints';
import { providerQuotaName, type ModelPresetAvailability } from '../../../../packages/soul-ui/src/lib/model-preset-availability';
import { pairTurnUsage } from '../../../../packages/soul-ui/src/lib/persistent-turn-usage';
import { formatTurnUsageCaptionTitle } from '../../../../packages/soul-ui/src/lib/turn-usage-format';
import { useTokens } from '../../theme';
import { FrameLoading } from '../FrameLoading';
import {
  SettingsAction as Action,
  SettingsFormGroup as Group,
  SettingsReadOnlyField as ReadOnlyField,
} from './SettingsFormParts';
import { SettingsSection } from './SettingsSection';
import { usePersistentSessionApiFactory } from './persistentSessionApi';

const HISTORY_EVENT_TYPES = ['generation_started', 'complete', 'context_usage', 'error', 'user_message', 'intervention_sent'];
const HISTORY_PAGE_SIZE = 100;
type ReadState = 'loading' | 'ready' | 'error';

const ARCHIVE_THAW_TIMEOUT_MS = 120_000;
const ARCHIVE_RETRY_MIN_MS = 1_000;
const ARCHIVE_RETRY_MAX_MS = 10_000;

function archiveRetryDelayMs(value: unknown): number {
  const ms = typeof value === 'number' && Number.isFinite(value) ? value : ARCHIVE_RETRY_MIN_MS;
  return Math.min(ARCHIVE_RETRY_MAX_MS, Math.max(ARCHIVE_RETRY_MIN_MS, ms));
}

function waitForArchiveRetry(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('aborted'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function getTimelineAwaitingThaw(
  api: ApiClient,
  sessionId: string,
  params: { before?: string; limit?: number; eventTypes?: string[]; debugKinds?: string[] },
  signal: AbortSignal,
) {
  let thawStartedAt: number | null = null;
  for (;;) {
    const result = await api.getTimeline(sessionId, params);
    if (signal.aborted) throw new Error('aborted');
    if (result.code !== 'SESSION_ARCHIVE_THAWING') return result;
    thawStartedAt ??= Date.now();
    if (Date.now() - thawStartedAt >= ARCHIVE_THAW_TIMEOUT_MS) {
      throw new Error('archive thaw timed out');
    }
    await waitForArchiveRetry(archiveRetryDelayMs(result.retryAfterMs), signal);
  }
}

export function normalizePersistentHistory(messages: HistoricalMessage[]): HistoricalMessage[] {
  const byId = new Map<number, HistoricalMessage>();
  for (const message of messages) if (!byId.has(message.id)) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);
}

export function persistentHistoryForTurnPairing(messages: HistoricalMessage[]): HistoricalMessage[] {
  return normalizePersistentHistory(messages).sort((a, b) => a.id - b.id);
}

export function PersistentSessionMonitoring({ serverUrl, sessionId }: {
  serverUrl: string;
  sessionId: string;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const createApi = usePersistentSessionApiFactory();
  const [generationState, setGenerationState] = useState<ReadState>('loading');
  const [latestGeneration, setLatestGeneration] = useState<HistoricalMessage | null>(null);
  const [latestPersistentDecision, setLatestPersistentDecision] = useState<HistoricalMessage | null>(null);
  const [decisionError, setDecisionError] = useState(false);
  const [historyState, setHistoryState] = useState<ReadState>('loading');
  const [history, setHistory] = useState<HistoricalMessage[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reload, setReload] = useState(0);
  const moreControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!serverUrl) {
      setGenerationState('error');
      setHistoryState('error');
      setLatestPersistentDecision(null);
      setDecisionError(false);
      return;
    }
    let active = true;
    const controller = new AbortController();
    const api = createApi(serverUrl);
    setGenerationState('loading');
    setHistoryState('loading');
    setLatestPersistentDecision(null);
    setDecisionError(false);
    setLoadingMore(false);
    void getTimelineAwaitingThaw(api, sessionId, { eventTypes: ['generation_started'], limit: 1 }, controller.signal)
      .then((result) => {
        if (!active) return;
        setLatestGeneration(result.messages[0] ?? null);
        setGenerationState('ready');
      })
      .catch(() => { if (active && !controller.signal.aborted) setGenerationState('error'); });
    void getTimelineAwaitingThaw(api, sessionId, {
      eventTypes: ['debug'], debugKinds: ['persistent_decision'], limit: 1,
    }, controller.signal).then((result) => {
      if (!active) return;
      setLatestPersistentDecision(normalizePersistentHistory(result.messages).find((event) =>
        event.event_type === 'debug' && event.payload.kind === 'persistent_decision') ?? null);
    }).catch(() => {
      if (active && !controller.signal.aborted) { setLatestPersistentDecision(null); setDecisionError(true); }
    });
    void getTimelineAwaitingThaw(api, sessionId, { eventTypes: HISTORY_EVENT_TYPES, limit: HISTORY_PAGE_SIZE }, controller.signal)
      .then((result) => {
        if (!active) return;
        setHistory(normalizePersistentHistory(result.messages));
        setNextCursor(result.next_cursor);
        setHistoryState('ready');
      })
      .catch(() => { if (active && !controller.signal.aborted) setHistoryState('error'); });
    return () => {
      active = false;
      controller.abort();
      moreControllerRef.current?.abort();
      moreControllerRef.current = null;
    };
  }, [serverUrl, sessionId, createApi, reload]);

  const usageByTerminalId = useMemo(() => {
    const chronological = persistentHistoryForTurnPairing(history).map((event) => ({
      id: event.id,
      type: event.event_type,
      data: event.payload,
    }));
    return new Map(pairTurnUsage<Record<string, unknown>>(chronological).map((pair) => {
      const context = pair.contextUsage;
      const terminal = pair.complete;
      const title = formatTurnUsageCaptionTitle({
        percent: context?.percent,
        estimated: context?.estimated,
        usage: terminal?.usage,
        turnCostUsd: terminal?.turn_cost_usd,
      }, getAppLocale(), translateShared);
      return [String(pair.terminalId), title ?? translate('jobs:monitoring.noHistory')];
    }));
  }, [history]);

  const isLoading = generationState === 'loading' || historyState === 'loading';
  const displayEvents = useMemo(() => history.filter((event) =>
    (event.event_type === 'generation_started' && event.id !== latestGeneration?.id)
    || event.event_type === 'complete'), [history, latestGeneration]);
  const hasGenerationOrHistory = Boolean(latestGeneration) || displayEvents.length > 0;

  const loadMore = async () => {
    if (!nextCursor || loadingMore || historyState !== 'ready') return;
    setLoadingMore(true);
    const controller = new AbortController();
    moreControllerRef.current = controller;
    try {
      const result = await getTimelineAwaitingThaw(createApi(serverUrl), sessionId, {
        before: nextCursor,
        eventTypes: HISTORY_EVENT_TYPES,
        limit: HISTORY_PAGE_SIZE,
      }, controller.signal);
      setHistory((current) => normalizePersistentHistory([...current, ...result.messages]));
      setNextCursor(result.next_cursor);
    } catch {
      if (!controller.signal.aborted) setHistoryState('error');
    } finally {
      if (moreControllerRef.current === controller) {
        moreControllerRef.current = null;
        setLoadingMore(false);
      }
    }
  };

  const retry = () => setReload((value) => value + 1);
  const generationValue = latestGeneration
    ? typeof latestGeneration.payload.generation === 'number' ? String(latestGeneration.payload.generation) : translate('app-settings:persistentSessionMonitoring.historyAvailable')
    : translate('jobs:monitoring.noGeneration');

  return <SettingsSection id="persistent-session-monitoring" title="" flattened>
    <Group title={translate('jobs:monitoring.recentActivity')}>
      {isLoading ? <FrameLoading testID="persistent-monitoring-loading" accessibilityLabel={translate('app-settings:persistentSessionMonitoring.loadingHistory')} inline /> : null}
      {!isLoading && generationState === 'ready' && hasGenerationOrHistory ? <ReadOnlyField label={translate('jobs:monitoring.currentGeneration')} value={generationValue} /> : null}
      {!isLoading && historyState === 'ready' && latestPersistentDecision ? <ReadOnlyField
        label={translate('jobs:monitoring.lastDecision')}
        value={[
          formatMonitoringTime(latestPersistentDecision.created_at),
          latestPersistentDecision.payload.action,
          latestPersistentDecision.payload.reason,
        ].filter((part): part is string => typeof part === 'string' && part.length > 0).join(' · ')}
      /> : null}
      {!isLoading && (generationState === 'error' || historyState === 'error' || decisionError) ? <View style={styles.errorBlock}>
        <Text accessibilityRole="alert" style={styles.error}>{translate('persistent:usage.error')}</Text>
        <Action label={translate('ui:common.retry')} onPress={retry} testID="persistent-session-monitoring-retry" />
      </View> : null}
      {!isLoading && !decisionError && generationState === 'ready' && historyState === 'ready' && displayEvents.length === 0 ? <Text testID="persistent-session-monitoring-empty" style={styles.body}>{translate('jobs:monitoring.noHistory')}</Text> : null}
      {!isLoading && historyState === 'ready' ? displayEvents.map((event) => {
        const time = new Date(event.created_at).toLocaleString(getAppLocale(), {
          month: 'numeric', day: 'numeric', ...clock24Options,
        });
        const detail = event.event_type === 'complete'
          ? usageByTerminalId.get(String(event.id)) ?? translate('jobs:monitoring.noHistory')
          : typeof event.payload.generation === 'number' ? translate('app-settings:persistentSessionMonitoring.generationValue1', { value1: event.payload.generation }) : translate('app-settings:persistentSessionMonitoring.generationHistory');
        return <View key={event.id} style={styles.historyRow}>
          <Text style={styles.timestamp}>{time}</Text>
          <Text style={styles.body}>{detail}</Text>
        </View>;
      }) : null}
      {!isLoading && historyState === 'ready' && nextCursor ? <Action label={loadingMore ? translate('accounts:common.loading') : translate('admin:config.expand')} disabled={loadingMore} onPress={() => void loadMore()} testID="persistent-session-monitoring-more" /> : null}
    </Group>
  </SettingsSection>;
}

export function persistentSessionQuotaRows(session: PersistentSessionResource, presets: ModelPresetAvailability[]) {
  const groups = new Map<string, {
    backend: string | null;
    roles: string[];
    headroom: number | null;
    resetsAt: string | null;
    observedAt: string | null;
    quotaLabel: string | null;
    unavailable: boolean;
  }>();
  const references = [
    { role: translate('jobs:monitoring.current'), presetId: session.runtime.current_model.model_preset },
    { role: translate('settings:default'), presetId: session.settings.default_model.model_preset },
    ...(session.settings.fallback_models ?? []).map((model, index, models) => ({
      role: models.length === 1 ? translate('jobs:monitoring.fallback') : translate('app-settings:persistentSessionMonitoring.replacementValue1', { value1: index + 1 }),
      presetId: model.model_preset,
    })),
  ];
  for (const reference of references) {
    if (!reference.presetId) continue;
    const preset = presets.find((item) => item.id === reference.presetId);
    const weekly = preset?.weekly_headroom;
    const backend = preset?.backend ?? null;
    const unavailable = !weekly || weekly.status === 'unavailable' || typeof weekly.headroom !== 'number';
    const headroom = unavailable ? null : weekly.headroom;
    const resetsAt = weekly?.resets_at ?? null;
    const observedAt = weekly?.observed_at ?? null;
    const quotaLabel = weekly?.quota_label ?? null;
    const providerKey = backend ?? `missing:${reference.presetId}`;
    const key = JSON.stringify([providerKey, unavailable, headroom, resetsAt, observedAt, quotaLabel]);
    const group = groups.get(key) ?? { backend, roles: [], headroom, resetsAt, observedAt, quotaLabel, unavailable };
    group.roles.push(reference.role);
    groups.set(key, group);
  }

  return [...groups].map(([key, group]) => {
    const provider = group.backend === 'claude' ? 'Claude' : group.backend === 'codex' ? 'Codex' : group.backend === 'antigravity' ? 'Antigravity' : group.backend;
    const label = provider ? `${provider} · ${group.roles.join('·')}` : group.roles.join('·');
    if (group.unavailable || group.headroom === null) return { key, label, headroomLabel: null, metadata: null };

    const metadata = [
      group.resetsAt ? translate('app-settings:persistentSessionMonitoring.resetValue1', { value1: formatMonitoringTime(group.resetsAt) }) : null,
      group.observedAt ? translate('app-settings:persistentSessionMonitoring.observedValue1', { value1: formatMonitoringTime(group.observedAt) }) : null,
    ].filter(Boolean).join(' · ');
    const quotaName = getAppLanguage() === 'ko' ? group.quotaLabel : providerQuotaName(group.quotaLabel);
    return {
      key,
      label,
      headroomLabel: translate('app-settings:persistentSessionMonitoring.value1HasValue2Left', { value1: quotaName ?? translate('accounts:quota.weekly'), value2: group.headroom.toLocaleString(getAppLocale(), { maximumFractionDigits: 1 }) }),
      metadata: metadata || null,
    };
  });
}

function formatMonitoringTime(value: string) {
  return new Date(value).toLocaleString(getAppLocale(), {
    month: 'numeric', day: 'numeric', ...clock24Options,
  });
}

function makeStyles(t: ReturnType<typeof useTokens>) {
  return StyleSheet.create({
    errorBlock: { gap: t.spacing.xs },
    error: { ...t.foundation.typography.body, color: t.colors.error },
    historyRow: { gap: t.spacing.xxs },
    timestamp: { ...t.foundation.typography.meta, color: t.colors.textMuted },
    body: { ...t.foundation.typography.body, color: t.colors.textPrimary },
  });
}
