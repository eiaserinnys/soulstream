import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Animated, Platform, StyleSheet, Text, View, type ScrollView, type TextStyle } from 'react-native';
import {
  buildMatrix, profileLabel,
  type ContextOverview, type MatrixCell, type OverviewProfile, type SkillGuide,
} from '../../../../../packages/wire-schema/src/skill_guides';
import { createApiClient } from '../../../api/client';
import { useAuthStore } from '../../../store/authStore';
import { useTokens } from '../../../theme';
import { FrameLoading } from '../../FrameLoading';
import { WrappedText } from '../context/contextText';
import { SettingsAction, SettingsField, settingsPanelPage, useSettingsFormStyles } from '../SettingsFormParts';
import { SettingsOptionRow } from '../SettingsOptionRow';
import { SettingsPageScroll } from '../SettingsPageScroll';

/** 노드 목록을 읽고, 고른 노드의 개요와 스킬 목록을 읽는다. 항목을 떠나면 버린다. */
function useOverview(serverUrl: string) {
  const jwt = useAuthStore(state => state.jwt);
  const [nodeIds, setNodeIds] = useState<string[] | null>(null);
  const [chosen, setChosen] = useState('');
  const [data, setData] = useState<{ nodeId: string; overview: ContextOverview; skills: SkillGuide[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const nodeId = chosen || nodeIds?.[0] || '';

  useEffect(() => {
    if (nodeIds) return undefined;
    let current = true;
    createApiClient(serverUrl).listNodes().then(
      result => { if (current) setNodeIds(result.nodes.filter(node => node.status === 'connected').map(node => node.nodeId)); },
      () => { if (current) setFailed(true); },
    );
    return () => { current = false; };
  }, [serverUrl, jwt, attempt]);

  useEffect(() => {
    if (!nodeId) return undefined;
    let current = true;
    const api = createApiClient(serverUrl);
    Promise.all([api.getContextOverview(nodeId), api.getSkillGuides()]).then(
      ([overview, guides]) => { if (current) setData({ nodeId, overview, skills: guides.skills }); },
      () => { if (current) setFailed(true); },
    );
    return () => { current = false; };
  }, [serverUrl, jwt, nodeId, attempt]);

  return {
    nodeIds, nodeId, failed,
    data: data?.nodeId === nodeId ? data : null,
    choose(next: string) { setFailed(false); setData(null); setChosen(next); },
    retry() { setFailed(false); setAttempt(count => count + 1); },
  };
}

export function ContextBundleOverview({ serverUrl, onBack }: { serverUrl: string; onBack(): void }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const { nodeIds, nodeId, data, failed, choose, retry } = useOverview(serverUrl);
  const matrix = useMemo(() => data ? buildMatrix(data.overview, data.skills) : null, [data]);

  return <SettingsPageScroll {...settingsPanelPage(t, false)} testID="settings-bundle-overview-scroll">
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: t.spacing.sm, minHeight: t.hitTarget.min }}>
      <Text accessibilityRole="header" style={[styles.heading, styles.grow]}>{translate('agents:profile.overview')}</Text>
      <SettingsAction testID="bundle-overview-back" label={translate('agents:bundle.backToEdit')} onPress={onBack}/>
    </View>
    <SettingsField label={translate('agents:assignment.executionNode')}>
      <SettingsOptionRow pickerMode="picker" truncateSelected label={translate('agents:assignment.executionNode')}
        emptyLabel={translate('agents:assignment.noNodes')} loading={!nodeIds && !failed}
        selected={nodeId} options={(nodeIds ?? []).map(id => ({ id, label: id }))} onSelect={choose}/>
    </SettingsField>
    {failed ? <View testID="bundle-overview-error" style={{ gap: t.spacing.sm }}>
      <WrappedText accessibilityRole="alert" selectable style={styles.errorHelp}>{translate('agents:overview.error')}</WrappedText>
      <View style={styles.actions}><SettingsAction testID="bundle-overview-retry" label={translate('agents:retry')} onPress={retry}/></View>
    </View> : matrix ? matrix.profiles.length ? <Matrix matrix={matrix}/> : <WrappedText style={styles.help}>{translate('agents:overview.noProfiles')}</WrappedText>
      : nodeIds && !nodeId ? null : <FrameLoading testID="bundle-overview-loading" inline text={translate('agents:overview.loading')}/>}
  </SettingsPageScroll>;
}

const wrapAnywhere: TextStyle | undefined = Platform.OS === 'web' ? ({ overflowWrap: 'anywhere' } as TextStyle) : undefined;

/**
 * 열이 틀에 다 들어가면 남는 폭을 나눠 갖는다. 안 들어가면 마지막 열이 틀 끝에 절반 걸치게 해
 * 넘기기 전에도 오른쪽에 열이 더 있다는 것이 보이게 한다.
 */
function profileColumnWidth(room: number, count: number, min: number) {
  if (count * min <= room) return room / count;
  const whole = Math.floor(room / min - 0.5);
  return whole >= 1 ? room / (whole + 0.5) : min;
}

/**
 * 줄은 소스, 칸은 프로필이다. 한 줄이 한 행이라 높이가 저절로 맞고, 첫 칸은 가로로 넘긴 만큼 되밀어 제자리에 둔다.
 */
function Matrix({ matrix }: { matrix: ReturnType<typeof buildMatrix> }) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useSettingsFormStyles();
  const scrollX = useRef(new Animated.Value(0)).current;
  const { profiles, rows, ownGuides, ownSkills } = matrix;
  const firstWidth = t.hitTarget.min * 3.5;
  const minColumnWidth = t.hitTarget.min * 2;
  const [frameWidth, setFrameWidth] = useState(0);
  const columnWidth = frameWidth ? profileColumnWidth(frameWidth - firstWidth, profiles.length, minColumnWidth) : minColumnWidth;
  const overflows = frameWidth > 0 && profiles.length * minColumnWidth > frameWidth - firstWidth;
  const scroller = useRef<ScrollView>(null);
  useEffect(() => { if (overflows) scroller.current?.flashScrollIndicators(); }, [overflows]);
  const line = { borderColor: t.colors.border, borderBottomWidth: StyleSheet.hairlineWidth };
  const cellStyle = { width: columnWidth, padding: t.spacing.sm, alignItems: 'center' as const, justifyContent: 'center' as const };
  const head = [styles.body, { color: t.colors.textSecondary }];

  const row = (key: string, header: React.ReactNode, cells: React.ReactNode, last = false) =>
    <View key={key} style={[{ flexDirection: 'row' }, !last && line]}>
      <Animated.View testID={`bundle-matrix-head-${key}`} style={{
        width: firstWidth, padding: t.spacing.sm, justifyContent: 'center', zIndex: 1, backgroundColor: t.colors.surfaceMuted,
        borderRightWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, transform: [{ translateX: scrollX }],
      }}>{header}</Animated.View>
      {cells}
    </View>;
  const mark = (cell: MatrixCell) => cell.state === 'always'
    ? { sign: '●', label: translate('agents:always') }
    : { sign: '○', label: translate('agents:overview.condition', { condition: cell.condition }) };
  const marks = (key: string, values: Record<string, MatrixCell>) => profiles.map(profile => {
    const cell = values[profile.agent_id];
    const shown = cell ? mark(cell) : null;
    return <View key={profile.agent_id} testID={`bundle-matrix-cell-${key}-${profile.agent_id}`} style={cellStyle}
      accessible={!!shown} accessibilityLabel={shown ? `${profileLabel(profile)} · ${shown.label}` : undefined}>
      {shown ? <Text style={styles.body}>{shown.sign}</Text> : null}
    </View>;
  });
  const total = (key: string, label: string, values: Record<string, MatrixCell>, last = false) =>
    row(key, <WrappedText style={styles.body}>{label}</WrappedText>, marks(key, values), last);
  const profileHead = (profile: OverviewProfile) => <View key={profile.agent_id} style={[cellStyle, { justifyContent: 'flex-end' }]}>
    <WrappedText style={[styles.meta, wrapAnywhere, { textAlign: 'center' }]}>{profileLabel(profile)}</WrappedText>
    {profile.status === 'error' ? <WrappedText style={[styles.meta, { color: t.colors.errorText, textAlign: 'center' }]}>{translate('agents:overview.unreadable')}</WrappedText> : null}
  </View>;

  return <View testID="bundle-matrix" onLayout={event => setFrameWidth(event.nativeEvent.layout.width - 2 * StyleSheet.hairlineWidth)} style={{ borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, borderRadius: t.radius.floor, backgroundColor: t.colors.surfaceMuted, overflow: 'hidden' }}>
    <Animated.ScrollView ref={scroller} horizontal testID="bundle-matrix-scroll" scrollEventThrottle={16} bounces={false}
      onScroll={Animated.event([{ nativeEvent: { contentOffset: { x: scrollX } } }], { useNativeDriver: Platform.OS !== 'web' })}>
      <View style={{ minWidth: frameWidth }}>
        {row('legend', <View style={{ gap: t.spacing.xs }}>
          <Text style={head}>● {translate('agents:always')}</Text>
          <Text style={head}>○ {translate('agents:overview.conditional')}</Text>
        </View>, profiles.map(profileHead))}
        {rows.map(item => {
          const title = item.title ?? item.node_id.slice(0, 8);
          const conditions = Array.from(new Set(Object.values(item.cells).flatMap(cell => cell.state === 'conditional' ? [cell.condition] : [])));
          return row(item.node_id, <>
            <WrappedText style={styles.body}>{item.parent ? <Text style={{ color: t.colors.textMuted }}>{item.parent} / </Text> : null}{title}</WrappedText>
            {conditions.length ? <WrappedText style={styles.meta}>{conditions.join(' · ')}</WrappedText> : null}
          </>, marks(item.node_id, item.cells));
        })}
        {total('own-guides', translate('agents:overview.perProfile'), ownGuides)}
        {total('own-skills', translate('agents:skill.list'), ownSkills, true)}
      </View>
    </Animated.ScrollView>
  </View>;
}
