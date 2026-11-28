import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { DisplayText } from './DisplayText';
import Svg, { Path } from 'react-native-svg';
import { flowDescription, flowGrid, flowTransposable, routePaths, type FlowCell } from '@soulstream/chat-ui';
import { useTokens } from '../../theme';
import type { DisplayProps } from './ChatUiDisplayParts';
import { mixColor, toneColors, useChatUiText, useChatUiWidth, useDisplayFrame } from './chatUiDisplayStyle';

const ARROW = 8;

function arrowHead(d: string): string {
  const points = d.replace('M ', '').split(' L ').map(point => point.split(' ').map(Number) as [number, number]);
  const [tipX, tipY] = points[points.length - 1]!;
  const [fromX, fromY] = points[points.length - 2]!;
  const length = Math.hypot(tipX - fromX, tipY - fromY) || 1;
  const ux = (tipX - fromX) / length, uy = (tipY - fromY) / length;
  const baseX = tipX - ux * ARROW, baseY = tipY - uy * ARROW;
  return `M ${tipX} ${tipY} L ${baseX - uy * ARROW / 2} ${baseY + ux * ARROW / 2} L ${baseX + uy * ARROW / 2} ${baseY - ux * ARROW / 2} Z`;
}

export function ChatUiFlow(props: DisplayProps<'flow'>) {
  const { width, flowUntransposed } = useChatUiWidth();
  const transposed = flowTransposable(props.node) && !flowUntransposed;
  return <FlowBody key={`${width}/${transposed}`} {...props} width={width} transposed={transposed} />;
}

function FlowBody({ node, presentation, width, transposed }: DisplayProps<'flow'> & { width: number | null; transposed: boolean }) {
  const t = useTokens();
  const text = useChatUiText(presentation);
  const { panel, line } = useDisplayFrame(presentation);
  const { items, columns, rows, singleRow, singleColumn } = flowGrid(node, transposed);
  const [heights, setHeights] = useState<Record<string, number>>({});
  const gap = t.uiSpacing.xxl;
  const lane = t.uiSpacing.xl;
  const top = singleRow ? lane : 0;
  const left = singleColumn ? lane : 0;
  const rowHeight = Math.max(0, ...items.map(item => heights[item.id] ?? 0));
  const cellWidth = width === null ? 0 : (width - left - gap * (columns - 1)) / columns;
  const ready = cellWidth > 0 && rowHeight > 0 && items.every(item => heights[item.id] !== undefined);
  const box = (col: number, row: number) => ({ x: left + (col - 1) * (cellWidth + gap), y: top + (row - 1) * (rowHeight + gap), width: cellWidth, height: rowHeight });
  const paths = ready ? routePaths(node.edges, new Map<string, FlowCell>(items.map(item => [item.id, { col: item.col, row: item.row, box: box(item.col, item.row) }])),
    columns, rows, { x: 0, y: 0 }, gap) : [];
  const stroke = t.colors.textTertiary;

  return <View accessible accessibilityRole="image" accessibilityLabel={flowDescription(node)}>
    <View testID={`chat-ui-flow-${node.id}`} aria-valuetext={transposed ? 'transposed' : 'wide'}
      style={{ paddingTop: top, paddingLeft: left, gap }}>
      {Array.from({ length: rows }, (_, rowIndex) => <View key={rowIndex} style={{ flexDirection: 'row', gap }}>
        {Array.from({ length: columns }, (_, colIndex) => {
          const item = items.find(entry => entry.col === colIndex + 1 && entry.row === rowIndex + 1);
          if (!item) return <View key={colIndex} style={{ flex: 1, minWidth: 0 }} />;
          const tone = item.tone && item.tone !== 'neutral' ? toneColors(t, item.tone).fill : undefined;
          return <View key={colIndex} testID="chat-ui-flow-node" style={{ flex: 1, minWidth: 0 }}>
            <View onLayout={event => { const height = Math.ceil(event.nativeEvent.layout.height); const key = item.id;
              setHeights(previous => previous[key] === height ? previous : { ...previous, [key]: height }); }}
              style={{ minHeight: rowHeight || undefined, paddingVertical: t.uiSpacing.sm, paddingHorizontal: t.uiSpacing.md, borderRadius: t.radius.floor, borderWidth: StyleSheet.hairlineWidth,
                backgroundColor: tone ? mixColor(tone, panel, t.mode === 'dark' ? 0.16 : 0.08) : panel,
                borderColor: tone ? mixColor(tone, line, 0.55) : line }}>
              <DisplayText style={[text.body, { fontWeight: '600' }]}>{item.title}</DisplayText>
              {item.note ? <DisplayText style={text.meta}>{item.note}</DisplayText> : null}
            </View>
          </View>;
        })}
      </View>)}
      {ready && <Svg pointerEvents="none" style={[StyleSheet.absoluteFill, { overflow: 'visible' }]} width={width ?? 0} height={top + rows * rowHeight + (rows - 1) * gap}>
        {paths.map(({ from, to, d }) => <Path key={`${from}/${to}`} testID="chat-ui-flow-edge" d={d} fill="none" stroke={stroke} strokeWidth={2} />)}
        {paths.map(({ from, to, d }) => <Path key={`${from}/${to}/head`} d={arrowHead(d)} fill={stroke} />)}
      </Svg>}
    </View>
  </View>;
}
