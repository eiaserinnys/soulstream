import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import {
  conditionText, worstFinding,
  type LinkKind, type SkillGuide, type SkillGuides, type SkillUsage,
} from '../../../../../packages/wire-schema/src/skill_guides';
import { translate as appTranslate } from '../../../i18n/appI18n';
import { SettingsFormGroup, SettingsListRow, SettingsNotice, SettingsValueLine, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsSection } from '../SettingsSection';
import { SettingsSegmentedControl } from '../SettingsSegmentedControl';
import { useAdminSetting, type AdminSetting } from '../useAdminSetting';
import { FindingList, SkillHeading, SkillLoading, SkillLoadState, useSkillStyles } from './skillParts';

type Pane = 'body' | 'links' | 'usage' | 'verify';
export type OpenGuide = (target: 'skill' | 'catalog', name: string) => void;

export interface SkillUsageState {
  setting: AdminSetting;
  /** 연결된 노드가 없으면 null이다. */
  nodeId: string | null;
  rows: Map<string, SkillUsage[]> | null;
}

export function SkillDetail({ flattened, serverUrl, active, name, data, usage, onOpen }: {
  flattened: boolean;
  serverUrl: string;
  active: boolean;
  name: string;
  data: SkillGuides | null;
  usage: SkillUsageState;
  onOpen: OpenGuide;
}) {
  const { t: translate } = useTranslation();
  const [pane, setPane] = useState<Pane>('body');
  const skill = data?.skills.find(item => item.name === name);
  const worst = skill?.lint ? worstFinding(skill.lint.findings) : null;
  const count = worst && worst.level !== 'info' ? worst.count : undefined;
  const label = (key: Pane) => translate(`agents:skill.${key}`);
  const card = (key: string, content: React.ReactNode, title?: string) =>
    <SettingsFormGroup key={key} title={title}>{content}</SettingsFormGroup>;

  const panes = () => {
    if (data && !skill) return [card('missing', <SettingsNotice text={translate('agents:skill.empty')} />)];
    if (pane === 'body') return [card('body', <BodyPane serverUrl={serverUrl} active={active} name={name} />)];
    if (pane === 'usage') return [card('usage', <UsagePane name={name} usage={usage} />)];
    if (!data || !skill) return [card(pane, <SkillLoading testID={`skill-${pane}-loading`} />)];
    if (pane === 'verify') return [card('verify', !data.report ? <SettingsNotice text={translate('agents:report.empty')} />
      : !skill.lint ? <SettingsNotice text={translate('agents:report.notListed')} /> : <FindingList findings={skill.lint.findings} />)];
    if (!skill.lint) return [card('links', <SettingsNotice text={translate('agents:report.notListed')} />)];
    return [
      card('outgoing', <LinkRows data={data} onOpen={onOpen} testID="skill-links-outgoing"
        links={skill.lint.links.map(link => ({ kind: link.kind, name: link.target, target: link.target_kind ?? 'skill' }))} />, translate('agents:skill.outgoingLinks')),
      card('incoming', <LinkRows data={data} onOpen={onOpen} testID="skill-links-incoming" links={incomingLinks(data, skill)} />, translate('agents:skill.incomingLinks')),
    ];
  };

  return <View testID="skill-detail">
    <SettingsSection id="skill-detail-groups" title={name} flattened={flattened} fullWidthChildIndexes={[0, 1, 2]}>
      {card('head', <>
        <SkillHeading name={name} description={skill?.description} />
        <SettingsSegmentedControl id="skill-pane" variant="detail" wrap value={pane} onChange={value => setPane(value as Pane)} options={[
          { value: 'body', label: label('body') },
          { value: 'links', label: label('links') },
          { value: 'usage', label: label('usage') },
          { value: 'verify', label: label('verify'), count, accessibilityLabel: count ? `${label('verify')} ${count}` : undefined },
        ]} />
      </>)}
      {panes()}
    </SettingsSection>
  </View>;
}

/** 본문은 마크다운으로 그리지 않고 원문 그대로 보인다. */
function BodyPane({ serverUrl, active, name }: { serverUrl: string; active: boolean; name: string }) {
  const form = useSettingsFormStyles();
  const styles = useSkillStyles();
  const body = useAdminSetting<string, string>({
    serverUrl, active,
    read: api => api.getSkillBody(name),
    toDraft: markdown => markdown,
    describeLoadError: () => appTranslate('agents:skill.readError'),
  });
  if (body.loadError || body.payload === null) return <SkillLoadState setting={body} testID="skill-body" />;
  return <Text testID="skill-body" selectable style={[form.body, form.identifier, styles.mono]}>{body.payload}</Text>;
}

interface LinkEntry { kind: LinkKind | null; name: string; target: 'skill' | 'catalog' }

function incomingLinks(data: SkillGuides, skill: SkillGuide): LinkEntry[] {
  const rows: LinkEntry[] = data.skills.flatMap(other => (other.lint?.links ?? [])
    .filter(link => link.target === skill.name)
    .map(link => ({ kind: link.kind, name: other.name, target: 'skill' as const })));
  // 종류를 모르는 옛 보고는 called_by 이름만 있다.
  for (const name of skill.lint?.called_by ?? []) if (!rows.some(row => row.name === name)) rows.push({ kind: null, name, target: 'skill' });
  return rows;
}

function LinkRows({ links, data, onOpen, testID }: { links: LinkEntry[]; data: SkillGuides; onOpen: OpenGuide; testID: string }) {
  const { t: translate } = useTranslation();
  const form = useSettingsFormStyles();
  const styles = useSkillStyles();
  if (!links.length) return <SettingsNotice text={translate('agents:none')} />;
  const description = (link: LinkEntry) => (link.target === 'catalog' ? data.catalogs : data.skills).find(item => item.name === link.name)?.description;
  return <View testID={testID}>
    {links.map((link, index) => <SettingsListRow key={`${link.kind}:${link.name}`} testID={`${testID}-${link.name}`} identifierTitle
      title={link.name} detail={description(link) || undefined} detailLines={1}
      trailing={link.kind ? <Text style={[form.help, form.identifier]}>{link.kind}</Text> : undefined}
      divider={index < links.length - 1} style={[index === 0 && styles.flushTop, index === links.length - 1 && styles.lastRow]}
      onPress={() => onOpen(link.target, link.name)} />)}
  </View>;
}

function UsagePane({ name, usage }: { name: string; usage: SkillUsageState }) {
  const { t: translate } = useTranslation();
  const form = useSettingsFormStyles();
  const styles = useSkillStyles();
  const content = () => {
    if (usage.setting.loadError || !usage.setting.payload) return <SkillLoadState setting={usage.setting} testID="skill-usage" />;
    if (!usage.nodeId) return <SettingsNotice text={translate('agents:assignment.noNodes')} />;
    if (!usage.rows) return <SkillLoading testID="skill-usage-loading" />;
    const rows = usage.rows.get(name) ?? [];
    if (!rows.length) return <SettingsNotice text={translate('agents:skill.noUsage')} />;
    return <View>
      {rows.map((row, index) => <View key={`${row.profileId}:${row.origin}:${row.sourceTitle}:${row.how}`} testID={`skill-usage-row-${index}`}
        style={[form.listRow, index === 0 && styles.flushTop, index === rows.length - 1 && styles.lastRow]}>
        <View style={styles.grow}>
          <Text selectable style={form.body}>{row.profileName}</Text>
          <SettingsValueLine selectable values={[
            row.origin, [row.sourceParent, row.sourceTitle].filter(Boolean).join(' / '), conditionText(row.appliesWhen) || translate('agents:always'),
          ].filter(Boolean)} />
        </View>
        <Text style={[form.help, row.how === 'body' && styles.usageHow]}>{translate(`agents:how.${row.how}`)}</Text>
      </View>)}
    </View>;
  };
  return <View testID="skill-usage">{content()}</View>;
}
