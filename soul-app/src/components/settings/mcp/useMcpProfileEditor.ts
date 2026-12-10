import { useRef, useState } from 'react';
import { Alert, type TextInput } from 'react-native';
import { isMcpVersionConflict, type McpConfig, type McpProfile } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import { createApiClient } from '../../../api/client';
import { translate } from '../../../i18n/appI18n';
import { focusElement } from '../agents/agentParts';
import { useSettingsSaveScope, type SettingsMcpDestination } from '../SettingsWorkspaceContext';
import { mcpRequestFailure, mcpWriteFailureText } from './mcpFailure';
import type { McpConfigSetting } from './useMcpConfig';

export type McpProfileDraft = Pick<McpProfile, 'id' | 'mcp_servers'> & { name: string; description: string };

const draftOf = (profile?: McpProfile): McpProfileDraft => ({
  id: profile?.id ?? '', name: profile?.name ?? '', description: profile?.description ?? '', mcp_servers: profile?.mcp_servers ?? [],
});
const fresh = (target: string) => ({ target, edit: null as McpProfileDraft | null, attempted: false, errors: [] as string[], conflict: null as string | null, saved: false });
const withProfile = (profiles: McpProfile[], saved: McpProfile) => profiles.some(item => item.id === saved.id)
  ? profiles.map(item => item.id === saved.id ? saved : item) : [...profiles, saved];

/**
 * 서버 확정값은 읽은 config, 내 편집은 고른 프로필 하나의 초안이다.
 * 초안이 없으면(edit null) 확정값을 그리므로 다시 읽어도 바뀐 초안만 남는다.
 */
export function useMcpProfileEditor({ serverUrl, setting, config, profileId, setDestination, onDeleted }: {
  serverUrl: string;
  setting: McpConfigSetting;
  config: McpConfig;
  profileId: string | undefined;
  setDestination(next: SettingsMcpDestination): void;
  onDeleted(): void;
}) {
  const target = profileId ?? '';
  const [state, setState] = useState(() => fresh(target));
  const [busy, setBusy] = useState(false);
  const idInput = useRef<TextInput>(null);
  const shownTarget = useRef(target);
  shownTarget.current = target;
  if (state.target !== target) setState(fresh(target));

  const base = config.profiles.find(item => item.id === profileId);
  const isNew = profileId === undefined;
  const value = state.edit ?? draftOf(base);
  const duplicate = isNew && config.profiles.some(item => item.id === value.id);
  const idProblem = duplicate ? translate('mcp:profileIdTaken')
    : isNew && state.attempted && !value.id.trim() ? translate('mcp:profileIdRequired') : null;
  const dirty = state.edit !== null;

  const change = (next: Partial<McpProfileDraft>) => {
    const edit = { ...value, ...next };
    setState({ ...state, edit: JSON.stringify(edit) === JSON.stringify(draftOf(base)) ? null : edit, errors: [], saved: false });
  };
  const toggleServer = (id: string) => {
    const stored = base?.mcp_servers ?? [];
    const chosen = value.mcp_servers.includes(id) ? value.mcp_servers.filter(item => item !== id) : [...value.mcp_servers, id];
    change({ mcp_servers: [...stored.filter(item => chosen.includes(item)), ...chosen.filter(item => !stored.includes(item))] });
  };
  const reread = async () => {
    if (!await setting.refresh()) setState(current => ({ ...current, errors: [translate('mcp:refreshFailed')] }));
    else setState(current => ({ ...current, conflict: null, errors: [] }));
  };
  const discard = () => {
    if (state.conflict) void setting.refresh();
    setState(fresh(target));
  };
  const fail = (cause: unknown, action: 'save' | 'delete', id: string) => {
    if (shownTarget.current !== target) return;
    const text = mcpWriteFailureText(cause, config, id, action);
    setState(current => isMcpVersionConflict(mcpRequestFailure(cause))
      ? { ...current, conflict: text, errors: [] } : { ...current, errors: [text] });
  };

  const save = async () => {
    if (busy) return;
    if (isNew && (!value.id.trim() || duplicate)) {
      setState({ ...state, attempted: true });
      focusElement(idInput);
      return;
    }
    const { id, name, description, mcp_servers } = value;
    setBusy(true);
    setState({ ...state, errors: [], saved: false });
    try {
      const response = await createApiClient(serverUrl).putMcpProfile(id, {
        name, description, mcp_servers, hosted_tools: base?.hosted_tools ?? [],
        ...(base ? { expected_version: base.version } : { expected_revision: config.current_revision }),
      });
      setting.amend(current => ({ ...current, current_revision: response.current_revision, profiles: withProfile(current.profiles, response.profile) }));
      if (shownTarget.current === target) {
        if (isNew) setDestination({ kind: 'profile', profileId: id });
        setState({ ...fresh(id), saved: true });
      }
      await setting.refresh();
    } catch (cause) {
      fail(cause, 'save', id);
    } finally {
      setBusy(false);
    }
  };

  const remove = async ({ id, version }: McpProfile) => {
    setBusy(true);
    setState(current => ({ ...current, errors: [], saved: false }));
    try {
      const response = await createApiClient(serverUrl).deleteMcpProfile(id, version);
      if (shownTarget.current === target) {
        setDestination({ kind: 'list', tab: 'profiles' });
        onDeleted();
      }
      setting.amend(current => ({ ...current, current_revision: response.current_revision, profiles: current.profiles.filter(item => item.id !== id) }));
      await setting.refresh();
    } catch (cause) {
      fail(cause, 'delete', id);
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = (onCancel: () => void) => {
    if (!base || busy) return;
    Alert.alert(translate('mcp:delete'), translate('mcp:confirmDelete', { id: base.id }), [
      { text: translate('mcp:cancel'), style: 'cancel', onPress: onCancel },
      { text: translate('mcp:delete'), style: 'destructive', onPress: () => void remove(base) },
    ]);
  };

  useSettingsSaveScope('mcp', { dirty, busy, canSave: dirty && !state.conflict && !busy, save, discard });

  return {
    base, isNew, value, idProblem, idInput, busy,
    errors: state.errors, conflict: state.conflict, saved: state.saved,
    change, toggleServer, reread, confirmDelete,
    /** 되돌리기가 서버 값을 바꿨으므로 초안을 버리고 다시 읽는다. */
    async restored() {
      setState(fresh(target));
      await setting.refresh();
    },
  };
}
