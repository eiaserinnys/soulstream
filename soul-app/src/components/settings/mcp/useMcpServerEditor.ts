import { useRef, useState } from 'react';
import { Alert, type TextInput } from 'react-native';
import * as Crypto from 'expo-crypto';
import { isMcpVersionConflict, type Definition, type McpConfig, type McpServer, type McpServerIcon, type McpType } from '../../../../../packages/wire-schema/src/agent_profile_mcp';
import { newUnit, readDefinition, reference, writeDefinition, type DefinitionDraft, type Unit } from '../../../../../packages/wire-schema/src/agent_profile_mcp_definition';
import { createApiClient } from '../../../api/client';
import { translate } from '../../../i18n/appI18n';
import { focusElement } from '../agents/agentParts';
import { useSettingsSaveScope, type SettingsMcpDestination } from '../SettingsWorkspaceContext';
import { mcpRequestFailure, mcpWriteFailureText } from './mcpFailure';
import type { McpConfigSetting } from './useMcpConfig';

export type McpServerDraft = DefinitionDraft & {
  id: string;
  nodeScope: string[];
  nodeOverrides: Record<string, DefinitionDraft>;
  icon: McpServerIcon | null;
};
export type McpAddKind = Unit['kind'] | 'bearer';

const makeId = () => Crypto.randomUUID();
const definitionOf = (server?: McpServer) => server
  ? readDefinition({ type: server.type, config: server.config, name: server.name ?? undefined }, makeId)
  : readDefinition({ type: 'streamable_http', config: { url: '' } }, makeId);
const draftOf = (server: McpServer | undefined, nodeIds: string[]): McpServerDraft => ({
  ...definitionOf(server),
  id: server?.id ?? '',
  nodeScope: server?.node_scope ?? nodeIds,
  nodeOverrides: Object.fromEntries(Object.entries(server?.node_overrides ?? {}).map(([node, definition]) => [node, readDefinition(definition, makeId)])),
  icon: server?.icon ?? null,
});
const signature = (draft: McpServerDraft) => JSON.stringify({
  ...writeDefinition(draft), id: draft.id, node_scope: draft.nodeScope, node_overrides: writeOverrides(draft.nodeOverrides), icon: draft.icon,
});
export const writeOverrides = (overrides: Record<string, DefinitionDraft>): Record<string, Definition> =>
  Object.fromEntries(Object.entries(overrides).sort(([a], [b]) => a.localeCompare(b)).map(([node, draft]) => [node, writeDefinition(draft)]));
const REFERENCE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const fresh = (target: string) => ({ target, edit: null as McpServerDraft | null, attempted: false, errors: [] as string[], conflict: null as string | null, saved: false });
const withServer = (servers: McpServer[], saved: McpServer) => servers.some(item => item.id === saved.id)
  ? servers.map(item => item.id === saved.id ? saved : item) : [...servers, saved];

/** 값 행 하나가 저장을 막는 까닭. 앱은 참조가 아닌 값을 비밀로 만들지 않는다. */
function unitProblem(unit: Unit, secretNames: string[], storedUnits: Unit[]): string | null {
  if (!unit.name.trim()) return translate('mcp:valueNameRequired');
  const ref = reference(unit.value);
  if (ref.kind === 'literal' || !REFERENCE_NAME.test(ref.name)) return translate('app-settings:mcpSettings.referenceNameInvalid');
  if (ref.kind !== 'secret' || secretNames.includes(ref.name)) return null;
  const stored = storedUnits.find(item => item.id === unit.id);
  const storedRef = stored ? reference(stored.value) : null;
  return storedRef?.kind === 'secret' && storedRef.name === ref.name
    ? null : translate('app-settings:mcpSettings.storedSecretMissing', { name: ref.name });
}

/**
 * 서버 확정값은 읽은 config, 내 편집은 고른 서버 하나의 초안이다.
 * 초안이 없으면(edit null) 확정값을 그리므로 다시 읽어도 바뀐 초안만 남는다.
 */
export function useMcpServerEditor({ serverUrl, setting, config, serverId, setDestination, onDeleted, focusReference, onCreated }: {
  serverUrl: string;
  setting: McpConfigSetting;
  config: McpConfig;
  serverId: string | undefined;
  setDestination(next: SettingsMcpDestination): void;
  onDeleted(): void;
  focusReference?(index: number, node?: string): void;
  onCreated?(id: string): void;
}) {
  const target = serverId ?? '';
  const nodeIds = config.managed_nodes.map(node => node.node_id);
  const [state, setState] = useState(() => fresh(target));
  const [busy, setBusy] = useState(false);
  const idInput = useRef<TextInput>(null);
  const shownTarget = useRef(target);
  shownTarget.current = target;
  if (state.target !== target) setState(fresh(target));

  const base = config.servers.find(item => item.id === serverId);
  const isNew = serverId === undefined;
  const baseKey = `${serverId ?? ''}\u0000${base?.version ?? ''}\u0000${nodeIds.join('\u0000')}`;
  const baselineRef = useRef<{ key: string; draft: McpServerDraft } | null>(null);
  if (baselineRef.current?.key !== baseKey) baselineRef.current = { key: baseKey, draft: draftOf(base, nodeIds) };
  const baseline = baselineRef.current.draft;
  const baseSignature = signature(baseline);
  const value = state.edit ?? baseline;
  const duplicate = isNew && config.servers.some(item => item.id === value.id.trim());
  const idProblem = duplicate ? translate('mcp:serverIdTaken')
    : isNew && state.attempted && !value.id.trim() ? translate('mcp:serverIdRequired') : null;
  const dirty = state.edit !== null;
  const secretNames = config.secrets.map(secret => secret.name);
  const serializedOverrides = () => Object.fromEntries(Object.entries(writeOverrides(value.nodeOverrides)).map(([node, definition]) => [node,
    baseline.nodeOverrides[node] && JSON.stringify(definition) === JSON.stringify(writeDefinition(baseline.nodeOverrides[node]))
      ? base?.node_overrides[node] ?? definition : definition,
  ]));

  const change = (next: Partial<McpServerDraft>) => {
    const edit = { ...value, ...next };
    setState({ ...state, edit: signature(edit) === baseSignature ? null : edit, errors: [], saved: false });
  };
  const setUnits = (units: Unit[]) => change({ units });
  const addUnit = (kind: McpAddKind) => setUnits([...value.units, newUnit(
    kind === 'bearer' ? { kind: 'header', name: 'Authorization', value: 'Bearer {{secret:}}' }
      : { kind, name: '', value: kind === 'env' ? { env: '' } : '{{secret:}}' }, makeId,
  )]);
  const updateUnit = (id: string, changeUnit: (unit: Unit) => Unit) =>
    setUnits(value.units.map(unit => unit.id === id ? changeUnit(unit) : unit));
  const removeUnit = (id: string) => setUnits(value.units.filter(unit => unit.id !== id));
  const toggleNode = (nodeId: string) => {
    const checked = value.nodeScope.includes(nodeId);
    const nodeOverrides = { ...value.nodeOverrides };
    if (checked) delete nodeOverrides[nodeId];
    let nodeScope: string[];
    if (checked) nodeScope = value.nodeScope.filter(id => id !== nodeId);
    else {
      nodeScope = [...value.nodeScope];
      const stored = base?.node_scope ?? [];
      const at = stored.indexOf(nodeId);
      const later = at < 0 ? undefined : stored.slice(at + 1).find(id => nodeScope.includes(id));
      nodeScope.splice(later ? nodeScope.indexOf(later) : nodeScope.length, 0, nodeId);
    }
    change({ nodeScope, nodeOverrides });
  };
  const toggleOverride = (node: string) => {
    const nodeOverrides = { ...value.nodeOverrides };
    if (nodeOverrides[node]) delete nodeOverrides[node];
    else nodeOverrides[node] = baseline.nodeOverrides[node] ?? readDefinition(writeDefinition(value), makeId);
    change({ nodeOverrides });
  };
  const changeOverride = (node: string, next: Partial<DefinitionDraft>) =>
    change({ nodeOverrides: { ...value.nodeOverrides, [node]: { ...value.nodeOverrides[node], ...next } } });
  const validate = () => {
    const entries: [string | undefined, DefinitionDraft][] = [[undefined, value], ...value.nodeScope.flatMap(node => value.nodeOverrides[node] ? [[node, value.nodeOverrides[node]] as [string, DefinitionDraft]] : [])];
    for (const [node, draft] of entries) {
      const stored = node ? baseline.nodeOverrides[node]?.units ?? [] : baseline.units;
      const index = draft.units.findIndex(unit => unitProblem(unit, secretNames, stored) !== null);
      if (index >= 0) {
        setState(current => ({ ...current, attempted: true }));
        focusReference?.(index, node);
        return false;
      }
    }
    return true;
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
    if (!validate()) return;
    setBusy(true);
    setState({ ...state, errors: [], saved: false });
    try {
      const id = value.id.trim();
      const response = await createApiClient(serverUrl).putMcpServer(id, {
        ...writeDefinition(value), node_scope: value.nodeScope, node_overrides: serializedOverrides(), icon: value.icon,
        ...(base ? { expected_version: base.version } : { expected_revision: config.current_revision }),
      });
      setting.amend(current => ({ ...current, current_revision: response.current_revision, servers: withServer(current.servers, response.server) }));
      if (shownTarget.current === target) {
        if (isNew) { onCreated?.(id); setDestination({ kind: 'server', serverId: id }); }
        setState({ ...fresh(id), saved: true });
      }
      await setting.refresh();
    } catch (cause) {
      fail(cause, 'save', value.id.trim());
    } finally {
      setBusy(false);
    }
  };

  const remove = async ({ id, version }: McpServer) => {
    setBusy(true);
    setState(current => ({ ...current, errors: [], saved: false }));
    try {
      const response = await createApiClient(serverUrl).deleteMcpServer(id, version);
      if (shownTarget.current === target) {
        setDestination({ kind: 'list', tab: 'servers' });
        onDeleted();
      }
      setting.amend(current => ({ ...current, current_revision: response.current_revision, servers: current.servers.filter(item => item.id !== id) }));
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

  useSettingsSaveScope('mcp', { dirty, busy, canSave: (dirty || isNew) && !state.conflict && !busy, save, discard });

  return {
    base, isNew, value, dirty, validate, serializedOverrides, idProblem, idInput, busy, attempted: state.attempted,
    errors: state.errors, conflict: state.conflict, saved: state.saved,
    change, setType: (type: McpType) => change({ type }), addUnit, updateUnit, removeUnit, toggleNode, toggleOverride, changeOverride, reread, confirmDelete,
    unitProblem: (unit: Unit, node?: string) => state.attempted ? unitProblem(unit, secretNames, node ? baseline.nodeOverrides[node]?.units ?? [] : baseline.units) : null,
    /** 되돌리기가 서버 값을 바꿨으므로 초안을 버리고 다시 읽는다. */
    async restored() {
      setState(fresh(target));
      await setting.refresh();
    },
  };
}
