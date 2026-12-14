import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { AccessibilityInfo, findNodeHandle, Platform, ScrollView, View } from 'react-native';

import type { AdminUsers, DashboardUser } from '../../../api/recordsSettingsEndpoints';
import { translate as appTranslate } from '../../../i18n/appI18n';
import { useDuoSideBand } from '../../../navigation/duoSideBand';
import { useTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { StatusChip } from '../../StatusChip';
import { readAdminFailure } from '../adminSettingsFailure';
import { SettingsLoadState } from '../SettingsAdminStates';
import { SettingsAction, SettingsFormGroup, SettingsListHeader, SettingsListRow, SettingsNotice, settingsPanelPage } from '../SettingsFormParts';
import { SettingsPageScroll } from '../SettingsPageScroll';
import { SettingsSection } from '../SettingsSection';
import { useSettingsWorkspace, type SettingsUserDestination } from '../SettingsWorkspaceContext';
import { useAdminSetting, type AdminSetting } from '../useAdminSetting';
import { useRecordsStyles } from './recordsStyles';
import { UserEditor } from './UserEditor';

interface Props { flattened: boolean; serverUrl: string; active: boolean }

export function UsersSettingsSection(props: Props) {
  return <Users key={props.serverUrl} {...props} />;
}

function Users({ flattened, serverUrl, active }: Props) {
  const t = useTokens();
  const styles = useRecordsStyles();
  const workspace = useSettingsWorkspace();
  const destination: SettingsUserDestination = workspace?.destinations.users ?? { kind: 'list' };
  const opener = useRef<View | null>(null);
  const previousDestination = useRef(destination.kind);
  useEffect(() => {
    const returning = previousDestination.current === 'editor' && destination.kind === 'list';
    previousDestination.current = destination.kind;
    if (!returning) return;
    const frame = requestAnimationFrame(() => {
      if (Platform.OS === 'web') (opener.current as unknown as HTMLElement | null)?.focus();
      else { const node = findNodeHandle(opener.current); if (node != null) AccessibilityInfo.setAccessibilityFocus(node); }
    });
    return () => cancelAnimationFrame(frame);
  }, [destination.kind]);
  const users = useAdminSetting<AdminUsers, AdminUsers>({
    serverUrl, active: active && (workspace?.screenActive ?? true),
    read: api => api.getAdminUsers(),
    toDraft: payload => payload,
    describeLoadError: cause => `${appTranslate('admin:users.loadError')}\n${readAdminFailure(cause).message}`,
  });
  const open = (email: string | undefined, target: View | null) => { opener.current = target; workspace?.setDestination('users', { kind: 'editor', email }); };
  const done = () => { users.reload(); workspace?.setDestination('users', { kind: 'list' }); };

  return <View testID="users-panel" style={{ flex: 1, minHeight: 0 }}>
    <ScrollView {...settingsPanelPage(t, destination.kind !== 'list')} testID="settings-users-list-scroll">
      <UserList flattened={flattened} setting={users} data={users.payload} onOpen={open} />
    </ScrollView>
    {destination.kind === 'editor' ? <SettingsPageScroll key={destination.email ?? ''} {...settingsPanelPage(t, false)} testID="settings-users-editor-scroll">
      {users.payload
        ? <UserEditor flattened={flattened} serverUrl={serverUrl} email={destination.email} data={users.payload} onDone={done} />
        : <SettingsLoadState setting={users} testID="user-editor" loadingStyle={styles.loading} />}
    </SettingsPageScroll> : null}
  </View>;
}

function UserList({ flattened, setting, data, onOpen }: { flattened: boolean; setting: AdminSetting; data: AdminUsers | null; onOpen(email: string | undefined, target: View | null): void }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useRecordsStyles();
  const addRef = useRef<View>(null);
  const rowRefs = useRef<Record<string, View | null>>({});
  const duo = useDuoSideBand();
  const folders = new Map(data?.folders.map(folder => [folder.id, folder.name]));
  const summary = (user: DashboardUser) => `${translate('admin:users.folders')} · ${user.isAdmin || !user.allowedFolderIds.length
    ? translate('admin:users.all')
    : user.allowedFolderIds.map(id => folders.get(id) ?? translate('admin:users.deletedFolder')).join(', ')}`;

  return <SettingsSection id="users" title={translate('settings:tabs.users.label')} flattened={flattened} fullWidthChildIndexes={[0]}>
    <SettingsFormGroup>
      {setting.loadError ? <SettingsLoadState setting={setting} testID="users" retryLabel={translate('ui:common.retry')} /> : <>
        <SettingsListHeader title={translate('admin:users.title')} help={translate('admin:users.description')}>
          {duo ? null : <SettingsAction actionRef={addRef} testID="user-add" label={translate('admin:users.add')} onPress={() => onOpen(undefined, addRef.current)} />}
        </SettingsListHeader>
        {!data ? <FrameLoading testID="users-loading" inline style={styles.loading} text={translate('admin:users.loading')} />
          : !data.users.length ? <SettingsNotice text={translate('admin:users.empty')} />
            : <View>
              {data.users.map((user, index) => <SettingsListRow key={user.email} rowRef={node => { rowRefs.current[user.email] = node; }} testID={`user-row-${user.email}`} title={user.email}
                badge={user.isAdmin ? <StatusChip flush size="small" color={t.colors.textSecondary} tint={t.colors.textMuted} label={translate('app-settings:recordsSettings.admin')} /> : undefined}
                metaLines={[...(user.displayName ? [user.displayName] : []), summary(user)]}
                divider={index < data.users.length - 1} onPress={() => onOpen(user.email, rowRefs.current[user.email] ?? null)} />)}
            </View>}
      </>}
    </SettingsFormGroup>
  </SettingsSection>;
}
