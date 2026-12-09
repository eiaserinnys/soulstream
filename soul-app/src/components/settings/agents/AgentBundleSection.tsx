import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, Text, View } from 'react-native';
import { conditionChips } from '../../../../../packages/wire-schema/src/agent_profile_context';
import type { ProfileDraft } from '../../../../../packages/wire-schema/src/agent_profile';
import { useTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { GroupedGlassRow, GroupedGlassSheet } from '../../planner/GroupedGlassSheet';
import { useContextTranslate, WrappedText } from '../context/contextText';
import { SettingsAction, SettingsFormGroup, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsPickerSheet } from '../SettingsOptionRow';
import { moveItem, SettingsOrderList } from '../SettingsOrderList';
import { useIdentifierStyle } from './agentParts';
import type { ContextBundles } from './useContextBundles';

/** 번들 순서: 위, 아래, 빼기와 「추가」 시트. 번들 목록은 이 구역 안에서 읽고, 실패하면 이 구역에 문구와 다시 시도를 둔다. */
export function AgentBundleSection({ draft, list, onChange }: { draft: ProfileDraft; list: ContextBundles; onChange(next: string[]): void }) {
  const { t: translate } = useTranslation();
  const contextText = useContextTranslate();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const identifier = useIdentifierStyle();
  const [sheet, setSheet] = useState(false);
  const ids = draft.context_bundles;

  const rows = ids.map(bundleId => {
    const bundle = list.bundles?.find(candidate => candidate.bundle_id === bundleId);
    const chips = conditionChips(bundle?.atom_contexts ?? []);
    return {
      name: bundleId, identifierName: true,
      labels: { up: translate('agents:bundle.moveUpLabel', { bundleId }), down: translate('agents:bundle.moveDownLabel', { bundleId }), remove: translate('agents:bundle.removeLabel', { bundleId }) },
      content: bundle?.description || chips.length ? <View style={{ gap: t.spacing.xxs }}>
        {bundle?.description ? <WrappedText style={styles.help}>{bundle.description}</WrappedText> : null}
        {chips.length ? <WrappedText style={styles.help}>{chips.map((chip, index) => <Text key={chip.key}>
          {index > 0 ? ' · ' : ''}{chip.labelKey ? contextText(chip.labelKey) : chip.field}{' '}<Text style={identifier}>{chip.values}</Text>
        </Text>)}</WrappedText> : null}
      </View> : null,
    };
  });

  return <SettingsFormGroup title={translate('agents:bundle.title')}>
    {ids.length === 0 ? <Text style={styles.help}>{translate('agents:bundle.noReferences')}</Text> : null}
    {list.failed ? <View style={{ gap: t.spacing.sm }}>
      <Text accessibilityRole="alert" style={styles.errorHelp}>{translate('agents:bundle.loadError')}</Text>
      <View style={styles.actions}><SettingsAction testID="agent-bundle-retry" label={translate('agents:retry')} onPress={() => void list.reload()}/></View>
    </View> : list.loading ? <FrameLoading testID="agent-bundle-loading" inline text={translate('agents:bundle.loading')}/> : null}
    <SettingsOrderList rows={rows} disabled={false} addBlocked={!list.bundles} addLabel={translate('agents:bundle.add')} addTestID="agent-bundle-add"
      onAdd={() => setSheet(true)} onMove={(index, delta) => onChange(moveItem(ids, index, delta))} onRemove={index => onChange(ids.filter((_, at) => at !== index))}/>
    {sheet && list.bundles ? <AddSheet bundles={list.bundles.filter(bundle => !ids.includes(bundle.bundle_id))} onClose={() => setSheet(false)}
      onPick={bundleId => { setSheet(false); onChange([...ids, bundleId]); }}/> : null}
  </SettingsFormGroup>;
}

function AddSheet({ bundles, onClose, onPick }: { bundles: { bundle_id: string; description: string }[]; onClose(): void; onPick(bundleId: string): void }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const identifier = useIdentifierStyle();
  const [query, setQuery] = useState('');
  const title = translate('agents:bundle.toAdd');
  const needle = query.trim().toLocaleLowerCase();
  const rows = useMemo(() => bundles.filter(bundle => !needle || `${bundle.bundle_id}\n${bundle.description}`.toLocaleLowerCase().includes(needle)), [bundles, needle]);
  return <SettingsPickerSheet title={title} testID="agent-bundle-sheet" closeTestID="agent-bundle-sheet-close" onClose={onClose}
    search={{ accessibilityLabel: translate('app-settings:settingsOptionRow.searchValue1', { value1: title }), placeholder: translate('app-settings:settingsOptionRow.search'), value: query, onChangeText: setQuery, autoCapitalize: 'none', autoCorrect: false }}>
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1 }}>
      {rows.length ? <GroupedGlassSheet>{rows.map(bundle => <GroupedGlassRow key={bundle.bundle_id} testID={`agent-bundle-pick-option-${bundle.bundle_id}`}
        accessibilityLabel={[bundle.bundle_id, bundle.description].filter(Boolean).join(' · ')} style={{ padding: t.cardLayout.padding, gap: t.spacing.xs }} onPress={() => onPick(bundle.bundle_id)}>
        <Text style={[styles.body, identifier]}>{bundle.bundle_id}</Text>
        {bundle.description ? <WrappedText style={styles.help}>{bundle.description}</WrappedText> : null}
      </GroupedGlassRow>)}</GroupedGlassSheet> : <Text style={styles.body}>{translate('app-settings:settingsOptionRow.noSearchResults')}</Text>}
    </ScrollView>
  </SettingsPickerSheet>;
}
