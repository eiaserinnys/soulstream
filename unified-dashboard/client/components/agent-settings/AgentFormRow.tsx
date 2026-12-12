import type { ReactNode } from "react";

import "./agent-settings.css";

export interface FieldScope {
  field: string;
  pill: ReactNode;
  rows: ReactNode;
}

export function AgentFormRow({ label, htmlFor, scope, children }: { label: string; htmlFor?: string; scope?: FieldScope; children: ReactNode }) {
  const caption = htmlFor
    ? <label className="agent-form-label" htmlFor={htmlFor}>{label}</label>
    : <span className="agent-form-label">{label}</span>;
  return (
    <div className="agent-form-row" data-scope-field={scope?.field}>
      {scope ? <div className="agent-form-head">{caption}{scope.pill}</div> : caption}
      <div className="agent-form-control">{children}</div>
      {scope?.rows ? <div className="agent-form-below">{scope.rows}</div> : null}
    </div>
  );
}

export function AgentSectionHead({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) {
  return (
    <div className="agent-section-head">
      <h3>{title}{note === undefined ? null : <span className="agent-section-note">{note}</span>}</h3>
      {children ? <div className="agent-section-actions">{children}</div> : null}
    </div>
  );
}
