import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert, type TextInput } from 'react-native';
import type { ContextBundle } from '../../../api/agentContextEndpoints';
import { createApiClient } from '../../../api/client';
import { translate } from '../../../i18n/appI18n';
import { readAdminFailure } from '../adminSettingsFailure';
import { focusElement } from '../agents/agentParts';
import { useSettingsSaveScope, type SettingsContextBundleDestination } from '../SettingsWorkspaceContext';
import { useAdminSetting } from '../useAdminSetting';

const NEW_BUNDLE: ContextBundle = { bundle_id: '', description: '', atom_contexts: [], version: 0 };
const VERSION_CONFLICT = 'context_bundle_version_conflict';

const withBundle = (bundles: ContextBundle[], saved: ContextBundle) =>
  [...bundles.filter(bundle => bundle.bundle_id !== saved.bundle_id), saved].sort((left, right) => left.bundle_id.localeCompare(right.bundle_id));

function failureText(cause: unknown, fallback: string) {
  const failure = readAdminFailure(cause);
  if (failure.referencedBy) return translate('agents:bundle.referencedBy', { profiles: failure.referencedBy.join(', ') });
  return failure.serverMessage ? failure.message : fallback;
}

interface RemoveFailure { bundleId: string; conflict: boolean; text: string }

/**
 * 서버 확정값은 읽은 번들 목록(번들마다 version), 내 편집은 고른 번들 하나의 초안이다.
 * 초안이 없으면(edit null) 화면은 확정값을 그린다. 대상을 바꾸는 길은 모두 버림 확인을 거친다.
 */
export function useContextBundleSettings({ serverUrl, visible, destination, setDestination }: {
  serverUrl: string;
  visible: boolean;
  destination: SettingsContextBundleDestination;
  setDestination(next: SettingsContextBundleDestination): void;
}) {
  const target = destination.kind === 'editor' ? destination.bundleId ?? '' : null;
  const [attempted, setAttempted] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeFailure, setRemoveFailure] = useState<RemoveFailure | null>(null);
  const [deleted, setDeleted] = useState(false);
  const created = useRef<string | null>(null);
  const idInput = useRef<TextInput>(null);
  // 새 번들을 저장해 ID가 생겨도 같은 편집이다. 그 밖에 대상이 바뀌면 key가 오른다.
  const [identity, setIdentity] = useState({ target, key: 0 });
  if (identity.target !== target) setIdentity({ target, key: identity.key + 1 });

  const setting = useAdminSetting<ContextBundle[], { edit: ContextBundle | null }>({
    serverUrl,
    active: visible,
    read: async api => (await api.listContextBundles()).bundles ?? [],
    write: async (api, bundles, { edit }) => {
      const { bundle_id, description, atom_contexts, version } = edit!;
      const saved = await api.putContextBundle(bundle_id.trim(), { description, atom_contexts, expected_version: version || null });
      if (!version) created.current = saved.bundle_id;
      return withBundle(bundles, saved);
    },
    toDraft: () => ({ edit: null }),
    isConflict: cause => readAdminFailure(cause).code === VERSION_CONFLICT,
    describeLoadError: () => translate('agents:bundle.loadError'),
    describeSaveError: cause => [failureText(cause, translate('agents:bundle.saveError'))],
  });
  const bundles = setting.payload;
  const stored = (bundleId: string | null) => bundles?.find(bundle => bundle.bundle_id === bundleId);
  // 새 번들을 저장한 직후, 목적지를 옮기기 전의 한 번도 저장된 번들을 그려 칸의 펼침이 남는다.
  const base = target === null ? null : target === '' ? stored(created.current) ?? NEW_BUNDLE : stored(target) ?? null;
  const value = base && (setting.draft?.edit ?? base);
  const isNew = target === '';
  const id = value?.bundle_id.trim() ?? '';
  const duplicate = isNew && !!id && !!bundles?.some(bundle => bundle.bundle_id === id);
  const idProblem = duplicate ? translate('app-settings:contextBundles.duplicateId')
    : isNew && attempted && !id ? translate('agents:bundle.idRequired') : null;

  useEffect(() => {
    if (!identity.key) return;
    setting.discard();
    setAttempted(false);
    setRemoveFailure(null);
  }, [identity.key]);
  useLayoutEffect(() => {
    const saved = created.current;
    if (!saved || !bundles?.some(bundle => bundle.bundle_id === saved)) return;
    created.current = null;
    if (target !== '') return;
    setIdentity({ target: saved, key: identity.key });
    setDestination({ kind: 'editor', bundleId: saved });
  }, [bundles]);
  // 되살린 목적지의 번들이 목록에 없으면 목록으로 돌아간다.
  useEffect(() => {
    if (visible && target && bundles && !base) setDestination({ kind: 'list' });
  }, [visible, target, bundles, base]);

  const save = async () => {
    if (!value || removing) return;
    if (isNew && !id) {
      setAttempted(true);
      focusElement(idInput);
      return;
    }
    if (duplicate) return;
    setRemoveFailure(null);
    setDeleted(false);
    await setting.save();
  };

  const remove = async ({ bundle_id, version }: ContextBundle) => {
    setRemoving(true);
    setRemoveFailure(null);
    try {
      await createApiClient(serverUrl).deleteContextBundle(bundle_id, version);
      setting.amend(current => current.filter(bundle => bundle.bundle_id !== bundle_id));
      setDeleted(true);
      setDestination({ kind: 'list' });
    } catch (cause) {
      setRemoveFailure({ bundleId: bundle_id, conflict: readAdminFailure(cause).code === VERSION_CONFLICT, text: failureText(cause, translate('agents:bundle.deleteError')) });
    } finally {
      setRemoving(false);
    }
  };

  const confirmDelete = (onCancel: () => void) => {
    if (!value || setting.saving || removing) return;
    const bundle = value;
    Alert.alert(
      translate('app-settings:contextBundles.deleteTitle', { bundleId: bundle.bundle_id }),
      translate('app-settings:contextBundles.deleteDetail'),
      [
        { text: translate('ui:common.cancel'), style: 'cancel', onPress: onCancel },
        { text: translate('agents:bundle.delete'), style: 'destructive', onPress: () => void remove(bundle) },
      ],
    );
  };

  useSettingsSaveScope('context-bundles', {
    dirty: setting.dirty,
    busy: setting.saving || removing,
    canSave: setting.canSave && !removing && !duplicate,
    save,
    discard: setting.discard,
  });

  return {
    setting, value, isNew, idProblem, idInput, identityKey: identity.key,
    busy: setting.saving || removing,
    removeFailure: removeFailure && removeFailure.bundleId === target ? removeFailure : null,
    deleted,
    dismissDeleted: () => setDeleted(false),
    change(next: Partial<ContextBundle>) {
      if (!value || !base) return;
      const edit = { ...value, ...next };
      setting.change(() => ({ edit: JSON.stringify(edit) === JSON.stringify(base) ? null : edit }));
    },
    confirmDelete,
  };
}

export type ContextBundleSettings = ReturnType<typeof useContextBundleSettings>;
