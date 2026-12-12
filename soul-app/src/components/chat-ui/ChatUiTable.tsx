import { useTranslation } from "react-i18next";
import { useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { DisplayText } from './DisplayText';
import { LinearGradient } from 'expo-linear-gradient';
import { renderDisplayValue, type Cell } from '@soulstream/chat-ui';
import { useTokens } from '../../theme';
import { useOpenContentLink } from '../../hooks/useOpenContentLink';
import { ChatUiBadge, DisplayLabel, type DisplayProps } from './ChatUiDisplayParts';
import { boxWidthFor, mixColor, useChatUiText, useChatUiWidth, useDisplayFrame } from './chatUiDisplayStyle';

const FIRST_COLUMN_SHARE = 0.48;
type Measured = Record<string, number>;
const grow = (key: string, value: number) => (previous: Measured) =>
  (previous[key] ?? 0) >= value ? previous : { ...previous, [key]: value };

export function ChatUiTable(props: DisplayProps<'table'>) {
  const { width } = useChatUiWidth();
  return <TableBody key={width ?? 'unmeasured'} {...props} answerWidth={width} />;
}

function TableBody({ node, doc, state, presentation, answerWidth }: DisplayProps<'table'> & { answerWidth: number | null }) {
  const { t: appT } = useTranslation();
  const translate = (key: string, options?: Record<string, unknown>) => appT(key.replace(/^shared\./, "shared:"), options);
  const t = useTokens();
  const text = useChatUiText(presentation);
  const { frame, panel, line } = useDisplayFrame(presentation);
  const openLink = useOpenContentLink();
  const [widths, setWidths] = useState<Measured>({});
  const [heights, setHeights] = useState<Measured>({});
  const [edges, setEdges] = useState({ offset: 0, viewport: 0, content: 0 });
  const [first, ...rest] = node.columns;
  const wrapWidth = t.uiSpacing.xxl * 7;
  const rowCount = node.rows.length + 1;

  const cellContent = (value: Cell, unit?: string): ReactNode => {
    if (value == null) return null;
    if (typeof value === 'object' && 'label' in value) {
      if ('tone' in value) return <ChatUiBadge {...value} />;
      return <DisplayText accessibilityRole="link" onPress={() => { void openLink(value.url); }}
        style={[text.body, { color: t.colors.link, textDecorationLine: 'underline' }]}>{value.label}</DisplayText>;
    }
    return renderDisplayValue(doc, state, value, unit, translate);
  };
  const cellPadding = t.uiSpacing.md;
  const measureWidth = (column: number) => (event: LayoutChangeEvent) => setWidths(grow(String(column), boxWidthFor(event.nativeEvent.layout.width)));
  const measureHeight = (part: 'fixed' | 'scroll', row: number) => (event: LayoutChangeEvent) =>
    setHeights(grow(`${part}/${row}`, Math.ceil(event.nativeEvent.layout.height)));
  const rowHeight = (row: number) => Math.max(heights[`fixed/${row}`] ?? 0, heights[`scroll/${row}`] ?? 0) || undefined;
  const columnWidth = (column: number) => widths[String(column)] === undefined ? undefined : widths[String(column)]! + cellPadding * 2;
  const naturalFirst = columnWidth(0);
  const firstWidth = naturalFirst !== undefined && answerWidth !== null ? Math.min(naturalFirst, answerWidth * FIRST_COLUMN_SHARE) : undefined;
  const headerBackground = mixColor(t.colors.textPrimary, panel, 0.05);

  const cell = (column: number, row: number, children: ReactNode, numeric: boolean, wrap: boolean) => {
    const header = row === 0;
    const fixedWidth = column === 0 ? firstWidth : wrap ? wrapWidth : columnWidth(column);
    const content = typeof children === 'string' || typeof children === 'number'
      ? <DisplayText numberOfLines={column === 0 || wrap ? undefined : 1} style={[header ? text.label : text.body, { textAlign: numeric ? 'right' : 'left' },
        column === 0 && !header && { fontWeight: '600' }]}>{children}</DisplayText>
      : children;
    return <View key={column} style={{ paddingVertical: t.uiSpacing.sm, paddingHorizontal: cellPadding, justifyContent: 'center',
      alignItems: numeric ? 'flex-end' : 'flex-start', ...(fixedWidth !== undefined ? { width: fixedWidth } : {}) }}>
      <View onLayout={wrap && column !== 0 ? undefined : measureWidth(column)} style={{ maxWidth: '100%' }}>{content}</View>
    </View>;
  };
  const rowStyle = (row: number, part: 'fixed' | 'scroll') => ({
    flexDirection: 'row' as const, minHeight: rowHeight(row), backgroundColor: row === 0 ? headerBackground : panel,
    ...(row < rowCount - 1 ? { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: line } : {}),
    ...(part === 'fixed' && edges.offset > 0 ? { borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: line } : {}),
  });
  const rows = [null, ...node.rows];
  const moreRight = edges.content - edges.viewport - edges.offset > 1;
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offset = event.nativeEvent.contentOffset.x;
    setEdges(previous => previous.offset === offset ? previous : { ...previous, offset });
  };

  return <View>
    {node.label && <DisplayLabel presentation={presentation}>{node.label}</DisplayLabel>}
    <View style={[frame, { flexDirection: 'row' }]} accessibilityLabel={node.label}>
      <View testID={`chat-ui-table-fixed-${node.id}`} style={{ zIndex: 1 }}>
        {first && rows.map((row, index) => <View key={index} onLayout={measureHeight('fixed', index)} style={rowStyle(index, 'fixed')}>
          {cell(0, index, row ? cellContent(row[first.key] ?? null, first.unit) : first.label, first.type === 'number', true)}
        </View>)}
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <ScrollView testID={`chat-ui-table-scroll-${node.id}`} horizontal bounces={false} scrollEventThrottle={16} onScroll={onScroll}
          onLayout={event => { const viewport = event.nativeEvent.layout.width; setEdges(previous => ({ ...previous, viewport })); }}
          onContentSizeChange={content => setEdges(previous => ({ ...previous, content }))}
          contentContainerStyle={{ flexGrow: 1 }}>
          <View style={{ flexGrow: 1 }}>{rows.map((row, index) => <View key={index} onLayout={measureHeight('scroll', index)} style={rowStyle(index, 'scroll')}>
            {rest.map((column, i) => cell(i + 1, index, row ? cellContent(row[column.key] ?? null, column.unit) : column.label,
              column.type === 'number', column.wrap === true))}
          </View>)}</View>
        </ScrollView>
        {moreRight && <LinearGradient pointerEvents="none" testID={`chat-ui-table-more-${node.id}`} colors={[`${panel}00`, panel]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }}
          style={{ position: 'absolute', top: 0, bottom: 0, right: 0, width: t.uiSpacing.xl }} />}
      </View>
    </View>
  </View>;
}
