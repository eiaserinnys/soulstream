import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, TouchableOpacity, View } from 'react-native';
import { useTokens } from '../../../theme';
import { DisclosureIcon } from '../../DisclosureIcon';
import { AgentNodeDots, useIdentifierStyle } from './agentParts';

/** 노드 한 줄: 연결 점, 노드 이름, 요약, 컨트롤, 펼침. MCP 탭과 노드 탭이 같이 쓴다. */
export function AgentNodeRow({ testID, nodeId, emptyLabel, connected, summary, control, note, action, expanded, onToggle, children }: {
  testID?: string;
  nodeId: string;
  /** 노드를 아직 고르지 않았을 때 이름 자리에 서는 보통 글꼴 글. */
  emptyLabel?: string;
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
  const head = <>
    <AgentNodeDots nodes={[{ label: translate(connected ? 'agents:node.connected' : 'agents:node.disconnected'), state: connected ? 'on' : 'off' }]}/>
    {nodeId || !emptyLabel
      ? <Text numberOfLines={1} style={[identifier, { color: t.colors.textPrimary, flexShrink: 1 }]}>{nodeId}</Text>
      : <Text numberOfLines={1} style={[t.foundation.typography.body, { color: t.colors.textMuted, flexShrink: 1 }]}>{emptyLabel}</Text>}
    {summary ? <Text numberOfLines={1} style={[t.foundation.typography.meta, { color: t.colors.textMuted, flexShrink: 1 }]}>{summary}</Text> : null}
    <View style={{ flex: 1 }}/>
    {onToggle ? <DisclosureIcon expanded={!!expanded}/> : null}
  </>;
  const headLayout = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: t.spacing.sm };
  return <View style={{ gap: t.spacing.sm }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.spacing.sm }}>
      {onToggle
        ? <TouchableOpacity testID={testID} accessibilityRole="button" accessibilityLabel={nodeId} accessibilityState={{ expanded: !!expanded }} aria-expanded={!!expanded} style={{ flex: 1, minWidth: 0, minHeight: t.hitTarget.min, ...headLayout }} onPress={onToggle}>{head}</TouchableOpacity>
        : <View testID={testID} style={{ flex: 1, minWidth: 0, minHeight: t.hitTarget.min, ...headLayout }}>{head}</View>}
      {action}
    </View>
    {control}
    {note}
    {expanded ? children : null}
  </View>;
}
