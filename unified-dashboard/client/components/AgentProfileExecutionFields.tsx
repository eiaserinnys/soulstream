import { AgentBackendSchema, ContextScopeSchema, DedicatedPurposeSchema } from "@soulstream/agent-profile-contract";
import { useTranslation } from "react-i18next";
import { LabeledInput } from "./AgentAtomContextFields";
import { CatalogSelectionField } from "./CatalogSelectionField";

export interface AgentProfileExecution {
  backend: string | null;
  model: string | null;
  max_turns: number | null;
  context_scope: string | null;
  dedicated_purpose: string | null;
  claude_auto_memory_enabled: boolean | null;
  requires_trusted_execution: boolean | null;
}

export function executionFrom(profile: Partial<AgentProfileExecution>): AgentProfileExecution {
  return {
    backend: profile.backend ?? null,
    model: profile.model ?? null,
    max_turns: profile.max_turns ?? null,
    context_scope: profile.context_scope ?? null,
    dedicated_purpose: profile.dedicated_purpose ?? null,
    claude_auto_memory_enabled: profile.claude_auto_memory_enabled ?? null,
    requires_trusted_execution: profile.requires_trusted_execution ?? null,
  };
}

export function AgentProfileExecutionFields({ value, onChange }: {
  value: AgentProfileExecution;
  onChange(next: Partial<AgentProfileExecution>): void;
}) {
  const { t } = useTranslation();
  const follow = t("agents.profile.execution.followNode");
  const choice = (label: string, selected: string | null, options: readonly string[], change: (next: string | null) => void) => (
    <CatalogSelectionField label={label} ariaLabel={label} labelClassName="block text-xs font-medium"
      triggerClassName="mt-1" value={selected ?? ""} selectedLabel={selected ?? follow}
      options={[{ value: "", label: follow }, ...options.map((option) => ({ value: option, label: option }))]}
      onValueChange={(next) => change(next || null)} />
  );
  const boolChoice = (label: string, selected: boolean | null, change: (next: boolean | null) => void) => (
    <CatalogSelectionField label={label} ariaLabel={label} labelClassName="block text-xs font-medium"
      triggerClassName="mt-1" value={selected === null ? "" : String(selected)}
      selectedLabel={selected === null ? follow : t(selected ? "agents.profile.execution.on" : "agents.profile.execution.off")}
      options={[{ value: "", label: follow }, { value: "true", label: t("agents.profile.execution.on") }, { value: "false", label: t("agents.profile.execution.off") }]}
      onValueChange={(next) => change(next === "" ? null : next === "true")} />
  );
  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
      {choice(t("agents.profile.execution.backend"), value.backend, AgentBackendSchema.options, (backend) => onChange({ backend }))}
      <LabeledInput label={t("agents.profile.execution.model")} value={value.model ?? ""} placeholder={follow}
        onChange={(model) => onChange({ model: model || null })} />
      <LabeledInput label={t("agents.profile.execution.maxTurns")} type="number" min="1" step="1"
        value={value.max_turns === null ? "" : String(value.max_turns)} placeholder={follow}
        onChange={(max_turns) => onChange({ max_turns: max_turns === "" ? null : Number(max_turns) })} />
      {choice(t("agents.profile.execution.contextScope"), value.context_scope, ContextScopeSchema.options, (context_scope) => onChange({ context_scope }))}
      {choice(t("agents.profile.execution.dedicatedPurpose"), value.dedicated_purpose, DedicatedPurposeSchema.options, (dedicated_purpose) => onChange({ dedicated_purpose }))}
      {boolChoice(t("agents.profile.execution.autoMemory"), value.claude_auto_memory_enabled, (claude_auto_memory_enabled) => onChange({ claude_auto_memory_enabled }))}
      {boolChoice(t("agents.profile.execution.trustedExecution"), value.requires_trusted_execution, (requires_trusted_execution) => onChange({ requires_trusted_execution }))}
    </div>
  );
}
