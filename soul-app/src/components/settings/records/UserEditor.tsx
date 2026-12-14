import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, Alert, findNodeHandle, Platform, Text, View } from 'react-native';

import { createApiClient } from '../../../api/client';
import type { AdminUsers, DashboardUser } from '../../../api/recordsSettingsEndpoints';
import { readAdminFailure } from '../adminSettingsFailure';
import { SettingsSaveResult } from '../SettingsAdminStates';
import { SettingsCheckRow } from '../SettingsCheckRow';
import { SettingsAction, SettingsField, SettingsFormGroup, SettingsInput, SettingsNotice, SettingsToggleRow, useSettingsFormStyles } from '../SettingsFormParts';
import { useSettingsReveal } from '../SettingsPageScroll';
import { SettingsSection } from '../SettingsSection';
import { useSettingsSaveScope } from '../SettingsWorkspaceContext';
import { useRecordsStyles } from './recordsStyles';

interface Draft { email: string; displayName: string; isAdmin: boolean; disabled: boolean; roleIds: string[] }

const toDraft = (user?: DashboardUser): Draft => ({
  email: user?.email ?? '', displayName: user?.displayName ?? '', isAdmin: user?.isAdmin ?? false, disabled: (user as (DashboardUser & { disabled?: boolean }) | undefined)?.disabled ?? false, roleIds: user?.roleIds ?? [],
});

const outcome = (errors: string[]) => ({ errors, conflict: false, saved: false, reload: () => undefined });

/** 사용자 하나를 만들거나 고친다. 저장은 바닥 저장 줄, 삭제는 확인 뒤 바로 실행한다. */
export function UserEditor({ flattened, serverUrl, email, data, onDone }: {
  flattened: boolean; serverUrl: string; email?: string; data: AdminUsers; onDone(): void;
}) {
  const { t: translate } = useTranslation();
  const styles = useRecordsStyles();
  const form = useSettingsFormStyles();
  const reveal = useSettingsReveal();
  const emailField = useRef<View>(null);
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
  const [emailMissing, setEmailMissing] = useState(false);
  const [deleteErrors, setDeleteErrors] = useState<string[]>([]);
  const saved = toDraft(user);
  const draft = edit ?? saved;
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const change = (patch: Partial<Draft>) => { setErrors([]); setEmailMissing(false); setEdit({ ...draft, ...patch }); };

  async function run(kind: 'save' | 'delete', request: () => Promise<unknown>, report: (errors: string[]) => void) {
    if (busy) return;
    setBusy(kind); setErrors([]); setEmailMissing(false); setDeleteErrors([]);
    try {
      await request();
      onDone();
    } catch (cause) {
      report([readAdminFailure(cause).message]);
      setBusy(null);
    }
  }
  function save() {
    if (!user && !draft.email.trim()) { setEmailMissing(true); return; }
    const body = { displayName: draft.displayName.trim() || null, isAdmin: draft.isAdmin, ...(user && draft.disabled !== saved.disabled ? { disabled: draft.disabled } : {}) };
    const api = createApiClient(serverUrl);
    return run('save', async () => {
      const rolesChanged = JSON.stringify(saved.roleIds) !== JSON.stringify(draft.roleIds);
      const profileChanged = draft.displayName !== saved.displayName || draft.isAdmin !== saved.isAdmin || draft.disabled !== saved.disabled;
      const target = user ?? (await api.createAdminUser({ email: draft.email.trim(), ...body })).user;
      if (user && profileChanged) await api.updateAdminUser(user.email, body);
      if (rolesChanged) await api.assignUserRoles(target.id, draft.roleIds);
    }, setErrors);
  }
  const confirmRemove = (target: string) => Alert.alert(translate('app-settings:recordsSettings.deleteUser'), translate('admin:users.confirmRemove', { email: target }), [
    { text: translate('ui:common.cancel'), style: 'cancel' },
    { text: translate('ui:common.delete'), style: 'destructive', onPress: () => void run('delete', () => createApiClient(serverUrl).deleteAdminUser(target), setDeleteErrors) },
  ]);

  useSettingsSaveScope('users', {
    dirty, busy: busy === 'save', canSave: !busy && (!user || dirty),
    save, discard: () => { setEdit(null); setErrors([]); setEmailMissing(false); },
  });

  if (email !== undefined && !user) return <SettingsNotice text={translate('admin:users.empty')} />;
  const toggle = (id: string) => change({
    roleIds: draft.roleIds.includes(id) ? draft.roleIds.filter(item => item !== id) : [...draft.roleIds, id],
  });

  return <View ref={editorRef} focusable testID="user-editor" accessibilityLabel={translate(user ? 'admin:users.edit' : 'admin:users.create')}>
    <SettingsSection id="user-editor" title={translate('settings:tabs.users.label')} flattened={flattened} fullWidthChildIndexes={[0, 1]}>
      <SettingsFormGroup title={translate(user ? 'admin:users.edit' : 'admin:users.create')}>
        <View ref={emailField} style={styles.field}>
          <SettingsInput testID="user-email" label={translate('admin:users.email')} value={draft.email} locked={Boolean(user)}
            keyboardType="email-address" autoCapitalize="none" autoCorrect={false} onChangeText={value => change({ email: value })} />
          {emailMissing ? <Text testID="user-email-error" accessibilityRole="alert" style={form.errorHelp}
            onLayout={() => { if (emailField.current) reveal(emailField.current); }}>{translate('app-settings:recordsSettings.emailRequired')}</Text> : null}
        </View>
        <SettingsInput testID="user-name" label={translate('admin:users.name')} value={draft.displayName} onChangeText={displayName => change({ displayName })} />
        <SettingsToggleRow testID="user-admin" label={translate('app-settings:recordsSettings.admin')} value={draft.isAdmin} divider={false}
          onValueChange={isAdmin => change({ isAdmin })} />
        {user ? <SettingsToggleRow testID="user-disabled" label={translate('admin:users.disabled', { defaultValue: 'Disabled' })} value={draft.disabled} divider={false}
          onValueChange={disabled => change({ disabled })} /> : null}
        <SettingsField label={translate('admin:users.roles', {defaultValue:'Roles'})}>
          <Text testID="user-role-access" style={styles.meta}>{draft.isAdmin ? translate('admin:users.adminAccess') : translate('admin:users.directRoles', {defaultValue:'Direct roles supplement group access.'})}</Text>
          {data.roles.length ? <View testID="user-roles">
            {data.roles.map((folder, index) => <SettingsCheckRow key={folder.id} testID={`user-role-${folder.id}`} label={folder.name}
              checked={draft.roleIds.includes(folder.id)} disabled={draft.isAdmin}
              divider={index < data.roles.length - 1} onPress={() => toggle(folder.id)} />)}
          </View> : <SettingsNotice text={translate('admin:users.noRoles', {defaultValue:'No roles available'})} />}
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
