import { useTranslation } from "react-i18next";
import { Popover, PopoverPopup, PopoverTrigger } from "@seosoyoung/soul-ui";

import { ToolList } from "./agent-settings/ToolList";
import { CatalogSelectionField } from "./CatalogSelectionField";

/** 값 목록의 정본은 packages/agent-profile-contract의 CLAUDE_PERMISSION_MODES이고, 편집 탭 시험이 같은지 확인한다. */
const PERMISSION_MODES = ["default", "acceptEdits", "bypassPermissions", "plan", "dontAsk", "auto"];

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

export function AgentProfileToolLimitFields({ value, onChange }: {
  value: AgentProfileToolLimits;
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
        value={value.claude_permission_mode ?? ""}
        options={[{ value: "", label: followNode }, ...PERMISSION_MODES.map((mode) => ({ value: mode, label: mode }))]}
        onValueChange={(mode) => onChange({ claude_permission_mode: mode || null })}
      />
      <ToolListField
        name="allowed"
        label={t("agents.profile.toolLimit.allowed")}
        items={value.allowed_tools}
        onChange={(allowed_tools) => onChange({ allowed_tools })}
      />
      <ToolListField
        name="disallowed"
        label={t("agents.profile.toolLimit.disallowed")}
        items={value.disallowed_tools}
        onChange={(disallowed_tools) => onChange({ disallowed_tools })}
      />
      <ToolListField
        name="always-load"
        label={t("agents.profile.toolLimit.alwaysLoad")}
        items={value.always_load_tools}
        onChange={(always_load_tools) => onChange({ always_load_tools })}
      />
    </div>
  );
}

function ChoiceField({ label, value, options, onValueChange }: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onValueChange(value: string): void;
}) {
  return (
    <CatalogSelectionField
      label={label}
      ariaLabel={label}
      labelClassName="block text-xs font-medium"
      triggerClassName="mt-1"
      value={value}
      selectedLabel={options.find((option) => option.value === value)?.label ?? value}
      options={options}
      onValueChange={onValueChange}
    />
  );
}

function ToolListField({ name, label, items, onChange }: {
  name: string;
  label: string;
  items: string[] | null;
  onChange(items: string[] | null): void;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2">
      <ChoiceField
        label={label}
        value={items === null ? "" : "custom"}
        options={[
          { value: "", label: t("agents.profile.toolLimit.followNode") },
          { value: "custom", label: t("agents.profile.toolLimit.custom") },
        ]}
        onValueChange={(choice) => onChange(choice ? items ?? [] : null)}
      />
      {items !== null && <ToolList name={name} label={label} items={items} onChange={onChange} />}
    </div>
  );
}
