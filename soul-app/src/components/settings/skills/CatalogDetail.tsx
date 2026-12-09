import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { listText, type CatalogLint, type SkillGuides } from '../../../../../packages/wire-schema/src/skill_guides';
import { SettingsFormGroup, SettingsListRow, SettingsNotice, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsSection } from '../SettingsSection';
import { FindingList, SkillHeading, SkillLoading, useSkillStyles } from './skillParts';
import type { OpenGuide } from './SkillDetail';

export function CatalogDetail({ flattened, name, data, onOpen }: { flattened: boolean; name: string; data: SkillGuides | null; onOpen: OpenGuide }) {
  const { t: translate } = useTranslation();
  const catalog = data?.catalogs.find(item => item.name === name);
  const lint = catalog?.lint;
  const card = (key: string, content: React.ReactNode, title?: string) =>
    <SettingsFormGroup key={key} title={title}>{content}</SettingsFormGroup>;
  const section = (key: string, titleKey: string, content: (value: CatalogLint) => React.ReactNode) =>
    card(key, <View testID={`catalog-${key}`}>{lint ? content(lint) : <SkillLoading testID={`catalog-${key}-loading`} />}</View>, translate(titleKey));

  const sections = () => {
    if (data && !catalog) return [card('missing', <SettingsNotice text={translate('agents:skill.empty')} />)];
    if (data && !lint) return [card('unlisted', <SettingsNotice text={translate(data.report ? 'agents:report.notListed' : 'agents:report.empty')} />)];
    return [
      section('axes', 'agents:catalog.axes', value => <Lines lines={listText(value.axis)} />),
      section('composition', 'agents:catalog.composition', value => <Lines lines={listText(value.composition)} />),
      section('used-by', 'agents:catalog.usedBy', value => <UsedBy names={value.used_by} data={data!} onOpen={onOpen} />),
      section('findings', 'agents:finding.label', value => <FindingList findings={value.findings} />),
    ];
  };

  return <View testID="catalog-detail">
    <SettingsSection id="catalog-detail-groups" title={name} flattened={flattened} fullWidthChildIndexes={[0, 1, 2, 3, 4]}>
      {card('head', <SkillHeading name={name} description={catalog?.description} />)}
      {sections()}
    </SettingsSection>
  </View>;
}

function Lines({ lines }: { lines: string[] }) {
  const { t: translate } = useTranslation();
  const form = useSettingsFormStyles();
  const styles = useSkillStyles();
  if (!lines.length) return <SettingsNotice text={translate('agents:none')} />;
  return <View>{lines.map((line, index) => <Text key={index} selectable style={[form.body, styles.keepWords]}>{line}</Text>)}</View>;
}

function UsedBy({ names, data, onOpen }: { names: string[]; data: SkillGuides; onOpen: OpenGuide }) {
  const { t: translate } = useTranslation();
  const styles = useSkillStyles();
  if (!names.length) return <SettingsNotice text={translate('agents:none')} />;
  return <View>
    {names.map((name, index) => <SettingsListRow key={name} testID={`catalog-used-by-${name}`} identifierTitle title={name}
      detail={data.skills.find(item => item.name === name)?.description || undefined} detailLines={1}
      divider={index < names.length - 1} style={[index === 0 && styles.flushTop, index === names.length - 1 && styles.lastRow]}
      onPress={() => onOpen('skill', name)} />)}
  </View>;
}
