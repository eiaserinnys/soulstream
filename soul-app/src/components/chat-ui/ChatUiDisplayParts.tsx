import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { type BadgeValue, type ChatUiState, type Node, type NormalizedChatUiDocumentV1, type Tone } from '@soulstream/chat-ui';
import { useTokens } from '../../theme';
import { StatusChip } from '../StatusChip';
import { DisplayText } from './DisplayText';
import { toneColors, useChatUiText, useChatUiWidth, useDisplayFrame, type ChatUiPresentation } from './chatUiDisplayStyle';

export type DisplayNode = Extract<Node, { kind: 'stats' | 'badge' | 'table' | 'list' | 'bars' | 'line' | 'steps' | 'compare' | 'flow' | 'image' | 'html' }>;
export type DisplayProps<K extends DisplayNode['kind']> = {
  node: Extract<DisplayNode, { kind: K }>; doc: NormalizedChatUiDocumentV1; state: ChatUiState; presentation: ChatUiPresentation;
};

export function ChatUiBadge({ label, tone }: BadgeValue) {
  const t = useTokens();
  const colors = toneColors(t, tone);
  return <StatusChip label={label} color={colors.text} tint={colors.fill} flush />;
}

export function DisplayLabel({ children, presentation }: { children: string; presentation: ChatUiPresentation }) {
  const t = useTokens();
  const text = useChatUiText(presentation);
  return <DisplayText numberOfLines={1} style={[text.label, { marginBottom: t.uiSpacing.sm }]}>{children}</DisplayText>;
}

export type StatTile = { label: string; text: string; symbol?: string; note?: string; tone?: Tone };

/** Tiles split by hairlines: four go 2x2 and three stack when the answer is narrow. */
export function ChatUiStatsGrid({ tiles, presentation, placeholder }: { tiles: StatTile[]; presentation: ChatUiPresentation; placeholder?: ReactNode }) {
  const t = useTokens();
  const text = useChatUiText(presentation);
  const { frame, panel, line } = useDisplayFrame(presentation);
  const width = useChatUiWidth();
  const count = tiles.length;
  const across = count === 4 ? (width.statsFourAcross ? 4 : 2) : count === 3 ? (width.statsThreeAcross ? 3 : 1) : count;
  const rows = Array.from({ length: Math.ceil(count / across) }, (_, row) => tiles.slice(row * across, row * across + across));
  return <View style={[frame, { backgroundColor: line, gap: StyleSheet.hairlineWidth }]}>
    {rows.map((group, row) => <View key={row} style={{ flexDirection: 'row', gap: StyleSheet.hairlineWidth }}>
      {group.map((tile, i) => {
        const tone = toneColors(t, tile.tone);
        const valueColor = tile.tone === 'warn' || tile.tone === 'bad' ? tone.text : t.colors.textPrimary;
        return <View key={i} testID="chat-ui-stat" style={{ flex: 1, minWidth: 0, backgroundColor: panel, paddingVertical: t.uiSpacing.md,
          paddingHorizontal: t.uiSpacing.lg, gap: t.uiSpacing.xs }}>
          {placeholder ?? <>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.sm }}>
              <View style={{ width: t.uiSpacing.sm * 0.75, height: t.uiSpacing.sm * 0.75, borderRadius: t.radius.capsule,
                backgroundColor: tile.tone ? tone.fill : t.colors.textTertiary }} />
              <DisplayText style={[text.meta, { flexShrink: 1 }]}>{tile.label}</DisplayText>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: t.uiSpacing.xs }}>
              <DisplayText testID="chat-ui-stat-value" style={[text.value, { color: valueColor, flexShrink: 1, minWidth: 0, maxWidth: '100%' }]}>{tile.text}</DisplayText>
              {tile.symbol ? <DisplayText style={text.meta}>{tile.symbol}</DisplayText> : null}
            </View>
            {tile.note ? <DisplayText style={[text.meta, { color: t.colors.textTertiary }]}>{tile.note}</DisplayText> : null}
          </>}
        </View>;
      })}
    </View>)}
  </View>;
}
