import { useState } from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { DisplayText } from './DisplayText';
import Svg, { Circle, Line, Polyline, Rect } from 'react-native-svg';
import { barRatio, barsMax, formatTickValue, GRID_POSITIONS, lineLayout, tickPosition } from '@soulstream/chat-ui';
import { useTokens } from '../../theme';
import type { DisplayProps } from './ChatUiDisplayParts';
import { boxWidthFor, seriesColor, toneColors, useChatUiText, useChatUiWidth } from './chatUiDisplayStyle';

function ChartHeading({ label, series, presentation }: { label?: string; series?: { label: string }[]; presentation: DisplayProps<'bars'>['presentation'] }) {
  const t = useTokens();
  const text = useChatUiText(presentation);
  if (!label && !series) return null;
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: t.uiSpacing.sm, marginBottom: t.uiSpacing.sm }}>
    {label && <DisplayText numberOfLines={1} style={[text.label, { flexShrink: 1 }]}>{label}</DisplayText>}
    {series?.map((item, index) => <View key={index} testID="chat-ui-chart-legend" style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.xs }}>
      <View style={{ width: t.uiSpacing.sm, height: t.uiSpacing.sm, borderRadius: t.radius.capsule, backgroundColor: seriesColor(t, index) }} />
      <DisplayText style={text.meta}>{item.label}</DisplayText>
    </View>)}
  </View>;
}

type Widths = { label: number; value: number };
export function ChatUiBars({ node, doc, presentation }: DisplayProps<'bars'>) {
  const t = useTokens();
  const text = useChatUiText(presentation);
  const { width } = useChatUiWidth();
  const [natural, setNatural] = useState<Widths>({ label: 0, value: 0 });
  const max = barsMax(node);
  const unit = node.unit ? doc.units[node.unit]?.symbol ?? '' : '';
  const track = t.uiSpacing.sm;
  const valueText = (item: typeof node.items[number]) => `${(Array.isArray(item.value) ? item.value : [item.value]).join(' / ')}${unit}`;
  const measure = (key: keyof Widths) => (event: LayoutChangeEvent) => {
    const measured = boxWidthFor(event.nativeEvent.layout.width);
    setNatural(previous => previous[key] >= measured ? previous : { ...previous, [key]: measured });
  };
  const labelWidth = width === null ? undefined : Math.min(natural.label, width * 0.4);
  return <View>
    <ChartHeading label={node.label} series={node.series} presentation={presentation} />
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', opacity: 0, left: 0, top: 0 }}>
      {node.items.map((item, i) => <View key={i} style={{ alignItems: 'flex-start' }}>
        <DisplayText onLayout={measure('label')} style={text.body}>{item.label}</DisplayText>
        <DisplayText onLayout={measure('value')} style={[text.meta, { fontVariant: ['tabular-nums'] }]}>{valueText(item)}</DisplayText>
      </View>)}
    </View>
    <View style={{ gap: t.uiSpacing.sm }}>{node.items.map((item, i) => {
      const values = Array.isArray(item.value) ? item.value : [item.value];
      return <View key={i} testID="chat-ui-bar-row" style={{ flexDirection: 'row', alignItems: 'center', gap: t.uiSpacing.md }}>
        <DisplayText testID="chat-ui-bar-label" numberOfLines={1} style={[text.body, { width: labelWidth, maxWidth: '40%' },
          item.excluded && { color: t.colors.textTertiary, textDecorationLine: 'line-through' }]}>{item.label}</DisplayText>
        <View testID="chat-ui-bar-track" style={{ flex: 1, minWidth: 0, gap: t.uiSpacing.xs }}>{values.map((value, j) => {
          const fill = item.excluded ? t.colors.textDisabled : node.series ? seriesColor(t, j) : item.tone ? toneColors(t, item.tone).fill : t.colors.accent;
          const ratio = barRatio(value, max);
          return <Svg key={j} width="100%" height={track}>
            <Rect x={0} y={0} width="100%" height={track} rx={track / 2} fill={t.colors.border} />
            {ratio > 0 && <Rect testID="chat-ui-bar-fill" x={0} y={0} width={`${ratio * 100}%`} height={track} rx={track / 2} fill={fill} />}
          </Svg>;
        })}</View>
        <DisplayText numberOfLines={1} style={[text.meta, { width: natural.value || undefined, textAlign: 'right', fontVariant: ['tabular-nums'] }]}>{valueText(item)}</DisplayText>
      </View>;
    })}</View>
  </View>;
}

export function ChatUiLine({ node, doc, presentation }: DisplayProps<'line'>) {
  const t = useTokens();
  const text = useChatUiText(presentation);
  const middle = useChatUiWidth().chartMiddleTime;
  const [plot, setPlot] = useState({ width: 0, height: 0 });
  const unit = node.unit ? doc.units[node.unit]?.symbol ?? '' : '';
  const layout = lineLayout(node, unit);
  const scaleText = { ...text.meta, fontVariant: ['tabular-nums' as const] };
  const half = (scaleText.lineHeight ?? 0) / 2;
  const at = (position: number) => ({ position: 'absolute' as const, top: `${position}%` as const, transform: [{ translateY: -half }] });
  const px = (point: { x: number; y: number }) => ({ x: point.x / 100 * plot.width, y: point.y / 100 * plot.height });
  const [labels, setLabels] = useState({ scale: 0, ends: 0 });
  const measure = (key: keyof typeof labels) => (event: LayoutChangeEvent) => {
    const measured = boxWidthFor(event.nativeEvent.layout.width);
    setLabels(previous => previous[key] >= measured ? previous : { ...previous, [key]: measured });
  };
  const scaleWidth = Math.max(t.uiSpacing.xxl + t.uiSpacing.xs, labels.scale + t.uiSpacing.xs);
  const endsWidth = Math.max(t.uiSpacing.xxl + t.uiSpacing.md, labels.ends + t.uiSpacing.xs);
  const scaleLabels = [...layout.ticks.map(value => `${formatTickValue(value)}${unit}`), ...(node.baseline ? [`${node.baseline.value}${unit}`] : [])];
  return <View>
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', opacity: 0, left: 0, top: 0, alignItems: 'flex-start' }}>
      {scaleLabels.map((label, i) => <DisplayText key={`scale-${i}`} onLayout={measure('scale')} style={scaleText}>{label}</DisplayText>)}
      {layout.ends.map(label => <DisplayText key={`end-${label.index}`} onLayout={measure('ends')} style={[scaleText, { fontWeight: '600' }]}>{label.value}{unit}</DisplayText>)}
    </View>
    <ChartHeading label={node.label} series={node.series.length > 1 ? node.series : undefined} presentation={presentation} />
    <View testID={`chat-ui-line-${node.id}`} accessible accessibilityRole="image" accessibilityLabel={layout.description}
      style={{ height: t.uiSpacing.xxl * 5, paddingTop: t.uiSpacing.sm }}>
      <View style={{ flex: 1, flexDirection: 'row' }}>
        <View style={{ width: scaleWidth }}>
          {layout.ticks.map(value => <DisplayText key={value} testID="chat-ui-line-tick" numberOfLines={1} style={[scaleText, at(tickPosition(layout.ticks, value))]}>{formatTickValue(value)}{unit}</DisplayText>)}
          {node.baseline && layout.baseline?.showLabel && <DisplayText numberOfLines={1} accessibilityLabel={node.baseline.label}
            style={[scaleText, at(layout.baseline.labelY), { color: t.colors.warningText }]}>{node.baseline.value}{unit}</DisplayText>}
        </View>
        <View style={{ flex: 1, minWidth: 0 }} onLayout={event => { const { width, height } = event.nativeEvent.layout; setPlot({ width, height }); }}>
          {plot.width > 0 && <Svg width={plot.width} height={plot.height} style={{ overflow: 'visible' }}>
            {GRID_POSITIONS.map(position => <Line key={position} x1={0} x2={plot.width} y1={position / 100 * plot.height} y2={position / 100 * plot.height} stroke={t.colors.border} strokeWidth={1} />)}
            {layout.baseline && <Line x1={0} x2={plot.width} y1={layout.baseline.y / 100 * plot.height} y2={layout.baseline.y / 100 * plot.height}
              stroke={t.colors.warningText} strokeWidth={1} strokeDasharray="4 4" />}
            {layout.series.map((series, index) => <Polyline key={index} fill="none" stroke={seriesColor(t, index)} strokeWidth={2} strokeLinejoin="round"
              points={series.points.map(point => { const p = px(point); return `${p.x},${p.y}`; }).join(' ')} />)}
            {layout.series.map((series, index) => { const p = px(series.last); return <Circle key={index} cx={p.x} cy={p.y} r={3.5} fill={seriesColor(t, index)} />; })}
          </Svg>}
        </View>
        <View style={{ width: endsWidth }}>
          {layout.ends.map(label => <DisplayText key={label.index} numberOfLines={1} style={[scaleText, at(label.position),
            { left: t.uiSpacing.xs, fontWeight: '600', color: seriesColor(t, label.index) }]}>{label.value}{unit}</DisplayText>)}
        </View>
      </View>
      <View style={{ height: t.uiSpacing.xl, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end',
        marginLeft: scaleWidth, marginRight: endsWidth }}>
        <DisplayText style={scaleText}>{layout.times.start}</DisplayText>
        {middle && <DisplayText testID="chat-ui-line-middle-time" style={scaleText}>{layout.times.middle}</DisplayText>}
        <DisplayText style={scaleText}>{layout.times.end}</DisplayText>
      </View>
    </View>
  </View>;
}
