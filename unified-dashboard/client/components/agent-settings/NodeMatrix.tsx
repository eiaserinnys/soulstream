import { useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Check } from "lucide-react";
import { Button } from "@seosoyoung/soul-ui";

import "./agent-node-overrides.css";

export interface MatrixColumn {
  nodeId: string;
  connected: boolean;
  placed: boolean;
}

export interface MatrixCell {
  text: string;
  value?: string;
  tone: "same" | "differs" | "plain" | "muted" | "error";
  source?: "default" | "node";
  busy?: boolean;
  open?(): void;
}

export interface MatrixRow {
  key: string;
  label: string;
  base: string | null;
  cell(nodeId: string, render: (cell: MatrixCell) => ReactNode): ReactNode;
}

const NARROW_QUERY = "(max-width: 639px)";

function subscribeNarrow(onChange: () => void) {
  const media = window.matchMedia?.(NARROW_QUERY);
  media?.addEventListener("change", onChange);
  return () => media?.removeEventListener("change", onChange);
}
const narrowNow = () => window.matchMedia?.(NARROW_QUERY).matches ?? false;

export function NodeMatrix({ columns, rows, onPlace }: { columns: MatrixColumn[]; rows: MatrixRow[]; onPlace(nodeId: string): void }) {
  const narrow = useSyncExternalStore(subscribeNarrow, narrowNow);
  return narrow
    ? <StackedNodes columns={columns} rows={rows} onPlace={onPlace} />
    : <MatrixTable columns={columns} rows={rows} onPlace={onPlace} />;
}

function NodeState({ connected }: { connected: boolean }) {
  const { t } = useTranslation();
  return (
    <small className="agent-matrix-state">
      <span className="agent-node-dot" data-state={connected ? "on" : "down"} aria-hidden="true" />
      <span>{t(connected ? "agents.node.connected" : "agents.node.disconnected")}</span>
    </small>
  );
}

function Unplaced({ nodeId, onPlace }: { nodeId: string; onPlace(nodeId: string): void }) {
  const { t } = useTranslation();
  return (
    <div className="agent-matrix-unplaced">
      <span className="agent-matrix-chip" data-tone="error">{t("agents.matrix.unplaced")}</span>
      <Button type="button" size="sm" variant="outline" aria-label={t("agents.matrix.placeNode", { node: nodeId })} onClick={() => onPlace(nodeId)}>
        {t("agents.matrix.place")}
      </Button>
    </div>
  );
}

function Value({ cell, text }: { cell: MatrixCell; text: string }) {
  return <span className="agent-matrix-chip" data-tone={cell.tone} role={cell.busy ? "status" : undefined}>{text}</span>;
}

function CellFrame({ cell, label, className, children }: { cell: MatrixCell; label: string; className: string; children: ReactNode }) {
  return cell.open
    ? <button type="button" className={className} aria-label={label} onClick={cell.open}>{children}</button>
    : <div className={className}>{children}</div>;
}

function MatrixTable({ columns, rows, onPlace }: { columns: MatrixColumn[]; rows: MatrixRow[]; onPlace(nodeId: string): void }) {
  const { t } = useTranslation();
  const placedCount = columns.filter((column) => column.placed).length;
  return (
    <div className="agent-matrix-scroll">
      <table className="agent-matrix" data-testid="agent-node-matrix" aria-label={t("agents.matrix.title")}
        style={{ "--agent-matrix-nodes": columns.length } as CSSProperties}>
        <thead>
          <tr>
            <th scope="col"><span>{t("agents.matrix.field")}</span><small>{t("agents.matrix.default")}</small></th>
            {columns.map(({ nodeId, connected }) => (
              <th key={nodeId} scope="col" data-matrix-node={nodeId}>
                <span className="agent-matrix-node" data-v3-selectable-content="true">{nodeId}</span>
                <NodeState connected={connected} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr data-matrix-row="placement">
            <th scope="row"><span>{t("agents.matrix.placement")}</span><small>{t("agents.matrix.places", { count: placedCount })}</small></th>
            {columns.map(({ nodeId, placed }) => (
              <td key={nodeId} data-matrix-node={nodeId}>
                {placed
                  ? <span className="agent-matrix-placed"><Check aria-hidden="true" />{t("agents.matrix.placed")}</span>
                  : <Unplaced nodeId={nodeId} onPlace={onPlace} />}
              </td>
            ))}
          </tr>
          {rows.map((row) => (
            <tr key={row.key} data-matrix-row={row.key}>
              <th scope="row"><span>{row.label}</span>{row.base === null ? null : <small>{row.base}</small>}</th>
              {columns.map(({ nodeId, placed }) => (
                <td key={nodeId} data-matrix-node={nodeId}>
                  {placed ? row.cell(nodeId, (cell) => (
                    <CellFrame cell={cell} className="agent-matrix-cell" label={`${nodeId} ${row.label}: ${cell.text}`}>
                      <Value cell={cell} text={cell.text} />
                    </CellFrame>
                  )) : <span className="agent-matrix-blank">–</span>}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function StackedNodes({ columns, rows, onPlace }: { columns: MatrixColumn[]; rows: MatrixRow[]; onPlace(nodeId: string): void }) {
  const { t } = useTranslation();
  return (
    <div className="agent-matrix-stack" data-testid="agent-node-matrix">
      {columns.map(({ nodeId, connected, placed }) => (
        <section key={nodeId} data-matrix-node={nodeId} aria-label={nodeId}>
          <h4>
            <span className="agent-matrix-node" data-v3-selectable-content="true">{nodeId}</span>
            <NodeState connected={connected} />
          </h4>
          {placed ? (
            <>
              <p className="agent-matrix-caption">{t("agents.matrix.effective")}</p>
              <ul>
                {rows.map((row) => (
                  <li key={row.key} data-matrix-row={row.key}>
                    {row.cell(nodeId, (cell) => (
                      <CellFrame cell={cell} className="agent-matrix-line" label={`${nodeId} ${row.label}: ${cell.value ?? cell.text}`}>
                        <span className="agent-matrix-line-label">{row.label}</span>
                        <Value cell={{ ...cell, tone: cell.tone === "same" ? "plain" : cell.tone }} text={cell.value ?? cell.text} />
                        {cell.source ? (
                          <span className="agent-matrix-source" data-source={cell.source}>
                            {t(cell.source === "node" ? "agents.matrix.nodeOnly" : "agents.matrix.fromDefault")}
                          </span>
                        ) : null}
                      </CellFrame>
                    ))}
                  </li>
                ))}
              </ul>
            </>
          ) : <Unplaced nodeId={nodeId} onPlace={onPlace} />}
        </section>
      ))}
    </div>
  );
}
