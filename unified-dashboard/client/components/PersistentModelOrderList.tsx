import { useId, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { DashboardIconCap } from "@seosoyoung/soul-ui";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import "./PersistentModelOrderList.css";

export type ModelOrderRow = {
  name: string;
  labels: { up: string; down: string; remove: string };
  selects: ReactNode[];
};
type Action = "up" | "down" | "remove";

const FOCUS_FALLBACKS: Record<Action, Action[]> = { up: ["up", "down"], down: ["down", "up"], remove: ["remove"] };
const NARROW_QUERY = "(max-width: 639px)";

function subscribeNarrow(onChange: () => void) {
  const media = window.matchMedia?.(NARROW_QUERY);
  media?.addEventListener("change", onChange);
  return () => media?.removeEventListener("change", onChange);
}
const narrowNow = () => window.matchMedia?.(NARROW_QUERY).matches ?? false;

export function ModelOrderList({ rows, disabled, minimum = 0, onMove, onRemove }: {
  rows: ModelOrderRow[];
  disabled: boolean;
  minimum?: number;
  onMove(index: number, delta: -1 | 1): void;
  onRemove(index: number): void;
}) {
  const id = useId();
  const narrow = useSyncExternalStore(subscribeNarrow, narrowNow);
  const listRef = useRef<HTMLDivElement>(null);
  const focusRequest = useRef<{ index: number; action: Action } | null>(null);
  useLayoutEffect(() => {
    const request = focusRequest.current;
    if (!request) return;
    focusRequest.current = null;
    const row = listRef.current?.querySelectorAll("fieldset")[request.index];
    const button = FOCUS_FALLBACKS[request.action]
      .map(action => row?.querySelector<HTMLElement>(`[data-order-action="${action}"]:not(:disabled)`))
      .find(Boolean);
    (button ?? row?.querySelector<HTMLElement>('[role="combobox"]') ?? listRef.current)?.focus();
  });

  return <div ref={listRef} tabIndex={-1} className="model-order-list outline-hidden">
    {rows.map((row, index) => {
      const nameId = `${id}-${index}`;
      const button = (action: Action, label: string, locked: boolean, icon: ReactNode, run: () => void, focusIndex: number) =>
        <DashboardIconCap size="small" data-order-action={action} label={label} disabled={disabled || locked}
          onClick={() => { focusRequest.current = { index: focusIndex, action }; run(); }}>{icon}</DashboardIconCap>;
      const actions = <div key="actions" className="model-order-actions">
        {button("up", row.labels.up, index === 0, <ArrowUp className="size-4" aria-hidden="true" />, () => onMove(index, -1), index - 1)}
        {button("down", row.labels.down, index === rows.length - 1, <ArrowDown className="size-4" aria-hidden="true" />, () => onMove(index, 1), index + 1)}
        {button("remove", row.labels.remove, rows.length <= minimum, <Trash2 className="size-4" aria-hidden="true" />, () => onRemove(index), Math.max(0, Math.min(index, rows.length - 2)))}
      </div>;
      return <fieldset key={index} className="model-order-row" aria-labelledby={nameId} disabled={disabled}>
        <div className="model-order-heading">
          <span id={nameId}>{row.name}</span>
          {narrow ? actions : null}
        </div>
        <div className="model-order-line">
          <div className="model-order-selects" data-stacked={narrow || undefined}>{row.selects}</div>
          {narrow ? null : actions}
        </div>
      </fieldset>;
    })}
  </div>;
}
