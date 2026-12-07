import { useTranslation } from 'react-i18next';
import { translate } from '../../i18n/appI18n';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, Text, View } from 'react-native';

import {
  type PersistentSessionCreateDefaults,
  type PersistentSessionModel,
  type PersistentSessionModelWrite,
  type PersistentSessionResource,
} from '../../api/client';
import type { ModelPresetAvailability } from '../../../../packages/soul-ui/src/lib/model-preset-availability';
import { formatModelPresetUnavailableReason, modelPresetReason } from '../sheets/newSessionSelection';
import type { PersistentTurnUsageMode } from '../../../../packages/wire-schema/src/persistent_session_settings';
import type { PersistentSessionSettingsPatch } from '../../api/persistentSessionEndpoints';
import { useSessionStore } from '../../store/sessionStore';
import { useChatStore } from '../../store/chatStore';
import { useTokens } from '../../theme';
import { describePersistentFailure } from './persistentSessionFailure';
import {
  SettingsAction as Action,
  SettingsField as Field,
  SettingsFormGroup as Group,
  SettingsInput as Input,
  SettingsListHeader,
  SettingsListRow,
  SettingsNotice as Notice,
  SettingsReadOnlyField as ReadOnlyField,
  useSettingsFormStyles,
} from './SettingsFormParts';
import { SettingsOptionRow as OptionRow } from './SettingsOptionRow';
import { SettingsSection } from './SettingsSection';
import { useSettingsSaveScope } from './SettingsWorkspaceContext';
import {
  PersistentModelEffortRow,
  PersistentSessionSettingsFields,
  type PersistentSessionDisplayField,
  type PersistentSessionDisplayValue,
} from './PersistentSessionSettingsFields';
import { PersistentSessionInstructions, type PersistentSessionInstructionsHandle } from './PersistentSessionInstructions';
import { DisplayText } from '../chat-ui/DisplayText';
import { SessionStoryPanel } from '../chat/SessionStoryPanel';
import {
  persistentChatDisplaySettings,
  savePersistentSessionSettings,
} from './persistentSessionSettingsActions';
import { PersistentSessionMonitoring, persistentSessionQuotaRows } from './PersistentSessionMonitoring';
import { usePersistentSessionApiFactory } from './persistentSessionApi';

export function PersistentSessionsList({
  serverUrl,
  onCreate,
  onEdit,
  refreshKey = 0,
}: {
  serverUrl: string;
  onCreate(): void;
  onEdit(session: PersistentSessionResource): void;
  /** Incremented after returning from the editor so the list is read again. */
  refreshKey?: number;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const createApi = usePersistentSessionApiFactory();
  const [sessions, setSessions] = useState<PersistentSessionResource[]>([]);
  const [loading, setLoading] = useState(Boolean(serverUrl));
  const [error, setError] = useState<string | null>(null);
  const requestRevision = useRef(0);
  useEffect(() => () => { ++requestRevision.current; }, [serverUrl]);
  const load = useCallback(async () => {
    const request = ++requestRevision.current;
    if (!serverUrl) return;
    setLoading(true);
    setError(null);
    try {
      const result = await createApi(serverUrl).listPersistentSessions();
      if (request === requestRevision.current) setSessions(result.sessions);
    } catch (cause) {
      if (request === requestRevision.current) setError(describePersistentFailure(cause, 'load').text);
    } finally {
      if (request === requestRevision.current) setLoading(false);
    }
  }, [serverUrl, createApi]);
  useEffect(() => { void load(); }, [load, refreshKey]);

  if (!serverUrl) return <Notice text={translate('app-settings:persistentSessionViews.saveYourConnectionToManagePersistentAgent')} />;
  return (
    <View testID="persistent-sessions-list" style={styles.block}>
      <SettingsListHeader title={translate('app-settings:persistentSessionViews.registeredSessions')} help={translate('app-settings:persistentSessionViews.manageOngoingSessions')}>
        <Action label={translate('ui:common.refresh')} onPress={() => void load()} testID="persistent-sessions-refresh" />
        <Action label={translate('jobs:persistent.newSession')} onPress={onCreate} testID="persistent-session-create" />
      </SettingsListHeader>
      {loading ? <ActivityIndicator color={t.colors.accent} /> : null}
      {error ? <View style={styles.block}><Text accessibilityRole="alert" style={styles.error}>{error}</Text><Action label={translate('ui:common.retry')} onPress={() => void load()} testID="persistent-sessions-retry" /></View> : null}
      {!loading && !error && sessions.length === 0 ? <Notice text={translate('jobs:persistent.empty')} /> : null}
      {sessions.map((session) => <SettingsListRow
        key={session.session_id}
        testID={`persistent-session-${session.session_id}`}
        title={session.display_name ?? translate('jobs:persistent.unnamed')}
        detail={`${session.agent_name ?? session.agent_id ?? translate('app-settings:persistentSessionViews.noProfileInformation')} · ${session.runtime.current_model.model ?? session.runtime.current_model.model_preset ?? translate('jobs:persistent.unknownModel')}`}
        onPress={() => onEdit(session)}
      />)}
    </View>
  );
}

type Draft = { name: string; agentId: string; modelPreset: string; modelEffort: string | null; modelNode: string; folderId: string; firstMessage: string; showCharacter: boolean; animateCharacter: boolean; showGenerationSeparator: boolean; showJevCandidates: boolean; showWorkDetails: boolean; notifyNodeConnected: boolean; turnUsageMode: PersistentTurnUsageMode };
const emptyDraft = (): Draft => ({ name: '', agentId: '', modelPreset: '', modelEffort: null, modelNode: '', folderId: '', firstMessage: '', showCharacter: true, animateCharacter: true, showGenerationSeparator: false, showJevCandidates: false, showWorkDetails: false, notifyNodeConnected: true, turnUsageMode: 'collapsed' });
const draftFromSession = (session: PersistentSessionResource): Draft => ({
  ...emptyDraft(), name: session.display_name ?? '', agentId: session.agent_id ?? '', modelPreset: session.settings.default_model.model_preset ?? '',
  modelEffort: session.settings.default_model.reasoning_effort ?? null,
  // The node the default model runs on: the stored one, else the session's own node.
  modelNode: session.settings.default_model.node_id ?? session.node_id ?? '',
  showCharacter: session.settings.show_character !== false,
  animateCharacter: session.settings.animate_character !== false,
  showGenerationSeparator: session.settings.show_generation_separator === true,
  showJevCandidates: session.settings.show_jev_candidates === true,
  showWorkDetails: session.settings.show_work_details === true,
  notifyNodeConnected: session.settings.notify_node_connected !== false,
  turnUsageMode: session.settings.turn_usage_mode,
});
const displayDraftField: Record<PersistentSessionDisplayField, keyof Draft> = {
  show_character: 'showCharacter', animate_character: 'animateCharacter',
  show_generation_separator: 'showGenerationSeparator', show_jev_candidates: 'showJevCandidates', show_work_details: 'showWorkDetails', notify_node_connected: 'notifyNodeConnected', turn_usage_mode: 'turnUsageMode',
};
const sameModel = (a: PersistentSessionModel, b: PersistentSessionModel) =>
  a.model_preset === b.model_preset && (a.reasoning_effort ?? null) === (b.reasoning_effort ?? null);

export function PersistentSessionEditor({
  serverUrl,
  sessionId,
  onDone,
  onRevealError,
}: {
  serverUrl: string;
  /** Without an id the editor adds a new session. */
  sessionId?: string;
  onDone(): void;
  /** Called when a failure is shown at the top, so the host can scroll it into view. */
  onRevealError?(): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const createApi = usePersistentSessionApiFactory();
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const folders = useSessionStore((state) => state.catalog.folders);
  const [session, setSession] = useState<PersistentSessionResource | null>(null);
  const [defaults, setDefaults] = useState<PersistentSessionCreateDefaults | null>(null);
  const [baseline, setBaseline] = useState<Draft>(emptyDraft());
  const [draft, setDraft] = useState<Draft>(emptyDraft());
  const [agents, setAgents] = useState<Array<{ id: string; name: string | null }>>([]);
  const [presets, setPresets] = useState<ModelPresetAvailability[]>([]);
  const [nodeIds, setNodeIds] = useState<string[]>([]);
  const [nodePresets, setNodePresets] = useState<{ nodeId: string; presets: ModelPresetAvailability[] } | null>(null);
  const [nodePresetsError, setNodePresetsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(Boolean(serverUrl));
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [loadingTargets, setLoadingTargets] = useState(false);
  const [targetsLoaded, setTargetsLoaded] = useState(false);
  const [targetsError, setTargetsError] = useState<string | null>(null);
  const [targetsReload, setTargetsReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [instructionEditing, setInstructionEditing] = useState(false);
  const [instructionPending, setInstructionPending] = useState(false);
  const [discardInstructions, setDiscardInstructions] = useState(0);
  const instructions = useRef<PersistentSessionInstructionsHandle>(null);
  const [error, setError] = useState<string | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  const [registration, setRegistration] = useState<{ sessionId: string; name: string } | null>(null);
  const [responseLost, setResponseLost] = useState(false);
  const nodeId = session?.node_id ?? defaults?.node_id ?? '';
  // Without an owner node the server can neither list models nor save or release anything for this session.
  const nodeMissing = Boolean(session && !session.node_id);
  const storyApi = useMemo(() => serverUrl ? createApi(serverUrl) : null, [createApi, serverUrl]);
  useEffect(() => { if (error || registration || responseLost) onRevealError?.(); }, [error, registration, responseLost]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!serverUrl) return;
    let active = true;
    setLoading(true); setLoadError(null);
    const api = createApi(serverUrl);
    void (async () => {
      try {
        if (sessionId) {
          const found = (await api.getPersistentSession(sessionId)).session;
          if (!active) return;
          setSession(found); setBaseline(draftFromSession(found)); setDraft(draftFromSession(found));
        } else {
          const loaded = (await api.listPersistentSessions()).create_defaults;
          if (active) setDefaults(loaded);
        }
      } catch (cause) {
        if (active) setLoadError(describePersistentFailure(cause, 'load').text);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [serverUrl, sessionId, reload, createApi]);

  useEffect(() => {
    if (!serverUrl || !nodeId) return;
    let active = true;
    setLoadingTargets(true); setTargetsError(null);
    const api = createApi(serverUrl);
    void Promise.all([sessionId ? null : api.listNodeAgents(nodeId), api.listModelPresets(nodeId)])
      .then(([agentResult, presetResult]) => {
        if (!active) return;
        setPresets(presetResult.model_presets);
        if (agentResult) setAgents(agentResult.agents);
        if (!sessionId && defaults) {
          // The server's preferred values are used only when they really exist; nothing is substituted.
          const preferredAgent = defaults.preferred_agent_id;
          const agentId = agentResult?.agents.some((agent) => agent.id === preferredAgent) ? preferredAgent ?? '' : '';
          const preset = defaults.settings.default_model.model_preset;
          const modelPreset = preset && presetResult.model_presets.some((item) => item.id === preset && item.available) ? preset : '';
          const modelEffort = modelPreset ? defaults.settings.default_model.reasoning_effort ?? null : null;
          setDraft((current) => ({ ...current, agentId: current.agentId || agentId, ...(current.modelPreset ? {} : { modelPreset, modelEffort }) }));
          setBaseline((current) => ({ ...current, agentId, modelPreset, modelEffort }));
        }
        setTargetsLoaded(true);
      })
      .catch(() => {
        if (!active) return;
        setTargetsError(translate('app-settings:persistentSessionViews.couldntLoadAgentsAndModels'));
      })
      .finally(() => { if (active) setLoadingTargets(false); });
    return () => { active = false; };
  }, [serverUrl, nodeId, sessionId, defaults, targetsReload, createApi]);

  // Editing only: connected nodes the default model can run on, which are those carrying the session's profile (the router
  // skips the rest). Without the lists the session's own and stored nodes remain.
  const sessionAgentId = session?.agent_id ?? '';
  useEffect(() => {
    if (!serverUrl || !sessionId || !sessionAgentId) return;
    let active = true;
    const api = createApi(serverUrl);
    void Promise.resolve().then(() => api.listNodes())
      .then((result) => Promise.all(result.nodes.map((node) => node.nodeId).filter((id) => id !== nodeId).map(async (id) => {
        try {
          return (await api.listNodeAgents(id)).agents.some((agent) => agent.id === sessionAgentId) ? id : null;
        } catch {
          return null;
        }
      })))
      .then((found) => { if (active) setNodeIds(found.filter((id): id is string => id !== null)); })
      .catch(() => { if (active) setNodeIds([]); });
    return () => { active = false; };
  }, [serverUrl, sessionId, sessionAgentId, nodeId, createApi]);

  // A default model on another node is chosen from that node's models; one that node lacks has to be chosen again.
  const remoteNode = session && draft.modelNode && draft.modelNode !== nodeId ? draft.modelNode : null;
  useEffect(() => {
    if (!serverUrl || !remoteNode) return;
    let active = true;
    setNodePresetsError(null);
    void createApi(serverUrl).listModelPresets(remoteNode).then((result) => {
      if (!active) return;
      setNodePresets({ nodeId: remoteNode, presets: result.model_presets });
      setDraft((current) => current.modelNode !== remoteNode || result.model_presets.some((preset) => preset.id === current.modelPreset)
        ? current
        : { ...current, modelPreset: '', modelEffort: null });
    }).catch(() => {
      if (active) setNodePresetsError(translate('app-settings:persistentSessionViews.couldntLoadAgentsAndModels'));
    });
    return () => { active = false; };
  }, [serverUrl, remoteNode, createApi, targetsReload]); // eslint-disable-line react-hooks/exhaustive-deps
  const modelPresets = remoteNode ? nodePresets?.nodeId === remoteNode ? nodePresets.presets : [] : presets;
  const modelPresetsLoading = Boolean(remoteNode) && nodePresets?.nodeId !== remoteNode && !nodePresetsError;
  const nodeOptions = session
    ? [...new Set([draft.modelNode, session.node_id ?? '', session.settings.default_model.node_id ?? '', ...nodeIds].filter(Boolean))].sort()
    : [];

  const update = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  // The recorded effort belongs to the recorded model on the recorded node; anything else starts on its own default.
  const recordedEffort = (preset: string, node: string) => {
    const recorded = (session?.settings ?? defaults?.settings)?.default_model;
    const recordedNode = recorded?.node_id ?? session?.node_id ?? '';
    return recorded && recorded.model_preset === preset && (!session || recordedNode === node) ? recorded.reasoning_effort ?? null : null;
  };
  const chooseNode = (id: string) => {
    if (id === draft.modelNode) return;
    setModelError(null);
    // The session's own models are already here; another node's are checked when they arrive.
    const modelPreset = id !== nodeId || presets.some((preset) => preset.id === draft.modelPreset) ? draft.modelPreset : '';
    update({ modelNode: id, modelPreset, modelEffort: modelPreset ? recordedEffort(modelPreset, id) : null });
  };
  const chooseModel = (id: string) => {
    if (id === draft.modelPreset) return;
    const preset = modelPresets.find((item) => item.id === id);
    if (preset && !preset.available) {
      const reason = modelPresetReason(preset);
      setModelError(translate('app-settings:persistentSessionViews.value1IsUnavailableValue2', { value1: preset.label, value2: reason ? `: ${reason}` : '.' }));
      return;
    }
    setModelError(null);
    update({ modelPreset: id, modelEffort: recordedEffort(id, draft.modelNode) });
  };
  // A default on the session's own node stays without a node, so it follows the session if it moves.
  const pinned = Boolean(session && (session.settings.default_model.node_id !== undefined || draft.modelNode !== session.node_id));
  const modelWrite = (): PersistentSessionModelWrite => ({
    model_preset: draft.modelPreset,
    reasoning_effort: draft.modelEffort ?? modelPresets.find((item) => item.id === draft.modelPreset)?.default_effort ?? null,
    ...(pinned ? { node_id: draft.modelNode } : {}),
  });

  const loaded = Boolean(session ?? defaults);
  const dirty = (loaded && JSON.stringify(draft) !== JSON.stringify(baseline)) || instructionEditing || instructionPending;
  // After a lost create answer the session may already exist; adding again would make a second one.
  const canSave = loaded && !loading && !loadError && !responseLost && !nodeMissing && !instructionEditing && Boolean(draft.name.trim() && draft.modelPreset)
    && (Boolean(session) || (Boolean(draft.agentId && draft.folderId) && !loadingTargets));
  const save = async () => {
    if (saving || !canSave) return;
    setSaving(true); setError(null); setResponseLost(false);
    const name = draft.name.trim();
    const defaultModel = modelWrite();
    try {
      const api = createApi(serverUrl);
      let saved: PersistentSessionResource | null = null;
      if (session) {
        if (instructions.current && !(await instructions.current.commitPending())) return;
        const settings: PersistentSessionSettingsPatch = { default_model: defaultModel };
        if (draft.showCharacter !== baseline.showCharacter) settings.show_character = draft.showCharacter;
        if (draft.animateCharacter !== baseline.animateCharacter) settings.animate_character = draft.animateCharacter;
        if (draft.showGenerationSeparator !== baseline.showGenerationSeparator) {
          settings.show_generation_separator = draft.showGenerationSeparator;
        }
        if (draft.showJevCandidates !== baseline.showJevCandidates) {
          settings.show_jev_candidates = draft.showJevCandidates;
        }
        if (draft.showWorkDetails !== baseline.showWorkDetails) {
          settings.show_work_details = draft.showWorkDetails;
        }
        if (draft.notifyNodeConnected !== baseline.notifyNodeConnected) settings.notify_node_connected = draft.notifyNodeConnected;
        if (draft.turnUsageMode !== baseline.turnUsageMode) settings.turn_usage_mode = draft.turnUsageMode;
        saved = await savePersistentSessionSettings(api, session.session_id, settings, name);
      }
      else if (registration) await api.updatePersistentSession(registration.sessionId, { display_name: name, enabled: true, settings: { default_model: defaultModel } });
      else await api.createPersistentSession({ display_name: name, agent_id: draft.agentId, folder_id: draft.folderId, initial_instruction: draft.firstMessage.trim(), settings: { default_model: defaultModel } });
      if (saved && saved.persistent) useChatStore.getState().applyPersistentDisplaySettings(session!.session_id, persistentChatDisplaySettings(saved));
      if (mounted.current) onDone();
    } catch (cause) {
      if (!mounted.current) return;
      const failure = describePersistentFailure(cause, session || registration ? 'save' : 'create');
      setResponseLost(failure.responseLost);
      if (failure.createdSession) setRegistration({ sessionId: failure.createdSession.session_id, name: failure.createdSession.display_name ?? name });
      else if (!failure.responseLost) setError(failure.text); // a lost answer is explained by its own notice below
    } finally { if (mounted.current) setSaving(false); }
  };
  const release = async () => {
    if (!session || saving) return;
    setSaving(true); setError(null);
    try {
      await createApi(serverUrl).updatePersistentSession(session.session_id, { enabled: false });
      if (mounted.current) onDone();
    } catch (cause) {
      if (mounted.current) setError(describePersistentFailure(cause, 'release').text);
    } finally { if (mounted.current) setSaving(false); }
  };
  const confirmRelease = () => Alert.alert(
    translate('jobs:persistent.release'),
    translate('app-settings:persistentSessionViews.removePersistentStatusTheSessionAndChat'),
    [
      { text: translate('ui:common.cancel'), style: 'cancel' },
      { text: translate('app-settings:persistentSessionViews.confirmReleaseAction'), style: 'destructive', onPress: () => void release() },
    ],
  );
  useSettingsSaveScope('persistent', {
    dirty, busy: saving || loading, canSave,
    saveLabel: sessionId ? translate('accounts:common.save') : registration ? translate('jobs:persistent.retryRegistration') : translate('jobs:persistent.addSession'),
    save,
    discard: () => {
      setDraft(baseline); setError(null); setModelError(null);
      if (instructionEditing || instructionPending) setDiscardInstructions((value) => value + 1);
    },
  });

  if (!serverUrl) return <Notice text={translate('app-settings:persistentSessionViews.saveYourConnectionToEditPersistentAgent')} />;
  const current = session?.runtime.current_model;
  const pending = session?.runtime.pending ?? null;
  const recorded = session?.settings.default_model;
  // A model saved on another node queues nothing on this node: the next chat to the idle session moves it there.
  // A chat while it runs and scheduled wakeups stay where the session is, so the note names the idle chat.
  const nextRunNode = session && recorded?.node_id && recorded.node_id !== session.node_id ? recorded.node_id : null;
  const needsResave = Boolean(session && recorded?.model_preset && current && !sameModel(recorded, current)
    && !(pending && sameModel(recorded, { model_preset: pending.target_model_preset, reasoning_effort: pending.target_reasoning_effort })));
  const modelNotice = nextRunNode
    ? translate('jobs:persistent.runNodeNextRun', { node: nextRunNode })
    : needsResave ? translate('jobs:persistent.resaveModel') : null;
  const defaultsNotice = !session && defaults
    ? defaults.unavailable_reason ?? (targetsLoaded && (!baseline.agentId || !baseline.modelPreset) ? translate('app-settings:persistentSessionViews.theDefaultProfileOrModelIsUnavailable') : null)
    : null;
  const quotaRows = session ? persistentSessionQuotaRows(session, presets) : [];
  const targetsPending = loadingTargets || (Boolean(nodeId) && !targetsLoaded && !targetsError);
  const displayChange = (field: PersistentSessionDisplayField, value: PersistentSessionDisplayValue) => {
    if (field === 'turn_usage_mode') update({ turnUsageMode: value as PersistentTurnUsageMode });
    else update({ [displayDraftField[field]]: value as boolean });
  };
  const fieldProps = session ? {
    session,
    name: draft.name,
    onNameChange: (name: string) => update({ name }),
    modelPreset: draft.modelPreset,
    onModelChange: chooseModel,
    modelEffort: draft.modelEffort,
    onEffortChange: (modelEffort: string) => update({ modelEffort }),
    modelNode: draft.modelNode,
    nodeOptions,
    onNodeChange: chooseNode,
    modelPresets,
    presets,
    display: {
      show_character: draft.showCharacter,
      animate_character: draft.animateCharacter,
      show_generation_separator: draft.showGenerationSeparator,
      show_jev_candidates: draft.showJevCandidates,
      show_work_details: draft.showWorkDetails,
      notify_node_connected: draft.notifyNodeConnected,
      turn_usage_mode: draft.turnUsageMode,
    },
    displaySaving: saving,
    onDisplayChange: displayChange,
    loadingTargets: targetsPending || modelPresetsLoading,
    targetsError: targetsError ?? nodePresetsError,
    onRetryTargets: () => setTargetsReload((value) => value + 1),
    modelError,
    defaultsNotice,
    nodeMissing,
    modelNotice,
  } : null;
  return <View testID="persistent-session-editor" style={styles.editor}>
    {loading ? <ActivityIndicator color={t.colors.accent} /> : null}
    {loadError ? <View style={styles.block}><Text accessibilityRole="alert" style={styles.error}>{loadError}</Text><Action label={translate('accounts:git.reload')} onPress={() => setReload((value) => value + 1)} testID="persistent-session-reload" /></View> : null}
    {loaded ? <DisplayText accessibilityRole={session ? 'header' : undefined} style={session ? { ...t.foundation.typography.navigation, color: t.colors.textPrimary } : styles.heading}>{session ? session.display_name ?? translate('jobs:persistent.unnamed') : translate('jobs:persistent.newPersistentSession')}</DisplayText> : null}
    {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    {registration ? <View style={styles.block}>
      <Text accessibilityRole="alert" style={styles.error}>{translate('app-settings:persistentSessionViews.theSessionWasCreatedButCouldntBe')}{registration.name})</Text>
      <Action label={translate('jobs:persistent.retryRegistration')} disabled={saving || !canSave} onPress={() => void save()} testID="persistent-registration-retry" />
    </View> : null}
    {responseLost ? <View style={styles.block}>
      <Text style={styles.help}>{translate('app-settings:persistentSessionViews.theServerDidntRespondCheckTheSession')}</Text>
      <Action label={translate('jobs:persistent.reloadList')} onPress={onDone} testID="persistent-session-reread" />
    </View> : null}
    {session && fieldProps ? <>
      <PersistentSessionEditorArea name="instructions" title={PERSISTENT_EDITOR_AREAS.instructions}>
        <SettingsSection id="persistent-session-instructions" title="" flattened>
          <PersistentSessionInstructions ref={instructions} title="" serverUrl={serverUrl} sessionId={session.session_id}
            discardRequest={discardInstructions} onEditingChange={setInstructionEditing} onPendingTextChange={setInstructionPending} />
        </SettingsSection>
      </PersistentSessionEditorArea>
      <PersistentSessionEditorArea name="account" title={PERSISTENT_EDITOR_AREAS.account}>
        <PersistentSessionSettingsFields section="account-model" {...fieldProps} quota={<Group title={translate('jobs:monitoring.headroom')}>
          {targetsPending ? <ActivityIndicator accessibilityLabel={translate('app-settings:persistentSessionViews.loadingAvailableQuota')} color={t.colors.accent} />
            : targetsError ? <ReadOnlyField label={translate('app-settings:persistentSessionViews.7DayQuotaLeft')} value={translate('persistent:usage.error')} />
              : quotaRows.length ? quotaRows.map((row) => <View key={row.key} style={{ gap: t.spacing.xs }}>
                <ReadOnlyField label={row.label} value={row.headroomLabel ?? translate('jobs:monitoring.noHistory')} />
                {row.metadata ? <Text style={{ ...t.foundation.typography.meta, color: t.colors.textMuted }}>{row.metadata}</Text> : null}
              </View>)
                : <ReadOnlyField label={translate('app-settings:persistentSessionViews.7DayQuotaLeft')} value={translate('jobs:monitoring.noHistory')} />}
        </Group>} />
      </PersistentSessionEditorArea>
      {session.persistent ? <PersistentSessionEditorArea name="display" title={PERSISTENT_EDITOR_AREAS.display}>
        <PersistentSessionSettingsFields section="display" {...fieldProps} />
      </PersistentSessionEditorArea> : null}
      <PersistentSessionEditorArea name="record" title={PERSISTENT_EDITOR_AREAS.record}>
        <PersistentSessionMonitoring serverUrl={serverUrl} sessionId={session.session_id} />
      </PersistentSessionEditorArea>
      <PersistentSessionEditorArea name="story" title={PERSISTENT_EDITOR_AREAS.story}>
        <SettingsSection id="persistent-session-story" title="" flattened>
          <View style={styles.group}><SessionStoryPanel sessionId={session.session_id} api={storyApi} mode="settings" /></View>
        </SettingsSection>
      </PersistentSessionEditorArea>
    </> : null}
    {!session && defaults && loaded ? <SettingsSection id="persistent-editor-groups" title="" flattened>
      <Group title={translate('app-settings:persistentSessionViews.sessionSettings')}>
        <Input label={translate('jobs:persistent.name')} value={draft.name} onChangeText={(name) => update({ name })} />
        {defaults ? <ReadOnlyField label={translate('jobs:dispatch.executionNode')} value={defaults.node_id} /> : null}
        {loadingTargets ? <ActivityIndicator color={t.colors.accent} /> : null}
        {nodeMissing ? <Text accessibilityRole="alert" style={styles.error}>{translate('jobs:persistent.unknownNode')}</Text> : null}
        {targetsError ? <View style={styles.block}><Text accessibilityRole="alert" style={styles.error}>{targetsError}</Text><Action label={translate('ui:common.retry')} onPress={() => setTargetsReload((value) => value + 1)} testID="persistent-targets-retry" /></View> : null}
        {defaultsNotice ? <Notice text={defaultsNotice} /> : null}
        <Field label={translate('agents:profile.label')}>
          <OptionRow label={translate('agents:profile.label')} selected={draft.agentId} options={agents.map((agent) => ({ id: agent.id, label: agent.name ?? agent.id }))} onSelect={(agentId) => update({ agentId })} emptyLabel={translate('app-settings:persistentSessionViews.noProfilesAreAvailable')} />
        </Field>
        <Field label={translate('jobs:common.defaultModel')}>
          <OptionRow label={translate('jobs:common.defaultModel')} selected={draft.modelPreset} options={presets.map((preset) => ({ id: preset.id, label: preset.label, available: preset.available, reason: formatModelPresetUnavailableReason(preset) }))} onSelect={chooseModel} emptyLabel={translate('app-settings:persistentSessionViews.noModelsAreAvailable')} />
        </Field>
        <PersistentModelEffortRow preset={presets.find((preset) => preset.id === draft.modelPreset)} value={draft.modelEffort} onSelect={(modelEffort) => update({ modelEffort })} />
        {modelError ? <Text accessibilityRole="alert" style={styles.error}>{modelError}</Text> : null}
        {!draft.modelPreset && !loadingTargets ? <Notice text={translate('app-settings:persistentSessionViews.chooseADefaultModelToSave')} /> : null}
      </Group>
      {defaults ? <Group title={translate('app-settings:persistentSessionViews.start')}>
        <Field label={translate('jobs:recurring.resultFolder')}>
          <OptionRow label={translate('ui:folder.label')} selected={draft.folderId} options={folders.map((folder) => ({ id: folder.id, label: folder.name }))} onSelect={(folderId) => update({ folderId })} emptyLabel={translate('app-settings:persistentSessionViews.noFoldersAreAvailable')} />
        </Field>
        <Input label={translate('jobs:persistent.firstMessage')} value={draft.firstMessage} multiline onChangeText={(firstMessage) => update({ firstMessage })} />
        <Text style={styles.help}>{translate('app-settings:persistentSessionViews.leaveBlankToStartWithTheServers')} {defaults.initial_instruction}</Text>
      </Group> : null}
    </SettingsSection> : null}
    {session ? <View style={styles.block}>
      <View style={styles.actions}><Action label={translate('jobs:persistent.release')} disabled={saving || loading || nodeMissing} onPress={confirmRelease} testID="persistent-session-release" /></View>
      <Text style={styles.help}>{translate('app-settings:persistentSessionViews.theSessionAndChatHistoryWillBe')}</Text>
    </View> : null}
  </View>;
}

export const PERSISTENT_EDITOR_AREAS = {
  get instructions() { return translate('jobs:instructions.title'); },
  get account() { return translate('jobs:persistent.accountAndModel'); },
  get display() { return translate('jobs:persistent.displayAndMotion'); },
  get record() { return translate('jobs:persistent.record'); },
  get story() { return translate('ui:session.sessionStory'); },
} as const;

function PersistentSessionEditorArea({ name, title, children }: {
  name: keyof typeof PERSISTENT_EDITOR_AREAS;
  title: string;
  children: ReactNode;
}) {
  const t = useTokens();
  return <View testID={`persistent-editor-area-${name}`} style={{ gap: t.spacing.sm }}>
    <Text accessibilityRole="header" style={{ ...t.foundation.typography.section, color: t.colors.textPrimary }}>{title}</Text>
    {children}
  </View>;
}
