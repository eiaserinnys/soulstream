import { useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';
import {
  changesByTab, isAgentTabEnabled, newProfileDraft, profileBody, profileDraft,
  type AgentProfile, type ProfileDraft, type ProfileTab, type TabChanges,
} from '../../../../../packages/wire-schema/src/agent_profile';
import { createApiClient } from '../../../api/client';
import { translate } from '../../../i18n/appI18n';
import { useAgentPortraitResolver, useAgentPortraitStore } from '../../../store/agentPortraitStore';
import { useAuthStore } from '../../../store/authStore';
import { readAdminFailure } from '../adminSettingsFailure';
import { useSettingsSaveScope, type SettingsAgentsDestination } from '../SettingsWorkspaceContext';
import { pickPortrait, type PortraitFile } from './agentPortraitDraft';
import { useAgentMcp } from './useAgentMcp';
import { agentFailureText, type AgentDirectory } from './useAgentDirectory';

export type AgentEditorTab = ProfileTab;
interface Editing { key: string; draft: ProfileDraft; saved: ProfileDraft }
interface PortraitEdit { file: PortraitFile | null; remove: boolean; problem: string | null }
const NO_PORTRAIT_EDIT: PortraitEdit = { file: null, remove: false, problem: null };

const editorKey = (destination: SettingsAgentsDestination) => destination.kind !== 'editor' ? null
  : destination.agentId ? `profile:${destination.agentId}`
    : destination.nodeAgentId ? `node:${destination.nodeAgentId}` : 'new';

const editingOf = (profile: AgentProfile): Editing =>
  ({ key: `profile:${profile.agent_id}`, draft: profileDraft(profile), saved: profileDraft(profile) });

export function useSavedPortraitUrl() {
  const ready = useAgentPortraitStore(state => state.ready);
  const portraits = useAgentPortraitResolver();
  return (agentId: string, hinted: boolean) => agentId && (ready || hinted) ? portraits.forAgent(agentId) : '';
}

export function useAgentEditor({ serverUrl, visible, directory, destination, setDestination }: {
  serverUrl: string;
  visible: boolean;
  directory: AgentDirectory;
  destination: SettingsAgentsDestination;
  setDestination(next: SettingsAgentsDestination): void;
}) {
  const targetKey = editorKey(destination);
  const agentId = destination.kind === 'editor' ? destination.agentId : undefined;
  const nodeAgentId = destination.kind === 'editor' ? destination.nodeAgentId : undefined;
  const savedPortraitUrl = useSavedPortraitUrl();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [portrait, setPortrait] = useState<PortraitEdit>(NO_PORTRAIT_EDIT);
  const [tab, setTab] = useState<AgentEditorTab>('overview');
  const [validateBindings, setValidateBindings] = useState(false);
  const [bindingFocus, setBindingFocus] = useState(0);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [conflict, setConflict] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const keyRef = useRef<string | null>(null);
  const revision = useRef(0);
  const stale = useRef(false);

  const current = editing && editing.key === targetKey ? editing : null;
  const draft = current?.draft ?? null;
  const isNew = targetKey === 'new';
  const portraitChanged = !!portrait.file || portrait.remove;
  const profileChanges: TabChanges = nodeAgentId ? (portraitChanged ? { overview: 1 } : {})
    : current ? changesByTab(current.draft, current.saved, portraitChanged) : {};
  const loading = !!agentId && !current;
  const visibleTab: AgentEditorTab = isAgentTabEnabled(tab, { nodeAgent: !!nodeAgentId, isNew }) ? tab : 'overview';
  const mcp = useAgentMcp({
    serverUrl,
    agentId: nodeAgentId ?? (draft?.version ? draft.agent_id : ''),
    active: visible && (visibleTab === 'mcp' || visibleTab === 'nodes') && !loading,
  });
  const changes: TabChanges = mcp.changeCount ? { ...profileChanges, mcp: mcp.changeCount } : profileChanges;
  const dirty = Object.keys(changes).length > 0;
  const saveBlocked = mcp.conflict && Object.keys(profileChanges).length === 0;

  const clearEdits = () => { setPortrait(NO_PORTRAIT_EDIT); setErrors([]); setConflict(false); setNotice(null); setValidateBindings(false); setBindingFocus(0); mcp.discard(); };
  const refreshPortraits = () => useAgentPortraitStore.getState().refresh(serverUrl, useAuthStore.getState().jwt ?? '');

  const read = async (id: string) => {
    const request = ++revision.current;
    try {
      const profile = await createApiClient(serverUrl).getAgentProfile(id);
      if (request !== revision.current) return;
      setEditing(editingOf(profile));
      clearEdits();
    } catch (cause) {
      if (request === revision.current) setErrors([agentFailureText(cause, translate('agents:profile.loadError'))]);
    }
  };

  const open = () => {
    const changed = keyRef.current !== targetKey;
    keyRef.current = targetKey;
    if (changed) {
      ++revision.current;
      clearEdits();
      setTab('overview');
      if (targetKey === 'new') {
        const empty = newProfileDraft();
        setEditing({ key: 'new', draft: empty, saved: structuredClone(empty) });
      } else setEditing(null);
    }
    if (agentId) void read(agentId);
  };

  useEffect(() => {
    if (!visible) { stale.current = true; return; }
    if (keyRef.current !== targetKey || (stale.current && !dirty && !saving)) open();
    stale.current = false;
  }, [visible, targetKey]);
  // 탭을 지정해 연 목적지. 대상이 바뀌며 개요로 돌린 뒤에 적용해야 하므로 위 effect 다음에 둔다.
  useEffect(() => {
    if (destination.kind === 'editor' && destination.tab) setTab(destination.tab);
  }, [destination]);

  const savePortrait = async (id: string, hinted: boolean): Promise<boolean | null> => {
    const api = createApiClient(serverUrl);
    if (portrait.file) {
      await api.putAgentPortrait(id, { data_base64: portrait.file.base64, mime: portrait.file.mime });
      await refreshPortraits();
      return true;
    }
    if (portrait.remove && savedPortraitUrl(id, hinted)) {
      await api.deleteAgentPortrait(id);
      await refreshPortraits();
      return false;
    }
    return null;
  };

  const portraitFailure = (cause: unknown) =>
    agentFailureText(cause, translate(portrait.file ? 'agents:portrait.saveError' : 'agents:portrait.deleteError'));

  const saveNodeAgent = async (id: string) => {
    setSaving(true);
    try {
      await savePortrait(id, !!directory.nodeAgents.find(agent => agent.id === id)?.hasPortrait);
      setPortrait(NO_PORTRAIT_EDIT);
      if (!await mcp.save()) return;
      setNotice(translate(portraitChanged ? 'agents:portrait.saved' : 'mcp:connectionSaved'));
    } catch (cause) {
      setErrors([portraitFailure(cause)]);
    } finally {
      setSaving(false);
    }
  };

  const save = async () => {
    if (saving || conflict) return;
    setErrors([]);
    setNotice(null);
    if (nodeAgentId) return saveNodeAgent(nodeAgentId);
    if (!draft) return;
    const id = draft.agent_id.trim();
    if (!id || !draft.name.trim()) {
      setTab('overview');
      setErrors([translate('agents:profile.required')]);
      return;
    }
    if (draft.node_bindings.some(({ node_id, workspace_dir }) => !node_id.trim() || !workspace_dir.trim())) {
      setTab('nodes');
      setValidateBindings(true);
      setBindingFocus(count => count + 1);
      return;
    }
    setValidateBindings(false);
    setSaving(true);
    try {
      let profile: AgentProfile;
      try {
        const body = profileBody(draft);
        // 앱은 덮어쓰기를 고치지 않는다. 키를 빼면 서버가 저장된 덮어쓰기를 그대로 둔다.
        profile = await createApiClient(serverUrl).putAgentProfile(id, { ...body, node_bindings: body.node_bindings.map(({ node_id, workspace_dir }) => ({ node_id, workspace_dir })) });
      } catch (cause) {
        const failure = readAdminFailure(cause);
        if (failure.status === 409 || failure.code === 'agent_profile_version_conflict') setConflict(true);
        else setErrors([failure.serverMessage ? failure.message : translate('agents:profile.saveError')]);
        return;
      }
      directory.upsert(profile);
      setEditing(editingOf(profile));
      if (isNew) {
        keyRef.current = `profile:${profile.agent_id}`;
        setDestination({ kind: 'editor', agentId: profile.agent_id });
      }
      try {
        const hasPortrait = await savePortrait(profile.agent_id, profile.has_portrait);
        if (hasPortrait !== null) directory.upsert({ ...profile, has_portrait: hasPortrait });
        if (hasPortrait !== null) setEditing(editingOf({ ...profile, has_portrait: hasPortrait }));
        setPortrait(NO_PORTRAIT_EDIT);
        if (!await mcp.save()) return;
        setNotice(translate('agents:profile.saved'));
      } catch (cause) {
        setErrors([portraitFailure(cause)]);
      }
    } finally {
      setSaving(false);
    }
  };

  const discard = () => {
    if (conflict && agentId) { void read(agentId); return; }
    setEditing(value => value && { ...value, draft: structuredClone(value.saved) });
    clearEdits();
  };

  const deleteAgent = async (target: ProfileDraft) => {
    setSaving(true);
    setErrors([]);
    try {
      if (target.version) {
        await createApiClient(serverUrl).deleteAgentProfile(target.agent_id, target.version);
        directory.remove(target.agent_id);
      }
      setEditing(null);
      clearEdits();
      setDestination({ kind: 'list' });
    } catch (cause) {
      const failure = readAdminFailure(cause);
      if (failure.status === 409 || failure.code === 'agent_profile_version_conflict') setConflict(true);
      else setErrors([failure.serverMessage ? failure.message : translate('agents:editor.deleteError')]);
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = () => {
    if (!current || saving || conflict) return;
    const target = current.draft;
    Alert.alert(
      translate('agents:editor.deleteTitle', { name: current.saved.name || translate('agents:editor.newAgent') }),
      translate(target.version ? 'agents:editor.deleteDetail' : 'agents:editor.deleteDraftDetail'),
      [
        { text: translate('ui:common.cancel'), style: 'cancel' },
        { text: translate('agents:editor.deleteConfirm'), style: 'destructive', onPress: () => void deleteAgent(target) },
      ],
    );
  };

  useSettingsSaveScope('agents', {
    dirty,
    busy: saving,
    canSave: dirty && !conflict && !loading && !saveBlocked,
    save,
    discard,
  });

  return {
    targetKey, nodeAgentId, isNew, draft, saved: current?.saved ?? null, loading, changes, tab: visibleTab, setTab,
    mcp, validateBindings, bindingFocus, consumeBindingFocus: () => setBindingFocus(0), tabEnabled: (candidate: AgentEditorTab) => isAgentTabEnabled(candidate, { nodeAgent: !!nodeAgentId, isNew }),
    saving, errors, conflict, notice, portrait, savedPortraitUrl,
    change(next: Partial<ProfileDraft>) {
      setEditing(value => value && { ...value, draft: { ...value.draft, ...next } });
      setNotice(null);
    },
    async choosePortrait() {
      const key = keyRef.current;
      const picked = await pickPortrait();
      if (!picked || key !== keyRef.current) return;
      setNotice(null);
      setPortrait('file' in picked ? { ...NO_PORTRAIT_EDIT, file: picked.file } : { ...NO_PORTRAIT_EDIT, problem: picked.problem });
    },
    toggleRemovePortrait() {
      setNotice(null);
      setPortrait(value => ({ ...NO_PORTRAIT_EDIT, remove: !value.remove }));
    },
    reload: () => { if (agentId) { void directory.reload(); void read(agentId); } },
    confirmDelete,
  };
}

export type AgentEditor = ReturnType<typeof useAgentEditor>;
