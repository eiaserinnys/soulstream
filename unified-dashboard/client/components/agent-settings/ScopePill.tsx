import { useTranslation } from "react-i18next";
import { ChevronRight } from "lucide-react";

import "./agent-node-overrides.css";

export function ScopePill({ field, count, expanded, controls, onToggle }: {
  field: string;
  count: number;
  expanded: boolean;
  controls?: string;
  onToggle(): void;
}) {
  const { t } = useTranslation();
  const text = count ? t("agents.scope.differs", { count }) : t("agents.scope.same");
  return (
    <button type="button" className="agent-scope-pill" data-scope-pill="" data-state={count ? "differs" : "same"}
      aria-label={`${field}: ${text}`} aria-expanded={expanded} aria-controls={expanded ? controls : undefined} onClick={onToggle}>
      <ChevronRight aria-hidden="true" /><span>{text}</span>
    </button>
  );
}
