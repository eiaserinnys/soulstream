import { Pressable, StyleSheet, View } from 'react-native';
import { DisplayText } from './DisplayText';
import { renderDisplayValue, renderDisplayValueParts, type ChatUiState, type Node, type NormalizedChatUiDocumentV1 } from '@soulstream/chat-ui';
import { ChatUiBadge, DisplayLabel, type DisplayNode, type DisplayProps } from './ChatUiDisplayParts';
import { useTokens } from '../../theme';
import { withAlphaColor } from '../StatusPulseDecoration';
import { useOpenContentLink } from '../../hooks/useOpenContentLink';
import { ChatUiBars, ChatUiLine } from './ChatUiCharts';
import { ChatUiFlow } from './ChatUiFlow';
import { ChatUiHtml, ChatUiImage } from './ChatUiMedia';
import { ChatUiTable } from './ChatUiTable';
import { toneColors, useChatUiText, useChatUiWidth, useDisplayFrame, type ChatUiPresentation } from './chatUiDisplayStyle';

const comparisonMarks = { yes: '✓', no: '×', partial: '−' };

export function isDisplayNode(node: Node): node is DisplayNode {
  return ['stats', 'badge', 'table', 'list', 'bars', 'line', 'steps', 'compare', 'flow', 'image', 'html'].includes(node.kind);
}

function Stats({ node, doc, state, presentation }: DisplayProps<'stats'>) {
  const t = useTokens();
  const text = useChatUiText(presentation);
  const { frame, panel, line } = useDisplayFrame(presentation);
  const width = useChatUiWidth();
  const count = node.tiles.length;
  const across = count === 4 ? (width.statsFourAcross ? 4 : 2) : count === 3 ? (width.statsThreeAcross ? 3 : 1) : count;
  const rows = Array.from({ length: Math.ceil(count / across) }, (_, row) => node.tiles.slice(row * across, row * across + across));
  return <View testID={`chat-ui-stats-${node.id}`}>
    {node.label && <DisplayLabel presentation={presentation}>{node.label}</DisplayLabel>}
    <View style={[frame, { backgroundColor: line, gap: StyleSheet.hairlineWidth }]}>
      {rows.map((tiles, row) => <View key={row} style={{ flexDirection: 'row', gap: StyleSheet.hairlineWidth }}>
        {tiles.map((tile, i) => {
          const tone = toneColors(t, tile.tone);
          const { text: value, symbol } = renderDisplayValueParts(doc, state, tile.value, tile.unit);
          const valueColor = tile.tone === 'warn' || tile.tone === 'bad' ? tone.text : t.colors.textPrimary;
          return <View key={i} testID="chat-ui-stat" style={{ flex: 1, minWidth: 0, backgroundColor: panel, paddingVertical: t.uiSpacing.md,
            paddingHorizontal: t.uiSpacing.lg, gap: t.uiSpacing.xs }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.sm }}>
              <View style={{ width: t.uiSpacing.sm * 0.75, height: t.uiSpacing.sm * 0.75, borderRadius: t.radius.capsule,
                backgroundColor: tile.tone ? tone.fill : t.colors.textTertiary }} />
              <DisplayText style={[text.meta, { flexShrink: 1 }]}>{tile.label}</DisplayText>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: t.uiSpacing.xs }}>
              <DisplayText testID="chat-ui-stat-value" style={[text.value, { color: valueColor, flexShrink: 1, minWidth: 0, maxWidth: '100%' }]}>{value}</DisplayText>
              {symbol ? <DisplayText style={text.meta}>{symbol}</DisplayText> : null}
            </View>
            {tile.note ? <DisplayText style={[text.meta, { color: t.colors.textTertiary }]}>{tile.note}</DisplayText> : null}
          </View>;
        })}
      </View>)}
    </View>
  </View>;
}

function List({ node, doc, state, presentation }: DisplayProps<'list'>) {
  const t = useTokens();
  const text = useChatUiText(presentation);
  const { frame, line } = useDisplayFrame(presentation);
  const openLink = useOpenContentLink();
  const badgeOffset = Math.max(0, ((text.body.lineHeight ?? 0) - (t.foundation.typography.meta.lineHeight + t.uiSpacing.xxs * 2)) / 2);
  return <View>
    {node.label && <DisplayLabel presentation={presentation}>{node.label}</DisplayLabel>}
    <View style={frame}>{node.items.map((item, i) => {
      const content = <>
        <View style={{ flex: 1, minWidth: 0 }}>
          <DisplayText numberOfLines={2} style={[text.body, { fontWeight: '600' }]}>
            {node.numbered && <DisplayText style={{ color: t.colors.textTertiary, fontWeight: '500' }}>{i + 1}. </DisplayText>}{item.title}
          </DisplayText>
          {item.note ? <DisplayText numberOfLines={1} style={text.meta}>{item.note}</DisplayText> : null}
        </View>
        {(item.badge || item.value !== undefined) && <View style={{ alignItems: 'flex-end', justifyContent: 'space-between', maxWidth: '40%' }}>
          {item.badge ? <View style={{ marginTop: badgeOffset }}><ChatUiBadge {...item.badge} /></View> : <View />}
          {item.value !== undefined && <DisplayText numberOfLines={1} style={text.meta}>{renderDisplayValue(doc, state, item.value)}</DisplayText>}
        </View>}
      </>;
      const rowStyle = { flexDirection: 'row' as const, gap: t.uiSpacing.md, paddingVertical: t.uiSpacing.md, paddingHorizontal: t.uiSpacing.lg,
        ...(i ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: line } : {}) };
      return item.url
        ? <Pressable key={item.id} accessibilityRole="link" accessibilityLabel={item.title} onPress={() => { void openLink(item.url!); }}
          style={({ pressed }) => [rowStyle, { minHeight: t.hitTarget.min, alignSelf: 'stretch' }, pressed && { backgroundColor: t.colors.accentTint }]}>{content}</Pressable>
        : <View key={item.id} style={rowStyle}>{content}</View>;
    })}</View>
  </View>;
}

function Steps({ node, presentation }: DisplayProps<'steps'>) {
  const t = useTokens();
  const text = useChatUiText(presentation);
  const { panel, line } = useDisplayFrame(presentation);
  const dot = t.uiSpacing.md;
  const rail = t.uiSpacing.xl;
  const dotTop = ((text.body.lineHeight ?? dot) - dot) / 2;
  return <View>{node.items.map((item, i) => {
    const last = i === node.items.length - 1;
    const fill = item.state === 'done' ? t.colors.success : item.state === 'current' ? t.colors.accent : item.state === 'failed' ? t.colors.error : undefined;
    const titleStyle = item.state === 'failed' ? { color: t.colors.errorText, fontWeight: '600' as const }
      : item.state === 'current' ? { fontWeight: '600' as const } : item.state === 'pending' ? { color: t.colors.textSecondary } : null;
    return <View key={i} style={{ flexDirection: 'row', gap: t.uiSpacing.md, paddingBottom: last ? 0 : t.uiSpacing.lg }}>
      {!last && <View style={{ position: 'absolute', left: (rail - t.uiSpacing.xxs) / 2, top: dotTop + dot + t.uiSpacing.xs, bottom: t.uiSpacing.xs - dotTop,
        width: t.uiSpacing.xxs, backgroundColor: item.state === 'done' ? t.colors.success : line }} />}
      <View style={{ width: rail, alignItems: 'center', paddingTop: dotTop }}>
        <View style={{ width: dot, height: dot, borderRadius: t.radius.capsule, borderWidth: t.uiSpacing.xxs,
          borderColor: fill ?? t.colors.textDisabled, backgroundColor: fill ?? panel,
          ...(item.state === 'current' ? { boxShadow: [{ offsetX: 0, offsetY: 0, blurRadius: 0, spreadDistance: t.uiSpacing.xs, color: withAlphaColor(t.colors.accent, 0.22) }] } : {}) }} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <DisplayText style={[text.body, titleStyle]}>{item.title}</DisplayText>
        {item.note ? <DisplayText style={text.meta}>{item.note}</DisplayText> : null}
      </View>
      {item.time ? <DisplayText style={[text.meta, { color: t.colors.textTertiary, lineHeight: text.body.lineHeight }]}>{item.time}</DisplayText> : null}
    </View>;
  })}</View>;
}

function Compare({ node, doc, state, presentation }: DisplayProps<'compare'>) {
  const t = useTokens();
  const text = useChatUiText(presentation);
  const { frame } = useDisplayFrame(presentation);
  const sideBySide = useChatUiWidth().compareSideBySide;
  return <View testID={`chat-ui-compare-${node.id}`} style={{ flexDirection: sideBySide ? 'row' : 'column', gap: t.uiSpacing.md }}>
    {node.columns.map(column => <View key={column.id} style={[frame, { paddingVertical: t.uiSpacing.md, paddingHorizontal: t.uiSpacing.lg, minWidth: 0 },
      sideBySide && { flex: 1 }, column.selected && { borderColor: t.colors.accent }]}>
      <DisplayText numberOfLines={1} style={[text.label, column.selected && { color: t.colors.accent }]}>{column.title}</DisplayText>
      {column.items.map((item, i) => <View key={i} style={{ flexDirection: 'row', gap: t.uiSpacing.sm, marginTop: t.uiSpacing.sm }}>
        <DisplayText testID="chat-ui-compare-mark" style={[text.body, { width: t.uiSpacing.lg, color: t.colors.textTertiary }]}>{item.mark ? comparisonMarks[item.mark] : ''}</DisplayText>
        <DisplayText style={[text.body, { flex: 1, minWidth: 0 }]}>{renderDisplayValue(doc, state, item.text)}</DisplayText>
      </View>)}
    </View>)}
  </View>;
}

export function ChatUiDisplay(props: { node: DisplayNode; doc: NormalizedChatUiDocumentV1; state: ChatUiState; presentation: ChatUiPresentation }) {
  const { node } = props;
  switch (node.kind) {
    case 'stats': return <Stats {...props} node={node} />;
    case 'badge': return <View style={{ alignSelf: 'flex-start' }}><ChatUiBadge label={node.label} tone={node.tone} /></View>;
    case 'table': return <ChatUiTable {...props} node={node} />;
    case 'list': return <List {...props} node={node} />;
    case 'bars': return <ChatUiBars {...props} node={node} />;
    case 'line': return <ChatUiLine {...props} node={node} />;
    case 'steps': return <Steps {...props} node={node} />;
    case 'compare': return <Compare {...props} node={node} />;
    case 'flow': return <ChatUiFlow {...props} node={node} />;
    case 'image': return <ChatUiImage {...props} node={node} />;
    case 'html': return <ChatUiHtml {...props} node={node} />;
  }
}
