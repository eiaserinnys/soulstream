import type { ReactNode } from "react";

import "./agent-settings.css";

export function AgentFormRow({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="agent-form-row">
      {htmlFor
        ? <label className="agent-form-label" htmlFor={htmlFor}>{label}</label>
        : <span className="agent-form-label">{label}</span>}
      <div className="agent-form-control">{children}</div>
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
