import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight } from "lucide-react";

import "./agent-settings.css";

export function focusNodeRow(element: Element) {
  element.closest("[data-node-id]")?.querySelector<HTMLElement>("button.agent-node-toggle")?.focus();
}

export function AgentNodeRow({ nodeId, connected, summary, control, note, expanded = false, onToggle, variant, children }: {
  nodeId: string;
  connected: boolean;
  summary?: ReactNode;
  control?: ReactNode;
  note?: ReactNode;
  expanded?: boolean;
  onToggle?(): void;
  variant?: "field";
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const bodyId = useId();
  const status = t(connected ? "agents.node.connected" : "agents.node.disconnected");
  const head = (
    <>
      {onToggle ? <ChevronRight className="agent-node-chevron" aria-hidden="true" />
        : variant === "field" ? null : <span className="agent-node-chevron" aria-hidden="true" />}
      <span role="img" aria-label={status} title={status} className="agent-node-dot" data-state={connected ? "on" : "down"} />
      <span className="agent-node-name" title={nodeId}>{nodeId}</span>
      {summary ? <span className="agent-node-summary">{summary}</span> : null}
    </>
  );
  return (
    <div className="agent-node-row" data-node-id={nodeId} data-variant={variant}>
      <div className="agent-node-head">
        {onToggle
          ? <button type="button" className="agent-node-toggle" aria-expanded={expanded} aria-controls={expanded ? bodyId : undefined} onClick={onToggle}>{head}</button>
          : <div className="agent-node-toggle">{head}</div>}
        {control ? <div className="agent-node-control">{control}</div> : null}
      </div>
      {note ? <div className="agent-node-note">{note}</div> : null}
      {expanded ? <div id={bodyId} className="agent-node-body">{children}</div> : null}
    </div>
  );
}
