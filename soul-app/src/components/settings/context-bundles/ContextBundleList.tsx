import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { useDuoSideBand } from '../../../navigation/duoSideBand';
import { useTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { WrappedText } from '../context/contextText';
import { SettingsAction, SettingsListRow, settingsPanelPage, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsPageScroll } from '../SettingsPageScroll';
import { SettingsSection } from '../SettingsSection';
import type { SettingsContextBundleDestination } from '../SettingsWorkspaceContext';
import type { ContextBundleSettings } from './useContextBundleSettings';

/** 번들 목록: 새 번들, 「한눈에」, 번들 행(ID, 설명, 버전). 읽는 중과 실패는 목록 구역 안에 둔다. */
export function ContextBundleList({ bundles, hidden, split, selectedId, onSelect }: {
  bundles: ContextBundleSettings;
  hidden: boolean;
  split: boolean;
  selectedId: string | undefined;
  onSelect(next: SettingsContextBundleDestination): void;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const duo = useDuoSideBand();
  const { setting, deleted } = bundles;
  const rows = setting.payload;

  return <SettingsPageScroll {...settingsPanelPage(t, hidden)} testID="settings-bundles-list-scroll">
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: t.spacing.sm, minHeight: t.hitTarget.min }}>
      <Text accessibilityRole="header" style={[styles.heading, styles.grow]}>{translate('agents:bundle.title')}</Text>
      {!duo ? <SettingsAction testID="bundle-new" label={translate('agents:bundle.new')} onPress={() => onSelect({ kind: 'editor' })}/> : null}
    </View>
    <SettingsSection id="context-bundle-overview" title="" flattened>
      <SettingsListRow testID="bundle-overview-open" title={translate('agents:profile.overview')} divider={false} selected={false} onPress={() => onSelect({ kind: 'overview' })}/>
    </SettingsSection>
    <SettingsSection id="context-bundle-list" title="" flattened>
      <View>
        {setting.loadError ? <View style={{ padding: t.cardLayout.padding, gap: t.spacing.sm }}>
          <WrappedText accessibilityRole="alert" selectable style={styles.errorHelp}>{setting.loadError}</WrappedText>
          <View style={styles.actions}><SettingsAction testID="bundles-retry" label={translate('agents:retry')} onPress={setting.reload}/></View>
        </View> : null}
        {!rows ? setting.loadError ? null : <View style={{ padding: t.cardLayout.padding }}><FrameLoading testID="bundles-loading" inline text={translate('agents:bundle.loading')}/></View>
          : rows.length ? rows.map((bundle, index) => <SettingsListRow key={bundle.bundle_id} testID={`bundle-row-${bundle.bundle_id}`}
            title={bundle.bundle_id} identifierTitle wrapDetail detail={`${bundle.description || translate('agents:bundle.noDescription')} · v${bundle.version}`}
            selected={split && selectedId === bundle.bundle_id} divider={index < rows.length - 1} onPress={() => onSelect({ kind: 'editor', bundleId: bundle.bundle_id })}/>)
            : <View style={{ padding: t.cardLayout.padding }}><WrappedText style={styles.help}>{translate('agents:bundle.empty')}</WrappedText></View>}
      </View>
    </SettingsSection>
    {deleted ? <WrappedText style={styles.help}>{translate('agents:bundle.deleted')}</WrappedText> : null}
  </SettingsPageScroll>;
}
