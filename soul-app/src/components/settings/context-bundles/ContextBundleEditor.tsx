import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { useTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { focusElement, useIdentifierStyle } from '../agents/agentParts';
import { AtomContextSection } from '../context/AtomContextSection';
import { WrappedText } from '../context/contextText';
import { SettingsSaveResult } from '../SettingsAdminStates';
import { SettingsAction, SettingsFormGroup, SettingsInput, settingsPanelPage, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsPageScroll } from '../SettingsPageScroll';
import { SettingsSection } from '../SettingsSection';
import type { ContextBundleSettings } from './useContextBundleSettings';

/** 번들 하나의 편집: ID(저장 뒤 잠김), 설명, Atom 행, 지우기. 저장은 화면의 저장 줄이 한다. */
export function ContextBundleEditor({ bundles, bundleId }: { bundles: ContextBundleSettings; bundleId: string | undefined }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const identifier = useIdentifierStyle();
  const deleteButton = useRef<View>(null);
  const { setting, value, isNew, idProblem, removeFailure } = bundles;

  return <SettingsPageScroll {...settingsPanelPage(t, false)} testID="settings-bundle-editor-scroll">
    <View testID="bundle-editor-head" style={{ justifyContent: 'center', minHeight: t.hitTarget.min }}>
      {bundleId ? <Text accessibilityRole="header" numberOfLines={1} style={[t.foundation.typography.section, identifier, { color: t.colors.textPrimary }]}>{bundleId}</Text>
        : <Text accessibilityRole="header" style={[t.foundation.typography.section, { color: t.colors.textPrimary }]}>{translate(isNew ? 'agents:bundle.new' : 'agents:bundle.title')}</Text>}
    </View>
    {!value ? <SettingsSection id="context-bundle-pending" title="" flattened>
      <SettingsFormGroup>
        {setting.loadError ? <>
          <WrappedText accessibilityRole="alert" selectable style={styles.errorHelp}>{setting.loadError}</WrappedText>
          <View style={styles.actions}><SettingsAction testID="bundle-reread" label={translate('agents:retry')} onPress={setting.reload}/></View>
        </> : setting.payload ? <WrappedText style={styles.help}>{translate('agents:bundle.empty')}</WrappedText>
          : <FrameLoading testID="bundle-loading" inline text={translate('agents:bundle.loading')}/>}
      </SettingsFormGroup>
    </SettingsSection> : <SettingsSection id="context-bundle-fields" title="" flattened fullWidthChildIndexes={[0, 1]}>
      <SettingsFormGroup>
        <View>
          <SettingsInput variant="code" label={translate('agents:bundle.id')} testID="bundle-id" inputRef={bundles.idInput}
            value={value.bundle_id} locked={!isNew} onChangeText={bundle_id => bundles.change({ bundle_id })}/>
          {idProblem ? <WrappedText accessibilityRole="alert" style={styles.errorHelp}>{idProblem}</WrappedText> : null}
        </View>
        <SettingsInput label={translate('agents:bundle.description')} testID="bundle-description"
          value={value.description} onChangeText={description => bundles.change({ description })}/>
      </SettingsFormGroup>
      <AtomContextSection key={bundles.identityKey} testIDPrefix="bundle-atom" contexts={value.atom_contexts} onChange={atom_contexts => bundles.change({ atom_contexts })}/>
    </SettingsSection>}
    <SettingsSaveResult testID="bundle" savedText={translate('agents:bundle.saved')} conflictText={translate('agents:bundle.conflict')} reloadLabel={translate('agents:reloadLatest')}
      secondConflict={removeFailure?.conflict ? { text: translate('agents:bundle.conflict'), reloadLabel: translate('agents:reloadLatest'), reload: setting.reload } : null}
      setting={{ errors: removeFailure && !removeFailure.conflict ? [...setting.errors, removeFailure.text] : setting.errors, conflict: setting.conflict, saved: setting.saved, reload: setting.reload }}/>
    {value && !isNew ? <View style={styles.actions}>
      <SettingsAction actionRef={deleteButton} testID="bundle-delete" label={translate('agents:bundle.delete')} blocked={bundles.busy || setting.conflict}
        onPress={() => bundles.confirmDelete(() => setTimeout(() => focusElement(deleteButton), 0))}/>
    </View> : null}
  </SettingsPageScroll>;
}
