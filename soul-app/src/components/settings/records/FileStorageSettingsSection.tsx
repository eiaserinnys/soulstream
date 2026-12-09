import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, TouchableOpacity, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { useTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { SettingsSaveResult } from '../SettingsAdminStates';
import { SettingsAction, SettingsFormGroup, SettingsInput, SettingsToggleRow, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsSection } from '../SettingsSection';
import { useSettingsSaveScope, useSettingsWorkspace } from '../SettingsWorkspaceContext';
import { useRecordsStyles } from './recordsStyles';
import { useStorageSection, type StorageOutcome } from './useStorageSection';

interface Props { flattened: boolean; serverUrl: string; active: boolean }
type Storage = ReturnType<typeof useStorageSection>;

const FIELDS = [
  ['endpoint', 'Endpoint', 'admin:storage.endpointHint'],
  ['bucket', 'Bucket', 'admin:storage.bucketHint'],
  ['accessKeyId', 'Access Key ID', 'admin:storage.accessKeyIdHint'],
  ['secretAccessKey', 'Secret Access Key', 'admin:storage.secretAccessKeyHint'],
] as const;

export function FileStorageSettingsSection(props: Props) {
  return <FileStorage key={props.serverUrl} {...props} />;
}

/** 두 구역은 판을 따로 갖고, 바닥 저장 줄 하나가 바뀐 구역만 저장한다. */
function FileStorage({ flattened, serverUrl, active }: Props) {
  const { t: translate } = useTranslation();
  const workspace = useSettingsWorkspace();
  const visible = active && (workspace?.screenActive ?? true);
  const board = useStorageSection(serverUrl, 'board', visible);
  const attachment = useStorageSection(serverUrl, 'attachment', visible);
  const dirty = board.dirty || attachment.dirty;
  const busy = board.saving || attachment.saving;
  useSettingsSaveScope('file-storage', {
    dirty, busy, canSave: dirty && !busy,
    save: async () => { await board.save(); await attachment.save(); },
    discard: () => { board.discard(); attachment.discard(); },
  });

  return <View testID="file-storage-screen">
    <SettingsSection id="file-storage" title={translate('settings:tabs.file_storage.label')} flattened={flattened} fullWidthChildIndexes={[0, 1]}>
      <StorageGroup title={translate('admin:storage.board')} storage={board} />
      <StorageGroup title={translate('admin:storage.attachments')} storage={attachment} />
    </SettingsSection>
  </View>;
}

function StorageGroup({ title, storage }: { title: string; storage: Storage }) {
  const { t: translate } = useTranslation();
  const form = useSettingsFormStyles();
  const styles = useRecordsStyles();
  const { purpose, payload, draft } = storage;
  const id = `storage-${purpose}`;

  return <SettingsFormGroup title={title}>
    {storage.loadFailed ? <View testID={`${id}-load-error`} style={styles.block}>
      <Text accessibilityRole="alert" selectable style={form.errorHelp}>{translate('admin:storage.loadError')}</Text>
      <View style={styles.line}><SettingsAction testID={`${id}-retry`} label={translate('ui:common.retry')} onPress={storage.reload} /></View>
    </View> : !payload || !draft ? <FrameLoading testID={`${id}-loading`} inline style={styles.loading} text={translate('jobs:common.loading')} /> : <>
      {FIELDS.map(([field, label, hint]) => <StorageField key={field} testID={`${id}-${field}`} label={label} hint={translate(hint)}
        secret={field === 'secretAccessKey'} value={draft[field]} editable={!storage.saving}
        locked={field === 'secretAccessKey' && draft.deleteSecret} onChangeText={value => storage.change({ [field]: value })} />)}
      <View>
        <Text testID={`${id}-key-status`} style={styles.meta}>
          {translate('admin:storage.keyStatus', { status: translate(payload.secretAccessKeyConfigured ? 'admin:storage.keySaved' : 'admin:storage.keyUnset') })}
        </Text>
        {payload.secretAccessKeyConfigured ? <SettingsToggleRow testID={`${id}-delete-secret`} label={translate('admin:storage.deleteKey')}
          value={draft.deleteSecret} disabled={storage.saving} divider={false} onValueChange={deleteSecret => storage.change({ deleteSecret })} /> : null}
      </View>
      <Outcome testID={id} outcome={storage.saveOutcome} />
      <View style={styles.field}>
        <View style={styles.line}>
          <SettingsAction testID={`${id}-check`} label={translate('admin:storage.check')} busy={storage.checking} onPress={() => void storage.check()} />
        </View>
        <Text style={styles.meta}>{translate('admin:storage.checkHint')}</Text>
      </View>
      <Outcome testID={id} outcome={storage.checkOutcome} />
    </>}
  </SettingsFormGroup>;
}

function Outcome({ testID, outcome }: { testID: string; outcome: StorageOutcome }) {
  return <SettingsSaveResult testID={testID} savedText={outcome.message ?? undefined}
    setting={{ payload: null, loadError: null, errors: outcome.errors, conflict: false, saved: outcome.message !== null, reload: () => undefined }} />;
}

function StorageField({ testID, label, hint, secret, value, editable, locked, onChangeText }: {
  testID: string; label: string; hint: string; secret: boolean; value: string; editable: boolean; locked: boolean; onChangeText(value: string): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useRecordsStyles();
  const [shown, setShown] = useState(false);
  const reveal = secret ? <TouchableOpacity testID={`${testID}-reveal`} accessibilityRole="button"
    accessibilityLabel={translate(shown ? 'admin:config.hide' : 'admin:config.show')} onPress={() => setShown(open => !open)}
    style={{ width: t.hitTarget.min, height: t.hitTarget.min, alignItems: 'center', justifyContent: 'center' }}>
    <Ionicons name={shown ? 'eye-off-outline' : 'eye-outline'} size={t.iconSize.standard} color={t.colors.textSecondary} />
  </TouchableOpacity> : undefined;
  return <View style={styles.field}>
    <SettingsInput testID={testID} variant="code" label={label} value={value} editable={editable} locked={locked} onChangeText={onChangeText}
      trailing={reveal} {...(secret ? { secureTextEntry: !shown, textContentType: 'none' as const, autoComplete: 'off' as const } : {})} />
    <Text style={styles.meta}>{hint}</Text>
  </View>;
}
