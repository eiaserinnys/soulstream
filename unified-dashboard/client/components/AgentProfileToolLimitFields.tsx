import { useId, type ReactNode } from "react";
import { CLAUDE_PERMISSION_MODES } from "@soulstream/agent-profile-contract";
import { useTranslation } from "react-i18next";
import { Popover, PopoverPopup, PopoverTrigger } from "@seosoyoung/soul-ui";

import { AgentFormRow, type FieldScope } from "./agent-settings/AgentFormRow";
import { ToolList } from "./agent-settings/ToolList";
import type { OverrideField } from "./agent-settings/node-overrides";
import { CatalogSelectionField } from "./CatalogSelectionField";

/** null은 노드 설정을 따른다는 뜻이고, 빈 목록은 직접 정했는데 항목이 없다는 뜻이다. */
export interface AgentProfileToolLimits {
  allowed_tools: string[] | null;
  disallowed_tools: string[] | null;
  always_load_tools: string[] | null;
  claude_permission_mode: string | null;
}

export function toolLimitsFrom(profile: Partial<AgentProfileToolLimits>): AgentProfileToolLimits {
  return {
    allowed_tools: profile.allowed_tools ?? null,
    disallowed_tools: profile.disallowed_tools ?? null,
    always_load_tools: profile.always_load_tools ?? null,
    claude_permission_mode: profile.claude_permission_mode ?? null,
  };
}

export function toolLimitsBody(draft: AgentProfileToolLimits): AgentProfileToolLimits {
  const items = (list: string[] | null) => list && list.map((item) => item.trim()).filter(Boolean);
  return {
    allowed_tools: items(draft.allowed_tools),
    disallowed_tools: items(draft.disallowed_tools),
    always_load_tools: items(draft.always_load_tools),
    claude_permission_mode: draft.claude_permission_mode,
  };
}

export function AgentProfileToolLimitFields({ value, scope, onChange }: {
  value: AgentProfileToolLimits;
  scope(field: OverrideField): FieldScope;
  onChange(next: Partial<AgentProfileToolLimits>): void;
}) {
  const { t } = useTranslation();
  const followNode = t("agents.profile.toolLimit.followNode");
  return (
    <div className="space-y-4">
      <p className="agent-tool-scope">
        {t("agents.profile.toolLimit.summary")}{" "}
        <Popover>
          <PopoverTrigger render={<button type="button" className="agent-tool-scope-more" />}>{t("agents.profile.toolLimit.details")}</PopoverTrigger>
          <PopoverPopup align="start" className="agent-tool-scope-popup">{t("agents.profile.toolLimit.scope")}</PopoverPopup>
        </Popover>
      </p>
      <ChoiceField
        label={t("agents.profile.toolLimit.permissionMode")}
        scope={scope("claude_permission_mode")}
        value={value.claude_permission_mode ?? ""}
        options={[{ value: "", label: followNode }, ...CLAUDE_PERMISSION_MODES.map((mode) => ({ value: mode, label: mode }))]}
        onValueChange={(mode) => onChange({ claude_permission_mode: mode || null })}
      />
      <ToolListField
        name="allowed"
        label={t("agents.profile.toolLimit.allowed")}
        scope={scope("allowed_tools")}
        items={value.allowed_tools}
        onChange={(allowed_tools) => onChange({ allowed_tools })}
      />
      <ToolListField
        name="disallowed"
        label={t("agents.profile.toolLimit.disallowed")}
        scope={scope("disallowed_tools")}
        items={value.disallowed_tools}
        onChange={(disallowed_tools) => onChange({ disallowed_tools })}
      />
      <ToolListField
        name="always-load"
        label={t("agents.profile.toolLimit.alwaysLoad")}
        scope={scope("always_load_tools")}
        items={value.always_load_tools}
        onChange={(always_load_tools) => onChange({ always_load_tools })}
      />
    </div>
  );
}

function ChoiceField({ label, scope, value, options, onValueChange, children }: {
  label: string;
  scope: FieldScope;
  value: string;
  options: { value: string; label: string }[];
  onValueChange(value: string): void;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <AgentFormRow label={label} htmlFor={id} scope={scope}>
      <div className="space-y-2">
        <CatalogSelectionField
          label={label}
          ariaLabel={label}
          triggerId={id}
          value={value}
          selectedLabel={options.find((option) => option.value === value)?.label ?? value}
          options={options}
          onValueChange={onValueChange}
        />
        {children}
      </div>
    </AgentFormRow>
  );
}

function ToolListField({ name, label, scope, items, onChange }: {
  name: string;
  label: string;
  scope: FieldScope;
  items: string[] | null;
  onChange(items: string[] | null): void;
}) {
  const { t } = useTranslation();
  return (
    <ChoiceField
      label={label}
      scope={scope}
      value={items === null ? "" : "custom"}
      options={[
        { value: "", label: t("agents.profile.toolLimit.followNode") },
        { value: "custom", label: t("agents.profile.toolLimit.custom") },
      ]}
      onValueChange={(choice) => onChange(choice ? items ?? [] : null)}
    >
      {items !== null && <ToolList name={name} label={label} items={items} onChange={onChange} />}
    </ChoiceField>
  );
}
