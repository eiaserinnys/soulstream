import type { ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import "./v3-card-check-items.css";

export function FoldedGroupToggle({ icon, label, actionLabel, expanded, controls, onToggle }: {
  icon: ReactNode; label: string; actionLabel: string; expanded: boolean; controls?: string; onToggle(): void;
}) {
  return <button type="button" className="v3-folded-toggle" aria-label={actionLabel} aria-expanded={expanded} aria-controls={controls} onClick={onToggle}>
    <span className="v3-card-confirmed-icon">{icon}</span><span>{label}</span>
    {expanded ? <ChevronUp className="h-4 w-4" aria-hidden="true"/> : <ChevronDown className="h-4 w-4" aria-hidden="true"/>}
  </button>;
}
