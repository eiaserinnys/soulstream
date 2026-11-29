import { clockOptions } from "@soulstream/i18n";
import { formatTickValue, GRID_POSITIONS, lineLayout, tickPosition, type Node, type NormalizedChatUiDocumentV1, type TimeLabel } from '@soulstream/chat-ui';

type Line = Extract<Node, { kind: 'line' }>;
export function ChartHeading({ label, series }: { label?: string; series?: { label: string }[] }) {
  if (!label && !series) return null;
  return <div className="chat-ui-chart-heading">
    {label && <div className="chat-ui-display-label">{label}</div>}
    {series && <div className="chat-ui-chart-legend">{series.map((item, index) =>
      <span key={index} data-series={index}><i />{item.label}</span>
    )}</div>}
  </div>;
}

const localTime: TimeLabel = (time, sameDay) => new Intl.DateTimeFormat(undefined, {
  ...clockOptions(),
  ...(sameDay ? {} : { month: '2-digit', day: '2-digit' }),
}).format(time);

export function ChatUiLine({ node, doc }: { node: Line; doc: NormalizedChatUiDocumentV1 }) {
  const unit = node.unit ? doc.units[node.unit]?.symbol ?? '' : '';
  const layout = lineLayout(node, unit, localTime);
  return <section className="chat-ui-display-container"><ChartHeading label={node.label} series={node.series.length > 1 ? node.series : undefined} />
    <div className="chat-ui-chart" role="img" aria-label={layout.description}>
      <div className="chat-ui-chart-scale">{layout.ticks.map(value => <span key={value} style={{ top: `${tickPosition(layout.ticks, value)}%` }}>{formatTickValue(value)}{unit}</span>)}
        {node.baseline && layout.baseline?.showLabel && <span className="chat-ui-chart-limit-label" title={node.baseline.label} style={{ top: `${layout.baseline.labelY}%` }}>{node.baseline.value}{unit}</span>}
      </div>
      <div className="chat-ui-chart-plot">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">{GRID_POSITIONS.map(position => <line key={position} className="chat-ui-chart-grid" x1="0" x2="100" y1={position} y2={position} />)}
          {layout.baseline && <line className="chat-ui-chart-baseline" x1="0" x2="100" y1={layout.baseline.y} y2={layout.baseline.y} />}
          {layout.series.map((series, index) => <polyline key={index} className="chat-ui-chart-series" data-series={index} points={series.points.map(point => `${point.x},${point.y}`).join(' ')} />)}
        </svg>
        {layout.series.map((series, index) => <span key={index} className="chat-ui-chart-dot" data-series={index} style={{ left: `${series.last.x}%`, top: `${series.last.y}%` }} />)}
      </div>
      <div className="chat-ui-chart-ends">{layout.ends.map(label => <span key={label.index} data-series={label.index} style={{ top: `${label.position}%` }}>{label.value}{unit}</span>)}</div>
      <div className="chat-ui-chart-times"><span>{layout.times.start}</span><span className="chat-ui-chart-middle">{layout.times.middle}</span><span>{layout.times.end}</span></div>
    </div>
  </section>;
}
