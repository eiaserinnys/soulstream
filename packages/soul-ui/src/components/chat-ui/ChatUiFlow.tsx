import { useId, useLayoutEffect, useRef, useState } from 'react';
import { flowDescription, flowGrid, flowTransposable, routePaths, type FlowPath, type Node } from '@soulstream/chat-ui';

type Flow = Extract<Node, { kind: 'flow' }>;

function FlowLayout({ node, transposed }: { node: Flow; transposed: boolean }) {
  const marker = useId();
  const layout = useRef<HTMLDivElement>(null);
  const [paths, setPaths] = useState<FlowPath[]>([]);
  const { items, columns, rows, singleRow, singleColumn } = flowGrid(node, transposed);

  useLayoutEffect(() => {
    const el = layout.current!;
    const boxes = [...el.querySelectorAll<HTMLElement>('.chat-ui-flow-node')];
    const update = () => {
      if (!el.clientWidth) return;
      const cells = new Map(boxes.map((box, i) => [box.dataset.node!, {
        col: items[i]!.col, row: items[i]!.row, box: box.getBoundingClientRect(),
      }]));
      setPaths(routePaths(node.edges, cells, columns, rows, el.getBoundingClientRect(), parseFloat(getComputedStyle(el).columnGap)));
    };
    const observer = new ResizeObserver(update);
    observer.observe(el);
    boxes.forEach(box => observer.observe(box));
    update();
    return () => observer.disconnect();
  }, [node, transposed, columns, rows]);

  return <div ref={layout} className={`chat-ui-flow ${transposed ? 'chat-ui-flow-narrow' : 'chat-ui-flow-wide'}`}
    data-transposed={transposed} data-single-row={singleRow} data-single-column={singleColumn}
    style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, 1fr)` }}>
    <svg aria-hidden="true">
      <defs>
        <marker id={marker} viewBox="0 0 8 8" markerUnits="userSpaceOnUse" markerWidth="8" markerHeight="8" refX="8" refY="4" orient="auto">
          <path d="M0 0 L8 4 L0 8 z" />
        </marker>
      </defs>
      {paths.map(({ from, to, d }) => <path key={`${from}/${to}`} data-from={from} data-to={to} d={d} markerEnd={`url(#${marker})`} />)}
    </svg>
    {items.map(item => <div key={item.id} className="chat-ui-flow-node" data-node={item.id} data-tone={item.tone}
      style={{ gridColumn: item.col, gridRow: item.row }}>
      <strong>{item.title}</strong>{item.note && <div className="chat-ui-display-meta">{item.note}</div>}
    </div>)}
  </div>;
}

export function ChatUiFlow({ node }: { node: Flow }) {
  const transposable = flowTransposable(node);
  return <div className="chat-ui-display-container chat-ui-flow-container" data-transposable={transposable} role="img" aria-label={flowDescription(node)}>
    <FlowLayout node={node} transposed={false} />
    {transposable && <FlowLayout node={node} transposed />}
  </div>;
}
