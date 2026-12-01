import { useTranslation } from "react-i18next";
import type { AgentInfo } from "@seosoyoung/soul-ui";
import { CatalogSelectionField } from "../components/CatalogSelectionField";

/** The operational agent field, with its catalog supplied by the owner. */
export function AgentSelectionField({ agents, value, disabled, presentation, triggerId, onChange }: {
  agents: readonly AgentInfo[];
  value: string;
  disabled: boolean;
  presentation: "session" | "execution-defaults";
  triggerId?: string;
  onChange(value: string): void;
}) {
  const { t } = useTranslation();
  const label = presentation === "session" ? t("agents.agent") : t("agents.assignment.executionAgent");
  const chooseLabel = presentation === "session" ? t("agents.assignment.chooseAgent") : t("agents.assignment.defaultAgent");
  return <CatalogSelectionField className={triggerId ? undefined : "v3-assignment-field"} triggerId={triggerId} value={value} disabled={disabled}
    label={label}
    ariaLabel={triggerId ? label : chooseLabel}
    selectedLabel={agents.find(agent => agent.id === value)?.name ?? (value || t("agents.unassigned"))}
    options={[{ value: "", label: t("agents.unassigned") }, ...agents.map(agent => ({ value: agent.id, label: agent.name ?? agent.id }))]}
    onValueChange={onChange}/>;
}
