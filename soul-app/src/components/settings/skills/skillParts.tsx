import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { worstFinding, type FindingLevel, type GuideFinding, type SkillGuide } from '../../../../../packages/wire-schema/src/skill_guides';
import { getAppLocale } from '../../../i18n/appI18n';
import { useTokens, type DesignTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { StatusChip } from '../../StatusChip';
import { SettingsLoadState } from '../SettingsAdminStates';
import { SettingsNotice, useSettingsFormStyles } from '../SettingsFormParts';
import type { AdminSetting } from '../useAdminSetting';

export function useSkillStyles() {
  const t = useTokens();
  return useMemo(() => makeStyles(t), [t]);
}

function useLevelColors() {
  const t = useTokens();
  return {
    error: { color: t.colors.errorText, tint: t.colors.error },
    warning: { color: t.colors.warningText, tint: t.colors.warning },
    info: { color: t.colors.textSecondary, tint: t.colors.textMuted },
  } satisfies Record<FindingLevel, { color: string; tint: string }>;
}

/** 가장 무거운 진단 하나와 그 수. 진단이 없으면 아무것도 그리지 않는다. */
export function WorstFindingChip({ findings }: { findings: readonly GuideFinding[] }) {
  const { t: translate } = useTranslation();
  const colors = useLevelColors();
  const worst = worstFinding(findings);
  if (!worst) return null;
  return <StatusChip flush size="small" {...colors[worst.level]} label={`${translate(`agents:finding.${worst.level}`)} ${worst.count.toLocaleString(getAppLocale())}`} />;
}

/** 스킬의 진단 배지. 보고는 있는데 이 스킬만 빠졌으면 「보고에 없음」을 보인다. */
export function skillBadge(skill: SkillGuide, reportExists: boolean) {
  if (skill.lint) return worstFinding(skill.lint.findings) ? <WorstFindingChip findings={skill.lint.findings} /> : undefined;
  return reportExists ? <NotListedChip /> : undefined;
}

function NotListedChip() {
  const { t: translate } = useTranslation();
  const colors = useLevelColors();
  return <StatusChip flush size="small" {...colors.info} label={translate('agents:report.notListed')} />;
}

export function FindingList({ findings }: { findings: readonly GuideFinding[] }) {
  const { t: translate } = useTranslation();
  const form = useSettingsFormStyles();
  const styles = useSkillStyles();
  const colors = useLevelColors();
  if (!findings.length) return <SettingsNotice text={translate('agents:finding.empty')} />;
  return <View>
    {findings.map((finding, index) => <View key={index} testID={`skill-finding-${index}`}
      style={[styles.finding, index === 0 && styles.flushTop, index === findings.length - 1 && styles.lastRow]}>
      <View style={styles.findingHead}>
        <StatusChip flush size="small" {...colors[finding.level]} label={translate(`agents:finding.${finding.level}`)} />
        <Text selectable style={[form.help, form.identifier]}>{finding.code}</Text>
      </View>
      {finding.message ? <Text selectable style={[form.body, styles.keepWords]} lineBreakStrategyIOS="hangul-word">{finding.message}</Text> : null}
    </View>)}
  </View>;
}

/** 구역 안의 읽는 중과 실패. 읽는 중 표시는 구역의 여백만 쓴다. */
export function SkillLoadState({ setting, testID }: { setting: AdminSetting; testID: string }) {
  const { t: translate } = useTranslation();
  const styles = useSkillStyles();
  return <SettingsLoadState setting={setting} testID={testID} retryLabel={translate('agents:retry')} loadingStyle={styles.loading} />;
}

export function SkillLoading({ testID }: { testID: string }) {
  const { t: translate } = useTranslation();
  const styles = useSkillStyles();
  return <FrameLoading testID={testID} inline style={styles.loading} text={translate('jobs:common.loading')} />;
}

/** 상세의 머리: 이름(식별자)과 설명. 설명이 없으면 이름 한 줄이다. */
export function SkillHeading({ name, description }: { name: string; description?: string }) {
  const form = useSettingsFormStyles();
  const styles = useSkillStyles();
  return <View>
    <Text testID="skill-detail-name" selectable style={[form.heading, styles.mono]}>{name}</Text>
    {description ? <Text selectable style={[form.help, styles.keepWords]} lineBreakStrategyIOS="hangul-word">{description}</Text> : null}
  </View>;
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    mono: { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
    keepWords: Platform.OS === 'web' ? ({ wordBreak: 'keep-all', overflowWrap: 'anywhere' } as object) : {},
    loading: { paddingTop: 0, paddingBottom: 0, minHeight: t.hitTarget.min },
    rows: { marginTop: -t.spacing.sm },
    flushTop: { paddingTop: 0 },
    lastRow: { borderBottomWidth: 0, paddingBottom: 0 },
    finding: { paddingVertical: t.spacing.sm, gap: t.spacing.xs, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border },
    findingHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: t.spacing.sm },
    reportRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', alignContent: 'center', justifyContent: 'flex-end', gap: t.spacing.sm, minHeight: t.hitTarget.min },
    reportTime: { flexGrow: 1 },
    reportDate: { fontWeight: '700' },
    reportFailure: { textAlign: 'right' },
    notice: Platform.OS === 'web' ? ({ outlineStyle: 'solid', outlineWidth: 0 } as object) : {},
    usageHow: { color: t.colors.textPrimary },
    grow: { flex: 1, minWidth: 0 },
  });
}
