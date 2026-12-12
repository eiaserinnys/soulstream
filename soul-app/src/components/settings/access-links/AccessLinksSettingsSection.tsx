import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, View } from 'react-native';

import type { AccessLinkDto } from '../../../api/accessLinksEndpoints';
import type { PersistentSessionResource } from '../../../api/persistentSessionEndpoints';
import { translate as appTranslate } from '../../../i18n/appI18n';
import { useTokens } from '../../../theme';
import { readAdminFailure } from '../adminSettingsFailure';
import { SettingsLoadState } from '../SettingsAdminStates';
import { SettingsPageScroll } from '../SettingsPageScroll';
import { settingsPanelPage } from '../SettingsFormParts';
import { useSettingsWorkspace, type SettingsAccessLinkDestination } from '../SettingsWorkspaceContext';
import { useAdminSetting } from '../useAdminSetting';
import { AccessLinkEditor } from './AccessLinkEditor';
import { AccessLinkList } from './AccessLinkList';
import { focusSoon } from '../connections/focus';

interface Props { flattened: boolean; serverUrl: string; active: boolean }
/** 링크 목록과 영구 세션 목록. 세션 목록을 못 읽어도 목록은 그리고 대상은 ID로 보인다. */
export interface AccessLinksData { links: AccessLinkDto[]; sessions: PersistentSessionResource[] | null }

export function AccessLinksSettingsSection(props: Props) {
  return <AccessLinks key={props.serverUrl} {...props} />;
}

function AccessLinks({ flattened, serverUrl, active }: Props) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const workspace = useSettingsWorkspace();
  const destination: SettingsAccessLinkDestination = workspace?.destinations.accessLinks ?? { kind: 'list' };
  const setting = useAdminSetting<AccessLinksData, AccessLinksData>({
    serverUrl, active: active && (workspace?.screenActive ?? true),
    read: async api => {
      const [links, sessions] = await Promise.all([api.listAccessLinks(), api.listPersistentSessions().then(result => result.sessions, () => null)]);
      return { links, sessions };
    },
    toDraft: payload => payload,
    describeLoadError: cause => `${appTranslate('webhooks:access.loadError')}\n${readAdminFailure(cause).message}`,
  });
  const addButton = useRef<View>(null);
  const editing = destination.kind === 'editor';
  const wasEditing = useRef(editing);
  const setDestination = workspace?.setDestination;

  useEffect(() => {
    if (wasEditing.current && !editing) { void setting.refresh(); focusSoon(() => addButton.current); }
    wasEditing.current = editing;
  }, [editing]);
  // 다른 항목으로 옮기면 1회 값을 쥔 만들기 화면을 떠난 것이다.
  useEffect(() => { if (!active && editing) setDestination?.('accessLinks', { kind: 'list' }); }, [active, editing, setDestination]);

  const open = () => setDestination?.('accessLinks', { kind: 'editor' });
  const done = () => setDestination?.('accessLinks', { kind: 'list' });
  return <View testID="access-links-panel" style={{ flex: 1, minHeight: 0 }}>
    <ScrollView {...settingsPanelPage(t, editing)} testID="settings-access-links-list-scroll">
      <AccessLinkList flattened={flattened} setting={setting} data={setting.payload} addRef={addButton} onAdd={open} />
    </ScrollView>
    {editing ? <SettingsPageScroll {...settingsPanelPage(t, false)} testID="settings-access-links-editor-scroll">
      {setting.payload
        ? <AccessLinkEditor flattened={flattened} serverUrl={serverUrl} sessions={setting.payload.sessions} onDone={done} />
        : <SettingsLoadState setting={setting} testID="access-link-editor" retryLabel={translate('webhooks:common.retry')} />}
    </SettingsPageScroll> : null}
  </View>;
}
