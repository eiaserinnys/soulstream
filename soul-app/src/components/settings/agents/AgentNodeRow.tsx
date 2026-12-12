import type { ReactNode, Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, TouchableOpacity, View } from 'react-native';
import { useTokens } from '../../../theme';
import { DisclosureIcon } from '../../DisclosureIcon';
import { WrappedText } from '../context/contextText';
import { useSettingsFormStyles } from '../SettingsFormParts';
import { AgentNodeDots, useIdentifierStyle } from './agentParts';

/** 노드 한 줄: 연결 점, 노드 이름, 요약, 컨트롤, 펼침. MCP 탭과 노드 탭이 같이 쓴다. */
export function AgentNodeRow({ testID, rootRef, headRef, variant, nodeId, label, connected, summary, control, note, action, expanded, onToggle, children }: {
  testID?: string;
  /** 줄 전체. 건너온 줄을 보이게 할 때 잰다. */
  rootRef?: Ref<View>;
  /** 칸 아래 노드별 줄. 이름은 누르는 것이 아니라 제 컨트롤의 이름표다. */
  variant?: 'field';
  /** 펼침 단추. */
  headRef?: Ref<View>;
  nodeId: string;
  /** 주면 노드 이름 자리에 이 이름표를 쓴다(노드 ID 는 아래 고르기 칸에 한 번만 나온다). 점은 노드를 골랐을 때만 그린다. */
  label?: string;
  connected: boolean;
  summary?: string;
  control?: ReactNode;
  note?: ReactNode;
  /** 이름 줄 끝의 단추. */
  action?: ReactNode;
  /** 주면 이름 줄이 펼침 단추가 된다. */
  expanded?: boolean;
  onToggle?(): void;
  children?: ReactNode;
}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const identifier = useIdentifierStyle();
  const styles = useSettingsFormStyles();
  const head = <>
    {nodeId ? <AgentNodeDots nodes={[{ label: translate(connected ? 'agents:node.connected' : 'agents:node.disconnected'), state: connected ? 'on' : 'off' }]}/> : null}
    <View style={{ flex: 1, minWidth: 0 }}>
      {label
        ? <Text numberOfLines={1} style={[styles.label, { marginBottom: 0 }]}>{label}</Text>
        : <Text numberOfLines={1} style={[identifier, { color: t.colors.textPrimary }]}>{nodeId}</Text>}
      {summary ? <WrappedText style={[t.foundation.typography.meta, { color: t.colors.textMuted }]}>{summary}</WrappedText> : null}
    </View>
    {onToggle ? <DisclosureIcon expanded={!!expanded}/> : null}
  </>;
  const headLayout = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: t.spacing.sm };
  const field = variant === 'field';
  const underName = Math.floor((t.hitTarget.min - identifier.lineHeight) / 2);
  return <View ref={rootRef} collapsable={false} style={{ gap: field ? underName : t.spacing.sm }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm }}>
      {onToggle
        ? <TouchableOpacity ref={headRef} testID={testID} accessibilityRole="button" accessibilityLabel={nodeId} accessibilityState={{ expanded: !!expanded }} aria-expanded={!!expanded} style={{ flex: 1, minWidth: 0, minHeight: t.hitTarget.min, ...headLayout }} onPress={onToggle}>{head}</TouchableOpacity>
        : <View testID={testID} style={{ flex: 1, minWidth: 0, minHeight: field ? undefined : t.hitTarget.min, ...headLayout }}>{head}</View>}
      {action}
    </View>
    {control}
    {note}
    {expanded ? children : null}
  </View>;
}
