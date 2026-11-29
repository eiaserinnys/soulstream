import { formatAppDateTime } from '../../i18n/appI18n';
import { useTranslation } from 'react-i18next';
import { translate } from '../../i18n/appI18n';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Switch,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { createApiClient } from '../../api/client';
import { ApiHttpError } from '../../api/clientCore';
import type {
  SessionReviewPolicyPayload,
  SessionReviewSourceCatalogEntry,
} from '../../api/settingsEndpoints';
import { useAuthStore } from '../../store/authStore';
import { useTokens, type DesignTokens } from '../../theme';
import { GlassButton } from '../GlassSurface';
import { FrameLoading } from '../FrameLoading';
import { SettingsSection } from './SettingsSection';
import { useSettingsSaveScope, confirmSettingsDiscard } from './SettingsWorkspaceContext';

const SOURCE_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;
const UNSAFE_SOURCE_COPY = /\b(?:user_id|email|display_name|ingress|mcp|parent)\b|권한|도구|상위\s*요청|알림|·/i; // i18n-ignore: Matches technical terms in incoming metadata.
const SOURCE_PRESENTATION = new Map<string, { label: string; description: string }>([
  ['slack', {
    label: 'Slack',
    get description() { return translate('app-settings:sessionReviewPolicySettingsSection.newSessionsFromSlack'); },
  }],
  ['soul-app', {
    get label() { return translate('app-settings:sessionReviewPolicySettingsSection.soulApp'); },
    get description() { return translate('app-settings:sessionReviewPolicySettingsSection.newSessionsFromTheSoulApp'); },
  }],
  ['external-llm', {
    get label() { return translate('app-settings:sessionReviewPolicySettingsSection.externalLlm'); },
    get description() { return translate('app-settings:sessionReviewPolicySettingsSection.newSessionsFromAnExternalLlm'); },
  }],
  ['clipper', {
    label: 'Clipper',
    get description() { return translate('app-settings:sessionReviewPolicySettingsSection.newSessionsFromClipper'); },
  }],
  ['llm', {
    get label() { return translate('app-settings:sessionReviewPolicySettingsSection.sharedAutomatedRequest'); },
    get description() { return translate('app-settings:sessionReviewPolicySettingsSection.newSessionsFromSharedAutomatedRequests'); },
  }],
  ['agent', {
    get label() { return translate('app-settings:sessionReviewPolicySettingsSection.automatedAgentRequest'); },
    get description() { return translate('app-settings:sessionReviewPolicySettingsSection.newSessionsCreatedAutomaticallyByAgents'); },
  }],
  ['system', {
    get label() { return translate('app-settings:sessionReviewPolicySettingsSection.automatedSystemRequest'); },
    get description() { return translate('app-settings:sessionReviewPolicySettingsSection.newSessionsCreatedAutomaticallyByTheSystem'); },
  }],
  ['cron', {
    get label() { return translate('app-settings:sessionReviewPolicySettingsSection.scheduledJob'); },
    get description() { return translate('app-settings:sessionReviewPolicySettingsSection.newSessionsFromScheduledJobs'); },
  }],
  ['channel_observer', {
    get label() { return translate('app-settings:sessionReviewPolicySettingsSection.channelMonitoring'); },
    get description() { return translate('app-settings:sessionReviewPolicySettingsSection.newSessionsCreatedAutomaticallyByChannelMonitoring'); },
  }],
]);

interface PolicyConflictDraft {
  baseSources: readonly string[];
  draftSources: readonly string[];
}

export function SessionReviewPolicySettingsSection({
  flattened,
  serverUrl,
}: {
  flattened: boolean;
  serverUrl: string;
}) {
  const { t: translate } = useTranslation();
  const jwt = useAuthStore(state => state.jwt);
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const revision = useRef(0);
  const [forbidden, setForbidden] = useState(false);
  const [payload, setPayload] = useState<SessionReviewPolicyPayload | null>(null);
  const [sources, setSources] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [conflictAttention, setConflictAttention] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const changed = payload !== null
    && JSON.stringify(sources) !== JSON.stringify(payload.policy.sourceAllowlist);
  const catalog = useMemo(
    () => new Map(
      payload?.sourceCatalog.map((entry) => [entry.source, entry]) ?? [],
    ),
    [payload?.sourceCatalog],
  );
  const load = useCallback(async (conflict?: PolicyConflictDraft) => {
    if (!serverUrl) {
      setLoading(false);
      setError(translate('app-settings:sessionReviewPolicySettingsSection.setUpAServerConnectionFirst'));
      return;
    }
    const request = ++revision.current;
    setLoading(true);
    setError(null);
    try {
      const next = await createApiClient(serverUrl).getSessionReviewPolicy();
      if (request !== revision.current) return;
      setPayload(next);
      setSources(conflict
        ? rebaseSourceChanges(
          conflict.baseSources,
          conflict.draftSources,
          next.policy.sourceAllowlist,
        )
        : next.policy.sourceAllowlist);
      setConflictAttention(Boolean(conflict));
      setMessage(
        conflict
          ? translate('app-settings:sessionReviewPolicySettingsSection.anotherAdminSavedFirstYourEditsWere', { value1: conflict.draftSources.filter(source => !conflict.baseSources.includes(source)).join(', ') || translate('jobs:common.none'), value2: conflict.baseSources.filter(source => !conflict.draftSources.includes(source)).join(', ') || translate('jobs:common.none') })
          : null,
      );
    } catch (cause) {
      if (request !== revision.current) return;
      if (cause instanceof ApiHttpError && cause.status === 403) { setForbidden(true); workspace?.select('display'); }
      setError(errorMessage(cause, translate('jobs:review.loadError')));
    } finally {
      if (request === revision.current) setLoading(false);
    }
  }, [serverUrl, jwt]);

  useEffect(() => {
    setForbidden(false); void load();
    return () => { ++revision.current; };
  }, [load]);

  function addSource() {
    const source = draft.trim().toLowerCase();
    if (!source) return;
    if (source === 'browser') {
      setError(translate('app-settings:sessionReviewPolicySettingsSection.requestsFromSignedInBrowsersAreAlways'));
      return;
    }
    if (!SOURCE_PATTERN.test(source)) {
      setError(translate('app-settings:sessionReviewPolicySettingsSection.use164LowercaseLettersDigitsHyphens'));
      return;
    }
    if (sources.length >= 64 && !sources.includes(source)) {
      setError(translate('app-settings:sessionReviewPolicySettingsSection.youCanAddUpTo64Review'));
      return;
    }
    setSources((current) => current.includes(source)
      ? current
      : [...current, source]);
    setDraft('');
    setError(null);
    setConflictAttention(false); setMessage(null);
  }

  async function save() {
    if (!payload || !changed) return;
    const request = revision.current;
    setSaving(true);
    setError(null);
    setConflictAttention(false); setMessage(null);
    try {
      const next = await createApiClient(serverUrl).updateSessionReviewPolicy({
        sourceAllowlist: sources,
        expectedVersion: payload.policy.version,
      });
      if (request !== revision.current) return;
      setPayload(next);
      setSources(next.policy.sourceAllowlist);
      setConflictAttention(false);
      setMessage(translate('app-settings:sessionReviewPolicySettingsSection.savedPolicyVValue1ItAppliesTo', { value1: next.policy.version }));
    } catch (cause) {
      if (request !== revision.current) return;
      if (cause instanceof ApiHttpError && cause.status === 403) { setForbidden(true); workspace?.select('display'); }
      if (cause instanceof ApiHttpError && cause.status === 409) {
        await load({
          baseSources: payload.policy.sourceAllowlist,
          draftSources: sources,
        });
      } else {
        setError(errorMessage(cause, translate('jobs:review.saveError')));
      }
    } finally {
      setSaving(false);
    }
  }

  const discard = () => { setSources(payload?.policy.sourceAllowlist ?? []); setDraft(''); setMessage(null); };
  const workspace = useSettingsSaveScope('review-policy', { dirty: changed || Boolean(draft.trim()), busy: loading || saving, canSave: changed && !forbidden, saveLabel: translate('jobs:review.save'), saveTestID: 'review-policy-save', save, discard });
  const reload = () => {
    if (changed || draft.trim()) confirmSettingsDiscard(() => { discard(); void load(); }, workspace ? () => workspace.select('review-policy') : undefined);
    else void load();
  };
  const toggleSource = (source: string, selected: boolean) => {
    if (selected && sources.length >= 64) { setError(translate('app-settings:sessionReviewPolicySettingsSection.youCanAddUpTo64Review')); return; }
    setSources(current => selected ? [...current, source] : current.filter(item => item !== source)); setMessage(null);
  };
  const catalogSwitch = (source: string) => <Switch testID={`review-policy-switch-${source}`} accessibilityLabel={translate('app-settings:sessionReviewPolicySettingsSection.reviewValue1Results', { value1: sourcePresentation(source, catalog.get(source)).label })} value={sources.includes(source)} disabled={loading || saving || forbidden} onValueChange={selected => toggleSource(source, selected)}/>;
  return (
    <SettingsSection id="review-policy" title={translate('app-settings:sessionReviewPolicySettingsSection.sessionReview')} flattened={flattened}>
      <View style={styles.block}>
        <Text style={styles.heading}>{translate('app-settings:sessionReviewPolicySettingsSection.signedInBrowserRequests')}</Text>
        <Text style={styles.help}>
          {translate('app-settings:sessionReviewPolicySettingsSection.requestsFromSignedInBrowsersAreAlways523')}
        </Text>
      </View>

      <View style={[styles.block, styles.divided]}>
        <Text style={styles.heading}>{translate('jobs:review.sources')}</Text>
        <Text style={styles.help}>
          {translate('app-settings:sessionReviewPolicySettingsSection.newSessionsFromSourcesOnThisList')}
        </Text>

        {loading && !payload ? (
          <FrameLoading testID="review-policy-loading" inline />
        ) : null}

        {[...catalog.values()].filter(entry => entry.source !== 'browser').map(entry => <View key={entry.source} testID={`review-policy-source-${entry.source}`} style={styles.sourceRow}><View style={styles.sourceText}><Text style={styles.sourceTitle}>{sourcePresentation(entry.source, entry).label}</Text><Text style={styles.help}>{sourcePresentation(entry.source, entry).description}{entry.automatic && sources.includes(entry.source) ? " " + translate('app-settings:sessionReviewPolicySettingsSection.thisMayBeAnAutomatedRequestSource') : ''}</Text></View>{catalogSwitch(entry.source)}</View>)}
        {sources.filter(source => !catalog.has(source)).map((source) => {
          const entry = catalog.get(source);
          const presentation = sourcePresentation(source, entry);
          return (
            <View key={source} testID={`review-policy-source-${source}`} style={styles.sourceRow}>
              <View style={styles.sourceText}>
                <Text style={styles.sourceTitle}>{presentation.label}</Text>
                <Text style={styles.sourceId}>{source}</Text>
                <Text style={styles.help}>
                  {presentation.description}
                  {entry?.automatic ? " " + translate('app-settings:sessionReviewPolicySettingsSection.thisMayBeAnAutomatedRequestSource') : ''}
                </Text>
              </View>
              <TouchableOpacity
                testID={`review-policy-remove-${source}`}
                accessibilityRole="button"
                accessibilityLabel={translate('app-settings:sessionReviewPolicySettingsSection.removeValue1', { value1: presentation.label })}
                accessibilityState={{ disabled: loading || saving }}
                style={styles.removeButton}
                disabled={loading || saving || forbidden}
                onPress={() => setSources((current) =>
                  current.filter((item) => item !== source))}
              >
                <Text style={styles.removeText}>{translate('ui:runtime.remove')}</Text>
              </TouchableOpacity>
            </View>
          );
        })}

        <View style={styles.addRow}>
          <TextInput
            testID="review-policy-source-input"
            accessibilityLabel={translate('jobs:review.sourceId')}
            style={styles.input}
            value={draft}
            placeholder={translate('jobs:review.sourceExample')}
            placeholderTextColor={t.colors.textPlaceholder}
            autoCapitalize="none"
            autoCorrect={false}
            editable={!loading && !saving && !forbidden}
            onChangeText={setDraft}
            onSubmitEditing={addSource}
          />
          <GlassButton
            testID="review-policy-add"
            accessibilityLabel={translate('app-settings:sessionReviewPolicySettingsSection.addSource')}
            tone="link"
            style={styles.smallButton}
            onPress={addSource}
            disabled={!draft.trim()} busy={loading || saving}
          >
            {({ contentColor }) => (
              <Text style={[styles.secondaryText, { color: contentColor }]}>{translate('jobs:common.add')}</Text>
            )}
          </GlassButton>
        </View>

        {payload ? (
          <Text style={styles.metadata}>
            {translate('app-settings:sessionReviewPolicySettingsSection.currentV')}{payload.policy.version} / {payload.policy.updatedBy} /{' '}
            {formatTimestamp(payload.policy.updatedAt)}
          </Text>
        ) : null}
        {message ? <Text accessibilityRole={conflictAttention ? "alert" : undefined} style={[styles.message, conflictAttention && { color: t.colors.warningText }]}>{message}</Text> : null}
        {error ? (
          <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
        ) : null}

        <View style={styles.actions}>
          <GlassButton
            testID="review-policy-reload"
            accessibilityLabel={translate('app-settings:sessionReviewPolicySettingsSection.reloadReviewPolicy')}
            tone="link"
            style={styles.action}
            onPress={reload}
            disabled={forbidden} busy={loading || saving}
          >
            {({ contentColor }) => (
              <Text style={[styles.secondaryText, { color: contentColor }]}>{translate('accounts:git.reload')}</Text>
            )}
          </GlassButton>
          {!workspace ? <GlassButton
            variant="primary"
            testID="review-policy-save"
            accessibilityLabel={translate('app-settings:sessionReviewPolicySettingsSection.saveReviewPolicy')}
            style={styles.action}
            onPress={() => void save()}
            disabled={!changed || forbidden} busy={loading || saving}
          >
            {({ contentColor }) => (saving ? (
              <ActivityIndicator size="small" color={contentColor} />
            ) : (
              <Text style={[styles.primaryText, { color: contentColor }]}>{translate('jobs:review.save')}</Text>
            ))}
          </GlassButton> : null}
        </View>
      </View>
    </SettingsSection>
  );
}

function sourcePresentation(
  source: string,
  entry: SessionReviewSourceCatalogEntry | undefined,
): { label: string; description: string } {
  const knownSource = SOURCE_PRESENTATION.get(source);
  if (knownSource) return knownSource;
  return {
    label: userFacingCopy(entry?.label) ?? source,
    description: userFacingCopy(entry?.description) ?? translate('app-settings:sessionReviewPolicySettingsSection.newSessionsFromThisSource'),
  };
}

function userFacingCopy(value: string | undefined): string | null {
  const copy = value?.trim();
  return copy && !UNSAFE_SOURCE_COPY.test(copy) ? copy : null;
}

function rebaseSourceChanges(
  baseSources: readonly string[],
  draftSources: readonly string[],
  latestSources: readonly string[],
): string[] {
  const base = new Set(baseSources);
  const draft = new Set(draftSources);
  const removed = new Set(baseSources.filter((source) => !draft.has(source)));
  const rebased = latestSources.filter((source) => !removed.has(source));
  const included = new Set(rebased);

  for (const source of draftSources) {
    if (!base.has(source) && !included.has(source)) {
      rebased.push(source);
      included.add(source);
    }
  }
  return rebased;
}

function errorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof ApiHttpError) {
    try {
      const body = JSON.parse(cause.body) as {
        detail?: string | { error?: { message?: string } };
      };
      if (typeof body.detail === 'string') return body.detail;
      if (body.detail?.error?.message) return body.detail.error.message;
    } catch {
      // Fall through to the stable client-facing fallback.
    }
  }
  return cause instanceof Error && cause.message.trim() ? cause.message : fallback;
}

function formatTimestamp(value: string): string {
  const timestamp = new Date(value);
  return Number.isFinite(timestamp.getTime()) ? formatAppDateTime(timestamp) : value;
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    block: { padding: t.cardLayout.padding, gap: t.spacing.md },
    divided: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.colors.border,
    },
    heading: {
      ...t.foundation.typography.body,
      color: t.colors.textPrimary,
      fontWeight: '700',
    },
    help: {
      ...t.foundation.typography.body,
      color: t.colors.textSecondary,
      flexShrink: 1,
    },
    sourceRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: t.spacing.sm,
      padding: t.spacing.md,
      borderRadius: t.radius.floor,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.colors.border,
      backgroundColor: t.colors.surfaceMuted,
    },
    sourceText: { flex: 1, minWidth: 0, gap: t.spacing.xxs },
    sourceTitle: {
      ...t.foundation.typography.body,
      color: t.colors.textPrimary,
      fontWeight: '700',
    },
    sourceId: {
      ...t.foundation.typography.body,
      color: t.colors.textMuted,
    },
    removeButton: {
      minWidth: t.hitTarget.min,
      minHeight: t.hitTarget.min,
      alignItems: 'center',
      justifyContent: 'center',
    },
    removeText: {
      ...t.foundation.typography.body,
      color: t.colors.errorText,
      fontWeight: '600',
    },
    addRow: {
      flexDirection: 'row', flexWrap: 'wrap',
      alignItems: 'stretch',
      gap: t.spacing.sm,
    },
    input: {
      ...t.foundation.typography.body,
      color: t.colors.textPrimary,
      flex: 1,
      minWidth: 0,
      minHeight: t.foundation.minHeight.field,
      paddingHorizontal: t.spacing.md,
      paddingVertical: t.spacing.sm,
      borderRadius: t.radius.floor,
      backgroundColor: t.colors.surfaceMuted,
      borderWidth: 1,
      borderColor: t.colors.border,
    },
    smallButton: { minWidth: 72 },
    metadata: {
      ...t.foundation.typography.body,
      color: t.colors.textMuted,
    },
    message: {
      ...t.foundation.typography.body,
      color: t.colors.successText,
    },
    error: {
      ...t.foundation.typography.body,
      color: t.colors.errorText,
    },
    actions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: t.spacing.sm,
    },
    action: { flex: 1, minWidth: 140 },
    secondaryText: {
      ...t.foundation.typography.body,
      fontWeight: '600',
    },
    primaryText: {
      ...t.foundation.typography.body,
      color: t.colors.accentText,
      fontWeight: '700',
    },
  });
}
