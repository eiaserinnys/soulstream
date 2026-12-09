import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import {
  catalogFindings, profileCount, severityRank, skillFindings, worstFinding,
  type GuideReport, type SkillGuides, type SkillUsage,
} from '../../../../../packages/wire-schema/src/skill_guides';
import { clock24Options } from '../../../../../packages/i18n/src/app';
import { getAppLocale } from '../../../i18n/appI18n';
import { usePublishOriginsStore } from '../../../store/publishOriginsStore';
import { SettingsAction, SettingsFormGroup, SettingsListRow, SettingsNotice, SettingsToggleRow, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsSection } from '../SettingsSection';
import { SettingsSegmentedControl } from '../SettingsSegmentedControl';
import type { AdminSetting } from '../useAdminSetting';
import { skillBadge, SkillLoading, SkillLoadState, useSkillStyles, WorstFindingChip } from './skillParts';
import type { useSkillVerify } from './useSkillVerify';

export type GuideKind = 'skill' | 'catalog';

export function SkillCatalogList({ flattened, guides, data, usage, kind, onKind, onOpen, verify }: {
  flattened: boolean;
  guides: AdminSetting;
  data: SkillGuides | null;
  /** 쓰이는 곳을 아직 못 읽었으면 null이다. */
  usage: Map<string, SkillUsage[]> | null;
  kind: GuideKind;
  onKind(kind: GuideKind): void;
  onOpen(name: string): void;
  verify: ReturnType<typeof useSkillVerify>;
}) {
  const { t: translate } = useTranslation();
  const styles = useSkillStyles();
  const [warningsOnly, setWarningsOnly] = useState(false);

  return <View testID="skill-catalog-list">
    <SettingsSection id="skill-catalog-groups" title={translate('settings:tabs.skills.label')} flattened={flattened} fullWidthChildIndexes={[0]}>
      <SettingsFormGroup key="list">
        {guides.loadError ? <SkillLoadState setting={guides} testID="skill-catalog" /> : <>
          {data ? <ReportHead report={data.report} verify={verify} />
            : <View style={styles.reportRow}><View style={styles.grow}><SkillLoading testID="skill-catalog-loading" /></View></View>}
          <SettingsSegmentedControl id="skill-kind" value={kind} onChange={onKind} options={[
            { value: 'skill', label: translate('agents:skill.label') },
            { value: 'catalog', label: translate('agents:catalog.label') },
          ]} />
          <View style={styles.rows}>
            <SettingsToggleRow testID="skill-warnings-only" label={translate('agents:skill.warningsOnly')}
              value={warningsOnly} disabled={!data} onValueChange={setWarningsOnly} divider={Boolean(data)} />
            {data ? <Rows data={data} usage={usage} kind={kind} warningsOnly={warningsOnly} onOpen={onOpen} /> : null}
          </View>
        </>}
      </SettingsFormGroup>
    </SettingsSection>
  </View>;
}

function Rows({ data, usage, kind, warningsOnly, onOpen }: {
  data: SkillGuides; usage: Map<string, SkillUsage[]> | null; kind: GuideKind; warningsOnly: boolean; onOpen(name: string): void;
}) {
  const { t: translate } = useTranslation();
  const form = useSettingsFormStyles();
  const styles = useSkillStyles();
  const entries = kind === 'skill'
    ? data.skills.map(skill => ({
      name: skill.name, description: skill.description, findings: skillFindings(skill),
      reach: profileCount(usage?.get(skill.name)), badge: skillBadge(skill, data.report !== null),
      profiles: usage ? profileCount(usage.get(skill.name)) : null,
    }))
    : data.catalogs.map(catalog => ({
      name: catalog.name, description: catalog.description, findings: catalogFindings(catalog),
      reach: catalog.lint?.used_by.length ?? 0, profiles: null,
      badge: worstFinding(catalogFindings(catalog)) ? <WorstFindingChip findings={catalogFindings(catalog)} /> : undefined,
    }));
  const shown = entries
    .filter(entry => !warningsOnly || ['error', 'warning'].includes(worstFinding(entry.findings)?.level ?? ''))
    .sort((left, right) => severityRank(left.findings) - severityRank(right.findings) || right.reach - left.reach || left.name.localeCompare(right.name));
  if (!shown.length) return <View style={styles.finding}><SettingsNotice text={translate(warningsOnly ? 'agents:skill.noWarnings' : 'agents:skill.empty')} /></View>;
  return <View>
    {shown.map((entry, index) => <SettingsListRow key={entry.name} testID={`skill-catalog-row-${entry.name}`} identifierTitle
      title={entry.name} detail={entry.description || undefined} detailLines={1} badge={entry.badge}
      trailing={entry.profiles === null ? undefined
        : <Text style={form.help}>{translate('agents:skill.profileCount', { profiles: entry.profiles.toLocaleString(getAppLocale()) })}</Text>}
      divider={index < shown.length - 1} style={index === shown.length - 1 && styles.lastRow}
      onPress={() => onOpen(entry.name)} />)}
  </View>;
}

function reportTimeText(report: GuideReport | null, timeZone: string): string | null {
  const iso = report?.generated_at ?? report?.uploaded_at;
  const time = iso ? new Date(iso) : null;
  if (!time || Number.isNaN(time.getTime())) return null;
  return new Intl.DateTimeFormat(getAppLocale(), { month: 'short', day: 'numeric', ...clock24Options, timeZone }).format(time);
}

/** 보고 시각은 늘 적고, 「다시 검증」은 보고에 검증 작업이 있을 때만 보인다. */
function ReportHead({ report, verify }: { report: GuideReport | null; verify: ReturnType<typeof useSkillVerify> }) {
  const { t: translate } = useTranslation();
  const form = useSettingsFormStyles();
  const styles = useSkillStyles();
  const timezone = usePublishOriginsStore(state => state.systemTimezone);
  const time = reportTimeText(report, timezone);
  const [before, date, after] = time ? translate('agents:report.verifiedAt', { time }).split(/<\/?date>/) : [];
  const notice = useRef<View>(null);
  // 409면 단추 자리가 안내로 바뀐다. 초점이 사라지지 않게 안내로 옮긴다.
  useEffect(() => { if (verify.phase === 'conflict') (notice.current as { focus?(): void } | null)?.focus?.(); }, [verify.phase]);
  const pending = verify.phase === 'requesting' || verify.phase === 'waiting';
  return <View testID="skill-catalog-report">
    <View style={styles.reportRow}>
      <Text selectable style={[form.body, styles.reportTime]}>
        {time ? <>{before}<Text style={styles.reportDate}>{date}</Text>{after}</> : translate('agents:report.empty')}
      </Text>
      {verify.phase === 'conflict' ? <View ref={notice} tabIndex={-1} style={styles.notice}><Text style={form.help}>{translate('agents:report.noJob')}</Text></View>
        : report?.verify_job_id ? <SettingsAction testID="skill-catalog-verify" blocked={pending} busy={verify.phase === 'requesting'}
          label={translate(verify.phase === 'waiting' ? 'agents:report.verifying' : 'agents:report.verifyAgain')}
          onPress={() => void verify.start()} /> : null}
    </View>
    {verify.phase === 'failed' ? <Text accessibilityRole="alert" style={[form.errorHelp, styles.reportFailure]}>{translate('agents:report.requestError')}</Text> : null}
  </View>;
}
