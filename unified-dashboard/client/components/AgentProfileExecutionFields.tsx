import { useId } from "react";
import { AgentBackendSchema, ContextScopeSchema, DedicatedPurposeSchema } from "@soulstream/agent-profile-contract";
import { useTranslation } from "react-i18next";
import { Input } from "@seosoyoung/soul-ui";

import { AgentFormRow, type FieldScope } from "./agent-settings/AgentFormRow";
import type { OverrideField } from "./agent-settings/node-overrides";
import { CatalogSelectionField } from "./CatalogSelectionField";

export interface AgentProfileExecution {
  backend: string | null;
  max_turns: number | null;
  context_scope: string | null;
  dedicated_purpose: string | null;
  claude_auto_memory_enabled: boolean | null;
  requires_trusted_execution: boolean | null;
}

export function executionFrom(profile: Partial<AgentProfileExecution>): AgentProfileExecution {
  return {
    backend: profile.backend ?? null,
    max_turns: profile.max_turns ?? null,
    context_scope: profile.context_scope ?? null,
    dedicated_purpose: profile.dedicated_purpose ?? null,
    claude_auto_memory_enabled: profile.claude_auto_memory_enabled ?? null,
    requires_trusted_execution: profile.requires_trusted_execution ?? null,
  };
}

export function AgentProfileExecutionFields({ value, scope, onChange }: {
  value: AgentProfileExecution;
  scope(field: OverrideField): FieldScope;
  onChange(next: Partial<AgentProfileExecution>): void;
}) {
  const { t } = useTranslation();
  const prefix = useId();
  const follow = t("agents.profile.execution.followNode");
  const select = (field: OverrideField, name: string, selected: string, selectedLabel: string, options: { value: string; label: string }[], change: (next: string) => void) => {
    const label = t(`agents.profile.execution.${name}`);
    return (
      <AgentFormRow label={label} htmlFor={`${prefix}-${name}`} scope={scope(field)}>
        <CatalogSelectionField label={label} ariaLabel={label} triggerId={`${prefix}-${name}`}
          value={selected} selectedLabel={selectedLabel} options={options} onValueChange={change} />
      </AgentFormRow>
    );
  };
  const choice = (field: OverrideField, name: string, selected: string | null, options: readonly string[], change: (next: string | null) => void) =>
    select(field, name, selected ?? "", selected ?? follow,
      [{ value: "", label: follow }, ...options.map((option) => ({ value: option, label: option }))],
      (next) => change(next || null));
  const boolChoice = (field: OverrideField, name: string, selected: boolean | null, change: (next: boolean | null) => void) => {
    const options = [{ value: "", label: follow }, { value: "true", label: t("agents.profile.execution.on") }, { value: "false", label: t("agents.profile.execution.off") }];
    const current = selected === null ? "" : String(selected);
    return select(field, name, current, options.find((option) => option.value === current)!.label, options,
      (next) => change(next === "" ? null : next === "true"));
  };
  const maxTurns = t("agents.profile.execution.maxTurns");
  return (
    <>
      {choice("backend", "backend", value.backend, AgentBackendSchema.options, (backend) => onChange({ backend }))}
      <AgentFormRow label={maxTurns} htmlFor={`${prefix}-turns`} scope={scope("max_turns")}>
        <Input id={`${prefix}-turns`} aria-label={maxTurns} type="number" min="1" step="1" placeholder={follow}
          value={value.max_turns === null ? "" : String(value.max_turns)}
          onChange={(event) => onChange({ max_turns: event.target.value === "" ? null : Number(event.target.value) })} />
      </AgentFormRow>
      {choice("context_scope", "contextScope", value.context_scope, ContextScopeSchema.options, (context_scope) => onChange({ context_scope }))}
      {choice("dedicated_purpose", "dedicatedPurpose", value.dedicated_purpose, DedicatedPurposeSchema.options, (dedicated_purpose) => onChange({ dedicated_purpose }))}
      {boolChoice("claude_auto_memory_enabled", "autoMemory", value.claude_auto_memory_enabled, (claude_auto_memory_enabled) => onChange({ claude_auto_memory_enabled }))}
      {boolChoice("requires_trusted_execution", "trustedExecution", value.requires_trusted_execution, (requires_trusted_execution) => onChange({ requires_trusted_execution }))}
    </>
  );
}
