import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, Alert, findNodeHandle, Platform, Text, View } from 'react-native';

import { createApiClient } from '../../../api/client';
import type { AdminUsers, DashboardUser } from '../../../api/recordsSettingsEndpoints';
import { readAdminFailure } from '../adminSettingsFailure';
import { SettingsSaveResult } from '../SettingsAdminStates';
import { SettingsCheckRow } from '../SettingsCheckRow';
import { SettingsAction, SettingsField, SettingsFormGroup, SettingsInput, SettingsNotice, SettingsToggleRow } from '../SettingsFormParts';
import { SettingsSection } from '../SettingsSection';
import { useSettingsSaveScope } from '../SettingsWorkspaceContext';
import { useRecordsStyles } from './recordsStyles';

interface Draft { email: string; displayName: string; isAdmin: boolean; disabled: boolean; roleIds: string[] }

const toDraft = (user?: DashboardUser): Draft => ({
  email: user?.email ?? '', displayName: user?.displayName ?? '', isAdmin: user?.isAdmin ?? false, disabled: (user as (DashboardUser & { disabled?: boolean }) | undefined)?.disabled ?? false, roleIds: user?.roleIds ?? [],
});

const outcome = (errors: string[]) => ({ errors, conflict: false, saved: false, reload: () => undefined });

/** 기존 사용자를 편집한다. 저장은 바닥 저장 줄, 삭제는 확인 뒤 바로 실행한다. */
export function UserEditor({ flattened, serverUrl, email, data, onDone }: {
  flattened: boolean; serverUrl: string; email?: string; data: AdminUsers; onDone(): void;
}) {
  const { t: translate } = useTranslation();
  const styles = useRecordsStyles();
  const editorRef = useRef<View>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (Platform.OS === 'web') (editorRef.current as unknown as HTMLElement | null)?.focus();
      else { const node = findNodeHandle(editorRef.current); if (node != null) AccessibilityInfo.setAccessibilityFocus(node); }
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const user = email === undefined ? undefined : data.users.find(item => item.email === email);
  const [edit, setEdit] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [deleteErrors, setDeleteErrors] = useState<string[]>([]);
  const saved = toDraft(user);
  const draft = edit ?? saved;
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const change = (patch: Partial<Draft>) => { setErrors([]); setEdit({ ...draft, ...patch }); };

  async function run(kind: 'save' | 'delete', request: () => Promise<unknown>, report: (errors: string[]) => void) {
    if (busy) return;
    setBusy(kind); setErrors([]); setDeleteErrors([]);
    try {
      if (await request() === false) {
        setBusy(null);
        return;
      }
      onDone();
    } catch (cause) {
      const message = readAdminFailure(cause).message; report([message === 'LEGACY_SERVICE_ACCESS_ENABLED' ? translate('admin:users.legacy') : message]);
      setBusy(null);
    }
  }
  function save() {
    if (!user) return;
    const body = { displayName: draft.displayName.trim() || null, isAdmin: draft.isAdmin, ...(draft.disabled !== saved.disabled ? { disabled: draft.disabled } : {}) };
    const api = createApiClient(serverUrl);
    return run('save', async () => {
      const rolesChanged = JSON.stringify(saved.roleIds) !== JSON.stringify(draft.roleIds);
      const profileChanged = draft.displayName !== saved.displayName || draft.isAdmin !== saved.isAdmin || draft.disabled !== saved.disabled;
      if (profileChanged) await api.updateAdminUser(user.email, body);
      if (!rolesChanged) return;
      try {
        await api.assignUserRoles(user.id, draft.roleIds);
      } catch (cause) {
        if (!readAdminFailure(cause).permissionContradictions) throw cause;
        const message = translate('admin:contradictions.confirmRoles');
        const confirmed = Platform.OS === 'web' ? window.confirm(message) : await new Promise<boolean>(resolve => {
          Alert.alert(translate('settings:tabs.contradictions.label'), message, [
            { text: translate('ui:common.cancel'), style: 'cancel', onPress: () => resolve(false) },
            { text: translate('admin:contradictions.confirm'), onPress: () => resolve(true) },
          ], { cancelable: true, onDismiss: () => resolve(false) });
        });
        if (!confirmed) return profileChanged ? undefined : false;
        await api.assignUserRoles(user.id, draft.roleIds, true);
      }
    }, setErrors);
  }
  const confirmRemove = (target: string) => Alert.alert(translate('app-settings:recordsSettings.deleteUser'), translate('admin:users.confirmRemove', { email: target }), [
    { text: translate('ui:common.cancel'), style: 'cancel' },
    { text: translate('ui:common.delete'), style: 'destructive', onPress: () => void run('delete', () => createApiClient(serverUrl).deleteAdminUser(target), setDeleteErrors) },
  ]);

  useSettingsSaveScope('users', {
    dirty, busy: busy === 'save', canSave: !busy && dirty,
    save, discard: () => { setEdit(null); setErrors([]); },
  });

  if (!user) return <SettingsNotice text={translate('admin:users.empty')} />;
  const toggle = (id: string) => change({
    roleIds: draft.roleIds.includes(id) ? draft.roleIds.filter(item => item !== id) : [...draft.roleIds, id],
  });

  return <View ref={editorRef} focusable testID="user-editor" accessibilityLabel={translate('admin:users.edit')}>
    <SettingsSection id="user-editor" title={translate('settings:tabs.users.label')} flattened={flattened} fullWidthChildIndexes={[0, 1]}>
      <SettingsFormGroup title={translate('admin:users.edit')}>
        <SettingsInput testID="user-email" label={translate('admin:users.email')} value={draft.email} locked onChangeText={() => {}} />
        <SettingsInput testID="user-name" label={translate('admin:users.name')} value={draft.displayName} onChangeText={displayName => change({ displayName })} />
        <SettingsToggleRow testID="user-admin" label={translate('app-settings:recordsSettings.admin')} value={draft.isAdmin} divider={false}
          onValueChange={isAdmin => change({ isAdmin })} />
        {user ? <SettingsToggleRow testID="user-disabled" label={translate('admin:users.disabled', { defaultValue: 'Disabled' })} value={draft.disabled} divider={false}
          onValueChange={disabled => change({ disabled })} /> : null}
        <SettingsField label={translate('admin:users.roles')}>
          <Text testID="user-role-access" style={styles.meta}>{draft.isAdmin ? translate('admin:users.adminAccess') : translate('admin:users.directRoles')}</Text>
          {data.roles.length ? <View testID="user-roles">
            {data.roles.map((folder, index) => <SettingsCheckRow key={folder.id} testID={`user-role-${folder.id}`} label={folder.name}
              checked={draft.roleIds.includes(folder.id)} disabled={draft.isAdmin}
              divider={index < data.roles.length - 1} onPress={() => toggle(folder.id)} />)}
          </View> : <SettingsNotice text={translate('admin:users.noRoles')} />}
        </SettingsField>
        <SettingsSaveResult setting={outcome(errors)} testID="user-editor" />
      </SettingsFormGroup>
      {user ? <SettingsFormGroup>
        <View style={styles.line}>
          <SettingsAction testID="user-delete" label={translate('app-settings:recordsSettings.deleteUser')} busy={busy === 'delete'}
            blocked={busy === 'save'} onPress={() => confirmRemove(user.email)} />
        </View>
        <SettingsSaveResult setting={outcome(deleteErrors)} testID="user-delete" />
      </SettingsFormGroup> : null}
    </SettingsSection>
  </View>;
}
