import { appI18n, formatAppDateTime, translate } from '../../i18n/appI18n';
import { useTranslation } from 'react-i18next';
import { usePersistentDraft } from '../../hooks/usePersistentDraft';
import { FrameLoading } from '../FrameLoading';
import { useOptionalLayoutContinuity } from '../../navigation/LayoutContinuityContext';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  ScrollView,
  Switch,
  Text,
  View,
} from 'react-native';

import {
  createApiClient,
  type RecurringJobDto,
  type RecurringJobRunDto,
  type RecurringJobWrite,
} from '../../api/client';
import { ApiHttpError } from '../../api/clientCore';
import type { ModelPresetAvailability } from '../../../../packages/soul-ui/src/lib/model-preset-availability';
import { useSessionStore } from '../../store/sessionStore';
import { useTokens } from '../../theme';
import { formatModelPresetUnavailableReason } from '../sheets/newSessionSelection';
import { SettingsOptionRow as OptionRow } from './SettingsOptionRow';
import { useSettingsSaveScope, confirmSettingsDiscard } from './SettingsWorkspaceContext';
import { SettingsSection } from './SettingsSection';
import {
  SettingsAction as Action,
  SettingsFormGroup as Group,
  SettingsInput as Input,
  SettingsListHeader,
  SettingsListRow,
  SettingsNotice as Notice,
  useSettingsFormStyles,
} from './SettingsFormParts';
import { RecurringSchedulePicker } from './RecurringSchedulePicker';
import { AppKeyboardAvoidingView } from '../AppKeyboardAvoidingView';
import {
  defaultRecurringSchedule,
  recurringScheduleExpressions,
  recurringScheduleFromExpressions,
  type RecurringScheduleDraft,
} from '../../../../packages/soul-ui/src/lib/recurring-schedule';

type EditorDraft = {
  name: string;
  prompt: string;
  timezone: string;
  schedule: RecurringScheduleDraft;
  nodeId: string;
  agentId: string;
  modelPreset: string | null;
  folderId: string;
  lateRunWindowSeconds: string;
  enabled: boolean;
};

export function RecurringJobsList({
  serverUrl,
  onCreate,
  onEdit,
  refreshKey = 0,
  hideCreate = false,
}: {
  serverUrl: string;
  onCreate(): void;
  onEdit(job: RecurringJobDto): void;
  refreshKey?: number;
  hideCreate?: boolean;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const [jobs, setJobs] = useState<RecurringJobDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const requestRevision = useRef(0);
  useEffect(() => () => { ++requestRevision.current; }, [serverUrl]);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const request = ++requestRevision.current;
    if (!serverUrl) return;
    setLoading(true);
    setError(null);
    try {
      const result = await createApiClient(serverUrl).listRecurringJobs(true);
      if (request === requestRevision.current) setJobs(result.jobs);
    } catch (cause) {
      if (request === requestRevision.current) setError(failureMessage(cause, translate('app-settings:recurringJobViews.couldntLoadScheduledJobs')));
    } finally {
      if (request === requestRevision.current) { setLoaded(true); setLoading(false); }
    }
  }, [serverUrl]);
  useEffect(() => { void load(); }, [load, refreshKey]);

  if (!serverUrl) return <Notice text={translate('app-settings:recurringJobViews.saveYourConnectionToManageScheduledJobs')} />;
  return (
    <View testID="recurring-jobs-list" style={styles.block}>
      <SettingsListHeader title={translate('settings:tabs.recurring_jobs.label')} help={translate('app-settings:recurringJobViews.theServerCalculatesTheNextRunTime')}><Action label={translate('ui:common.refresh')} onPress={() => void load()} testID="recurring-jobs-refresh" />{!hideCreate ? <Action label={translate('jobs:recurring.newJob')} onPress={onCreate} /> : null}</SettingsListHeader>
      {jobs.length === 0 && (loading || !loaded) ? <FrameLoading testID="recurring-jobs-loading" inline /> : null}
      {jobs.length > 0 && loading ? <ActivityIndicator color={t.colors.accent} /> : null}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      {loaded && !loading && !error && jobs.length === 0 ? <Notice text={translate('app-settings:recurringJobViews.noScheduledJobs')} /> : null}
      {jobs.map((job) => <SettingsListRow key={job.job_id} testID={`recurring-job-${job.job_id}`} title={job.name} detail={job.archived_at ? translate('jobs:recurring.archived') : job.enabled ? jobDetail(job) : translate('app-settings:recurringJobViews.paused')} onPress={() => onEdit(job)} />)}
    </View>
  );
}

export function RecurringJobEditor({
  serverUrl,
  jobId,
  onDone,
  onOpenHistory,
  scrollToError,
}: {
  serverUrl: string;
  jobId?: string;
  onDone(job: RecurringJobDto | null): void;
  onOpenHistory(jobId: string): void;
  scrollToError?(): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const identityRevision = useRef(0);
  const previewRevision = useRef(0);
  useEffect(() => { ++identityRevision.current; return () => { ++identityRevision.current; ++previewRevision.current; }; }, [serverUrl, jobId]);
  const [job, setJob] = useState<RecurringJobDto | null>(null);
  const scheduleKind = job?.schedule_kind ?? 'recurring';
  const isRecurring = scheduleKind === 'recurring';
  const continuity = useOptionalLayoutContinuity();
  const draftMemoryKey = JSON.stringify(['recurring-job-editor-draft', jobId ?? 'new']);
  const [draft, setDraft] = useState<EditorDraft>(() => continuity?.getViewState<EditorDraft>(draftMemoryKey) ?? emptyDraft());
  // A reset baseline is not an unsaved draft; the next edit resumes persistence.
  const clearedDraft = useRef<EditorDraft | null>(null);
  const promptDraft = usePersistentDraft('recurring-prompt', [jobId ?? 'new'], draft.prompt);
  const [targetsReload, setTargetsReload] = useState(0);
  const [nodesError, setNodesError] = useState<string | null>(null);
  const [loadingNodes, setLoadingNodes] = useState(false);
  const [targetsError, setTargetsError] = useState<string | null>(null);
  const [loadingTargets, setLoadingTargets] = useState(false);
  const [nodes, setNodes] = useState<Array<{ nodeId: string }>>([]);
  const [agents, setAgents] = useState<Array<{ id: string; name: string | null }>>([]);
  const [presets, setPresets] = useState<ModelPresetAvailability[]>([]);
  const folders = useSessionStore((state) => state.catalog.folders);
  const [previewTimezone, setPreviewTimezone] = useState('Asia/Seoul');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string[]>([]);
  const [loading, setLoading] = useState(Boolean(jobId));
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ message: string; key: number } | null>(null);
  const errorRevision = useRef(0);
  const scrolledError = useRef<number | null>(null);
  const editorScroll = useRef<ScrollView>(null);
  const showActionError = (message: string) => setActionError({ message, key: ++errorRevision.current });
  useEffect(() => { setActionError(null); }, [serverUrl, jobId]);

  useEffect(() => {
    if (!serverUrl) return;
    let active = true; setLoadingNodes(true); setNodesError(null);
    void createApiClient(serverUrl).listNodes().then((result) => {
      if (active) setNodes(result.nodes.map((node) => ({ nodeId: node.nodeId })));
    }).catch(() => { if (active) setNodesError(translate('app-settings:recurringJobViews.couldntLoadRunNodes')); }).finally(() => { if (active) setLoadingNodes(false); });
    return () => { active = false; };
  }, [serverUrl, targetsReload]);
  const loadExisting = useCallback(async ({ preserveDraft = false }: { preserveDraft?: boolean } = {}) => {
    const savedDraft = continuity?.getViewState<EditorDraft>(draftMemoryKey);
    if (!serverUrl || !jobId) {
      setJob(null);
      if (!preserveDraft) setDraft(savedDraft ?? emptyDraft());
      setLoading(false);
      return true;
    }
    const request = identityRevision.current;
    setLoading(true); setLoadError(null);
    try {
      const result = await createApiClient(serverUrl).listRecurringJobs(true);
      if (request !== identityRevision.current) return false;
      const found = result.jobs.find((candidate) => candidate.job_id === jobId) ?? null;
      if (!found) {
        if (!preserveDraft) setLoadError(translate('app-settings:recurringJobViews.scheduledJobNotFound'));
        setJob(null);
        return false;
      }
      setJob(found);
      if (!preserveDraft) setDraft(savedDraft ?? draftFromJob(found));
      return true;
    } catch (cause) {
      if (request === identityRevision.current && !preserveDraft) setLoadError(failureMessage(cause, translate('app-settings:recurringJobViews.couldntLoadScheduledJobs')));
      return false;
    } finally {
      if (request === identityRevision.current) setLoading(false);
    }
  }, [continuity, draftMemoryKey, jobId, serverUrl]);
  useEffect(() => { void loadExisting(); }, [loadExisting]);
  useEffect(() => {
    if (draft !== clearedDraft.current) continuity?.setViewState(draftMemoryKey, draft);
  }, [continuity, draftMemoryKey, draft]);
  const resetDraft = (next: EditorDraft) => {
    clearedDraft.current = next;
    continuity?.setViewState(draftMemoryKey, undefined);
    setDraft(next);
  };
  useEffect(() => {
    if (!serverUrl || !draft.nodeId) { setAgents([]); setPresets([]); return; }
    let active = true; setAgents([]); setPresets([]); setLoadingTargets(true); setTargetsError(null);
    const api = createApiClient(serverUrl);
    void Promise.all([api.listNodeAgents(draft.nodeId), api.listModelPresets(draft.nodeId)])
      .then(([agentResult, presetResult]) => {
        if (!active) return;
        setAgents(agentResult.agents);
        setPresets(presetResult.model_presets);
      })
      .catch(() => { if (active) setTargetsError(translate('app-settings:recurringJobViews.couldntLoadAgentsAndModels')); }).finally(() => { if (active) setLoadingTargets(false); });
    return () => { active = false; };
  }, [draft.nodeId, serverUrl, targetsReload]);

  const update = (patch: Partial<EditorDraft>) => setDraft((current) => ({ ...current, ...patch }));
  // 일정이나 시간대가 실제로 바뀔 때만 미리보기를 지운다. 마운트나 같은 값으로 다시 만든 draft(저장 뒤 초기화)에서는
  // 상태를 건드리지 않아, 시험 종료 뒤 act 밖에서 도는 할 일 없는 갱신을 만들지 않는다.
  const previewKey = JSON.stringify([draft.timezone, draft.schedule]);
  const previewKeyRef = useRef(previewKey);
  useEffect(() => {
    if (previewKeyRef.current === previewKey) return;
    previewKeyRef.current = previewKey;
    ++previewRevision.current;
    setPreview([]); setPreviewError(null); setPreviewLoading(false);
  }, [previewKey]);
  const previewSchedule = async () => {
    const request = ++previewRevision.current;
    setPreviewLoading(true); setPreviewError(null);
    try {
      const result = await createApiClient(serverUrl).previewRecurringSchedule({
        timezone: draft.timezone.trim(), schedule_expressions: formScheduleExpressions(draft.schedule),
      });
      if (request === previewRevision.current) { setPreview(result.nextRuns); setPreviewTimezone(draft.timezone.trim()); }
    } catch { if (request === previewRevision.current) setPreviewError(translate('app-settings:recurringJobViews.couldntCalculateTheNextRunTryAgain')); } finally { if (request === previewRevision.current) setPreviewLoading(false); }
  };
  const save = async () => {
    if (!promptDraft.ready || saving) return;
    const request = identityRevision.current;
    setSaving(true); setActionError(null);
    try {
      const submittedPrompt = promptDraft.value;
      const write = writeFromDraft({ ...draft, prompt: submittedPrompt }, scheduleKind);
      const api = createApiClient(serverUrl);
      const saved = job
        ? (await api.updateRecurringJob(job.job_id, { ...write, expected_version: job.version })).job
        : (await api.createRecurringJob({ ...write, idempotency_key: idempotency('create') })).job;
      if (request !== identityRevision.current) return;
      setJob(saved); resetDraft(draftFromJob(saved)); promptDraft.clearIfMatches(submittedPrompt); onDone(saved);
    } catch (cause) {
      if (request !== identityRevision.current) return;
      if (isVersionConflict(cause) && job) {
        const refreshed = await loadExisting({ preserveDraft: true });
        showActionError(refreshed
          ? translate('app-settings:recurringJobViews.theJobChangedElsewhereYourEditsAre')
          : translate('app-settings:recurringJobViews.theJobChangedElsewhereAndTheLatest'));
      } else showActionError(failureMessage(cause, translate('app-settings:recurringJobViews.couldntSave')));
    } finally { if (request === identityRevision.current) setSaving(false); }
  };
  const updateEnabled = async () => {
    if (!job || saving) return;
    const request = identityRevision.current;
    setSaving(true); setActionError(null);
    try {
      const saved = (await createApiClient(serverUrl).updateRecurringJob(job.job_id, {
        expected_version: job.version, enabled: !job.enabled,
      })).job;
      if (request !== identityRevision.current) return;
      setJob(saved);
      if (!dirty) { setDraft(draftFromJob(saved)); onDone(saved); }
    } catch (cause) { if (request === identityRevision.current) showActionError(failureMessage(cause, job.enabled ? translate('app-settings:recurringJobViews.couldntPause') : translate('app-settings:recurringJobViews.couldntResume'))); } finally { if (request === identityRevision.current) setSaving(false); }
  };
  const runNow = async () => {
    if (!job || saving) return;
    const request = identityRevision.current;
    setSaving(true); setActionError(null);
    try {
      await createApiClient(serverUrl).runRecurringJob(job.job_id, idempotency('run'));
      if (request !== identityRevision.current) return;
      Alert.alert(translate('app-settings:recurringJobViews.runRequested'), translate('app-settings:recurringJobViews.theJobWillRunWithItsSaved'));
    } catch (cause) { if (request === identityRevision.current) showActionError(failureMessage(cause, translate('app-settings:recurringJobViews.couldntRunTheJobNow'))); } finally { if (request === identityRevision.current) setSaving(false); }
  };
  const archive = async () => {
    if (!job || saving) return;
    const request = identityRevision.current;
    setSaving(true); setActionError(null);
    try {
      await createApiClient(serverUrl).archiveRecurringJob(job.job_id, job.version);
      if (request === identityRevision.current) onDone(null);
    } catch (cause) { if (request === identityRevision.current) showActionError(failureMessage(cause, translate('app-settings:recurringJobViews.couldntArchive'))); } finally { if (request === identityRevision.current) setSaving(false); }
  };

  const currentDraft = { ...draft, prompt: promptDraft.value };
  const dirty = promptDraft.ready && JSON.stringify(currentDraft) !== JSON.stringify(job ? draftFromJob(job) : emptyDraft());
  const workspace = useSettingsSaveScope('recurring-jobs', {
    dirty, busy: saving || loading, canSave: promptDraft.ready && !loading && !job?.archived_at && (!jobId || Boolean(job)), save,
    discard: () => { resetDraft(job ? draftFromJob(job) : emptyDraft()); promptDraft.clear(); setActionError(null); },
  });
  const saveScreen = workspace ? () => workspace.select('recurring-jobs') : undefined;
  const confirmArchive = () => { if (dirty) confirmSettingsDiscard(() => { promptDraft.clear(); void archive(); }, saveScreen); else void archive(); };
  const chooseNode = (nodeId: string) => {
    if (nodeId === draft.nodeId) return;
    const change = () => update({ nodeId, agentId: '', modelPreset: null });
    if (draft.agentId || draft.modelPreset) confirmSettingsDiscard(change, saveScreen); else change();
  };
  const Container = workspace ? View : ScrollView;
  const previewStyle = { gap: t.spacing.xs, padding: t.spacing.sm, borderRadius: t.radius.floor, backgroundColor: t.colors.surfaceMuted };
  if (!serverUrl) return <Notice text={translate('app-settings:recurringJobViews.saveYourConnectionToEditScheduledJobs')} />;
  return <AppKeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
  <Container testID="recurring-job-editor" {...(workspace ? { style: styles.editor } : { ref: editorScroll, contentContainerStyle: styles.editor, keyboardShouldPersistTaps: 'handled' as const })}>
    {loading ? <FrameLoading testID="recurring-job-form-loading" inline /> : null}
    {loadError ? <View><Text accessibilityRole="alert" style={styles.error}>{loadError}</Text>{jobId && !job ? <Action label={translate('accounts:git.reload')} onPress={() => { if (dirty) confirmSettingsDiscard(() => void loadExisting(), saveScreen); else void loadExisting(); }}/>: null}</View> : null}
    <Text style={styles.heading}>{job ? job.name : translate('jobs:recurring.newRecurringJob')}</Text>
    <SettingsSection id="recurring-editor-groups" title="" flattened>
    <Group title={translate('jobs:recurring.prompt')}>
    <Input label={translate('jobs:recurring.name')} value={draft.name} onChangeText={(name) => update({ name })} />
    <Input label={translate('jobs:recurring.prompt')} value={promptDraft.value} multiline editable={promptDraft.ready} onChangeText={promptDraft.setValue} />
    </Group>
    <Group title={translate('app-settings:recurringJobViews.schedule')}>
    <Input label={translate('jobs:recurring.timeZone')} value={draft.timezone} onChangeText={(timezone) => update({ timezone })} />
    {isRecurring ? <>
      <RecurringSchedulePicker value={draft.schedule} onChange={(schedule) => update({ schedule })} />
      <View style={styles.actions}><Action label={translate('jobs:recurring.nextFive')} disabled={previewLoading} onPress={() => void previewSchedule()}/></View>
      {previewLoading ? <FrameLoading testID="recurring-job-preview-loading" inline /> : null}
      {previewError ? <Text accessibilityRole="alert" style={styles.error}>{previewError}</Text> : null}
      {preview.length > 0 ? <View style={previewStyle}><Text style={styles.heading}>{translate('jobs:recurring.nextFive')}</Text>{preview.map(time => <Text key={time} style={styles.help}>{formatTime(time, previewTimezone)}</Text>)}</View> : null}
    </> : scheduleKind === 'event'
      ? <Text style={styles.help}>{recurringEventConditionText(job?.event_trigger, job?.node_id ?? draft.nodeId)}</Text>
      : null}
    </Group>
    <Group title={translate('jobs:common.executionTarget')}>
    {loadingTargets || loadingNodes ? <FrameLoading testID="recurring-job-targets-loading" inline /> : null}
    {targetsError || nodesError ? <View><Text accessibilityRole="alert" style={styles.error}>{targetsError ?? nodesError}</Text><Action label={translate('ui:common.retry')} onPress={() => setTargetsReload(value => value + 1)}/></View> : null}
    <Text style={styles.label}>{translate('jobs:dispatch.executionNode')}</Text><OptionRow label={translate('jobs:dispatch.executionNode')} selected={draft.nodeId} options={nodes.map((node) => ({ id: node.nodeId, label: node.nodeId }))} onSelect={chooseNode} emptyLabel={translate('agents:assignment.noNodesOption')} />
    <Text style={styles.label}>{translate('agents:assignment.executionAgent')}</Text><OptionRow label={translate('agents:assignment.executionAgent')} selected={draft.agentId} options={agents.map((agent) => ({ id: agent.id, label: agent.name ?? agent.id }))} onSelect={(agentId) => update({ agentId })} emptyLabel={translate('app-settings:recurringJobViews.chooseANode')} />
    <Text style={styles.label}>{translate('jobs:common.model')}</Text><OptionRow label={translate('jobs:common.model')} selected={draft.modelPreset ?? ''} options={[{ id: '', label: translate('app-settings:recurringJobViews.agentDefault') }, ...presets.map((preset) => ({ id: preset.id, label: preset.label, available: preset.available, reason: formatModelPresetUnavailableReason(preset) }))]} onSelect={(modelPreset) => update({ modelPreset: modelPreset || null })} emptyLabel={translate('app-settings:recurringJobViews.agentDefault')} />
    <Text style={styles.label}>{translate('jobs:recurring.resultFolder')}</Text><OptionRow label={translate('jobs:recurring.resultFolder')} selected={draft.folderId} options={folders.map((folder) => ({ id: folder.id, label: folder.name }))} onSelect={(folderId) => update({ folderId })} emptyLabel={translate('app-settings:recurringJobViews.noFoldersAreAvailable')} />
    <Text style={styles.help}>{translate('jobs:recurring.resultFolderHelp')}</Text>
    </Group>
    <Group title={translate('app-settings:recurringJobViews.runMode')}>
    <Text style={styles.label}>{translate('jobs:recurring.enableAfterSave')}</Text><Switch accessibilityLabel={translate('jobs:recurring.enableAfterSave')} value={draft.enabled} onValueChange={enabled => update({ enabled })}/>
    <Input label={translate('jobs:recurring.offlineGrace')} value={draft.lateRunWindowSeconds} keyboardType="number-pad" onChangeText={(lateRunWindowSeconds) => update({ lateRunWindowSeconds })} />
    {!workspace ? <Action label={saving ? translate('jobs:common.savingLegacy') : translate('accounts:common.save')} disabled={saving || loading || job?.archived_at != null || (Boolean(jobId) && !job)} primary onPress={() => void save()}/> : null}
    </Group></SettingsSection>
    {job ? <View style={styles.actions}><Action label={translate('app-settings:recurringJobViews.runHistory')} disabled={saving} onPress={() => onOpenHistory(job.job_id)} testID="recurring-job-history" /><Action label={job.enabled ? translate('jobs:recurring.pause') : translate('jobs:recurring.resume')} disabled={saving || job.archived_at !== null} onPress={() => void updateEnabled()} testID="recurring-job-toggle-enabled" /><Action label={translate('jobs:recurring.runNow')} disabled={saving || job.archived_at !== null} primary onPress={() => void runNow()} testID="recurring-job-run-now" /><Action label={translate('ui:folder.archive')} disabled={saving || job.archived_at !== null} onPress={confirmArchive} testID="recurring-job-archive" /></View> : null}
    {actionError ? <Text key={actionError.key} accessibilityRole="alert" style={styles.error} onLayout={() => { if (scrolledError.current === actionError.key) return; scrolledError.current = actionError.key; if (workspace) scrollToError?.(); else editorScroll.current?.scrollToEnd({ animated: true }); }}>{actionError.message}</Text> : null}
  </Container></AppKeyboardAvoidingView>;
}

export function RecurringJobHistory({
  serverUrl,
  jobId,
  onOpenSession,
}: {
  serverUrl: string;
  jobId: string;
  onOpenSession(sessionId: string): void;
}) {
  const { t: translate } = useTranslation();
  const styles = useSettingsFormStyles();
  const [loading, setLoading] = useState(true);
  const [runs, setRuns] = useState<RecurringJobRunDto[]>([]);
  const requestRevision = useRef(0);
  useEffect(() => () => { ++requestRevision.current; }, [serverUrl, jobId]);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const request = ++requestRevision.current;
    setLoading(true); setError(null);
    try {
      const result = await createApiClient(serverUrl).listRecurringJobRuns(jobId);
      if (request === requestRevision.current) setRuns(result.runs);
    } catch (cause) {
      if (request === requestRevision.current) setError(errorDetail(cause));
    } finally { if (request === requestRevision.current) setLoading(false); }
  }, [jobId, serverUrl]);
  useEffect(() => { void load(); }, [load]);
  return <View testID="recurring-job-history" style={styles.block}><View style={styles.headerRow}><Text style={styles.heading}>{translate('jobs:recurring.recentRuns')}</Text><Action label={translate('ui:common.refresh')} onPress={() => void load()} testID="recurring-job-history-refresh" /></View>{error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}{loading ? <FrameLoading testID="recurring-job-history-loading" inline /> : null}{!loading && !error && runs.length === 0 ? <Notice text={translate('app-settings:recurringJobViews.noRunsYet')} /> : !loading && !error && runs.map((run) => {
    const action = sessionAction(run);
    return <View key={run.run_id} style={styles.listRow}><View style={styles.grow}><Text style={styles.body}>{run.state}</Text><Text style={styles.help}>{formatTime(run.scheduled_for ?? run.created_at)}</Text>{run.reason_message || action.message ? <Text style={styles.help}>{run.reason_message ?? action.message}</Text> : null}</View><Action label={action.label} disabled={!action.canOpen} onPress={() => onOpenSession(run.session_id)} testID={`recurring-run-open-${run.run_id}`} /></View>;
  })}</View>;
}

function sessionAction(run: RecurringJobRunDto): { label: string; canOpen: boolean; message: string | null } {
  const noSessionState = new Set(['queued', 'waiting_for_node', 'skipped_overlap', 'skipped_late', 'cancelled']);
  const noSessionError = run.state === 'error' && (
    run.reason_code === 'RUN_SNAPSHOT_INVALID' ||
    run.reason_code === 'SESSION_DELETED' ||
    run.reason_code === 'CREATE_SESSION_BEFORE_SEND_FAILED'
  );
  if (noSessionState.has(run.state) || noSessionError) {
    return { label: translate('jobs:recurring.noSession'), canOpen: false, message: translate('jobs:recurring.noSessionHelp') };
  }
  if (
    run.state === 'dispatching' ||
    run.state === 'awaiting_session' ||
    run.reason_code === 'CREATE_SESSION_REJECTED'
  ) {
    return { label: translate('jobs:recurring.openFixedSession'), canOpen: true, message: null };
  }
  return { label: translate('jobs:recurring.openSession'), canOpen: true, message: null };
}

function emptyDraft(): EditorDraft { return { name: '', prompt: '', timezone: 'Asia/Seoul', schedule: defaultRecurringSchedule(), nodeId: '', agentId: '', modelPreset: null, folderId: '', lateRunWindowSeconds: '1800', enabled: true }; }
function draftFromJob(job: RecurringJobDto): EditorDraft { return { name: job.name, prompt: job.prompt, timezone: job.timezone, schedule: recurringScheduleFromExpressions(job.schedule_expressions), nodeId: job.node_id, agentId: job.agent_id, modelPreset: job.model_preset, folderId: job.folder_id, lateRunWindowSeconds: String(job.late_run_window_seconds), enabled: job.enabled }; }
function writeFromDraft(draft: EditorDraft, scheduleKind: NonNullable<RecurringJobDto['schedule_kind']>): RecurringJobWrite { const late = Number(draft.lateRunWindowSeconds); if (!Number.isSafeInteger(late) || late < 1) throw new LocalScheduleError('jobs:recurring.invalidOfflineGrace'); return { name: draft.name.trim(), prompt: draft.prompt.trim(), timezone: draft.timezone.trim(), ...(scheduleKind === 'recurring' ? { schedule_expressions: formScheduleExpressions(draft.schedule) } : {}), node_id: draft.nodeId.trim(), agent_id: draft.agentId.trim(), model_preset: draft.modelPreset, folder_id: draft.folderId.trim(), late_run_window_seconds: late, enabled: draft.enabled }; }
function recurringEventConditionText(
  eventTrigger: { node_id: string; repeat: boolean } | null | undefined,
  executionNodeId: string,
): string {
  const nodeId = eventTrigger?.node_id ?? executionNodeId;
  return translate('app-settings:recurringJobViews.withValue1Value2', { value1: nodeId, value2: eventTrigger?.repeat ? translate('jobs:recurring.everyConnection') : translate('jobs:schedule.once') });
}
function jobDetail(job: RecurringJobDto): string {
  if (job.schedule_kind === 'once') return translate('app-settings:recurringJobViews.onceValue1', { value1: formatTime(job.run_at ?? job.next_run_at) });
  if (job.schedule_kind === 'event') return recurringEventConditionText(job.event_trigger, job.node_id);
  return translate('app-settings:recurringJobViews.nextRunValue1', { value1: formatTime(job.next_run_at) });
}
function formatTime(value: string | null, timeZone?: string): string { return value ? formatAppDateTime(new Date(value), timeZone) : translate('jobs:common.none'); }
function idempotency(kind: string): string { return `recurring:${kind}:${Date.now()}:${Math.random().toString(36).slice(2)}`; }
const localScheduleKeys = [
  'app-settings:recurringJobViews.runTimeRequired',
  'app-settings:recurringJobViews.runTimeFormat',
  'app-settings:recurringJobViews.runTimeInvalid',
  'app-settings:recurringJobViews.weekdayRequired',
  'app-settings:recurringJobViews.monthDayRequired',
  'app-settings:recurringJobViews.cronRequired',
] as const;

class LocalScheduleError extends Error {
  constructor(key: string) {
    super(translate(key));
  }
}

function formScheduleExpressions(schedule: RecurringScheduleDraft): string[] {
  try {
    return recurringScheduleExpressions(schedule);
  } catch (cause) {
    if (!(cause instanceof Error)) throw cause;
    const sourceText = appI18n.getFixedT('ko');
    const key = localScheduleKeys.find(candidate => sourceText(candidate) === cause.message);
    if (!key) throw cause;
    throw new LocalScheduleError(key);
  }
}
function errorDetail(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : String(cause);
  return message.trim() ? message : translate('ui:chat.unknownError');
}
/** Server failures lead with the action that failed; local validation sentences already say it. */
function failureMessage(cause: unknown, action: string): string {
  return cause instanceof LocalScheduleError ? cause.message : `${action}\n${errorDetail(cause)}`;
}
function isVersionConflict(cause: unknown): cause is ApiHttpError { return cause instanceof ApiHttpError && cause.status === 409; }
