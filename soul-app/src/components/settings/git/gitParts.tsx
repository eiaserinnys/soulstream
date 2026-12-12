import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { nodeGitErrorKey } from '../../../../../packages/wire-schema/src/node_git';
import type { NodeGitFailure } from '../../../api/nodeGitEndpoints';
import { useTokens, type DesignTokens } from '../../../theme';
import { DisclosureIcon } from '../../DisclosureIcon';
import { FrameLoading } from '../../FrameLoading';
import { SettingsFormGroup, useSettingsFormStyles } from '../SettingsFormParts';

export function useGitStyles() {
  const t = useTokens();
  return useMemo(() => makeStyles(t), [t]);
}

/** 읽는 동안에도 묶음 제목과 자리를 먼저 세운다. */
export function GitLoadingGroup({ title, testID }: { title: string; testID: string }) {
  const { t: translate } = useTranslation();
  return <SettingsFormGroup title={title}><FrameLoading testID={testID} inline text={translate('accounts:common.loading')} /></SettingsFormGroup>;
}

export function GitAlert({ text }: { text: string }) {
  const form = useSettingsFormStyles();
  return <Text accessibilityRole="alert" selectable style={form.errorHelp}>{text}</Text>;
}

/** 입력 칸 아래에 서는 칸 오류. 다른 칸의 오류면 그리지 않는다. */
export function GitFieldError({ error, field }: { error: NodeGitFailure | null; field: NodeGitFailure['field'] }) {
  const { t: translate } = useTranslation();
  return error?.field === field ? <GitAlert text={translate(`accounts:${nodeGitErrorKey(error)}`)} /> : null;
}

/** 구역 아래에 서는 요청 실패: 문구와 상태 코드. */
export function GitRequestFailure({ error, message }: { error: NodeGitFailure; message?: string }) {
  const { t: translate } = useTranslation();
  const form = useSettingsFormStyles();
  return <View>
    <GitAlert text={message ?? translate(`accounts:${nodeGitErrorKey(error)}`)} />
    <Text selectable style={form.help}>{translate('accounts:git.requestStatus', { status: error.status, code: error.code })}</Text>
  </View>;
}

/** 접힌 명령 출력. 누르면 펼친다. */
export function GitOutput({ output }: { output: string }) {
  const { t: translate } = useTranslation();
  const form = useSettingsFormStyles();
  const styles = useGitStyles();
  const [expanded, setExpanded] = useState(false);
  return <View>
    <Pressable testID="git-output-toggle" accessibilityRole="button" accessibilityState={{ expanded }} aria-expanded={expanded} onPress={() => setExpanded(open => !open)} style={styles.disclosureRow}>
      <Text style={form.help}>{translate('accounts:git.details')}</Text>
      <DisclosureIcon expanded={expanded} />
    </Pressable>
    {expanded ? <Text selectable style={styles.mono}>{output}</Text> : null}
  </View>;
}

function makeStyles(t: DesignTokens) {
  const meta = { ...t.foundation.typography.meta, color: t.colors.textMuted };
  return StyleSheet.create({
    mono: { ...t.foundation.typography.mono, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', color: t.colors.textPrimary },
    disclosureRow: { minHeight: t.hitTarget.min, flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm },
    inline: { flexDirection: 'row', alignItems: 'center', gap: t.spacing.xs },
    repoRow: { paddingVertical: t.spacing.sm, gap: t.spacing.xxs, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border },
    repoHead: { flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm },
    repoName: { ...t.foundation.typography.body, flex: 1, minWidth: 0, color: t.colors.textPrimary },
    repoNameBesideBranch: { flexGrow: 0, flexShrink: 0, flexBasis: 'auto', maxWidth: '50%' },
    branch: { ...meta, flex: 1, minWidth: 0, textAlign: 'right' },
    meta,
    progress: { paddingTop: 0, paddingBottom: 0, justifyContent: 'flex-start' },
  });
}
