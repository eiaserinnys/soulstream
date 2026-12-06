import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Trash2 } from "lucide-react";
import { Button, cn, DashboardIconCap } from "@seosoyoung/soul-ui";

import { inputClassName } from "./AgentAtomContextFields";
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
    <div className="space-y-3">
      <p className="break-keep text-xs text-foreground [overflow-wrap:anywhere]">{t("agents.profile.toolLimit.scope")}</p>
      <ToolListField
        label={t("agents.profile.toolLimit.allowed")}
        items={value.allowed_tools}
        onChange={(allowed_tools) => onChange({ allowed_tools })}
      />
      <ToolListField
        label={t("agents.profile.toolLimit.disallowed")}
        items={value.disallowed_tools}
        onChange={(disallowed_tools) => onChange({ disallowed_tools })}
      />
      <ToolListField
        label={t("agents.profile.toolLimit.alwaysLoad")}
        items={value.always_load_tools}
        onChange={(always_load_tools) => onChange({ always_load_tools })}
      />
      <ChoiceField
        label={t("agents.profile.toolLimit.permissionMode")}
        value={value.claude_permission_mode ?? ""}
        options={[{ value: "", label: followNode }, ...PERMISSION_MODES.map((mode) => ({ value: mode, label: mode }))]}
        onValueChange={(mode) => onChange({ claude_permission_mode: mode || null })}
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

function ToolListField({ label, items, onChange }: {
  label: string;
  items: string[] | null;
  onChange(items: string[] | null): void;
}) {
  const { t } = useTranslation();
  const rows = useRef<HTMLDivElement>(null);
  const addRow = useRef<HTMLDivElement>(null);
  const rowToFocus = useRef<number | null>(null);

  useLayoutEffect(() => {
    const index = rowToFocus.current;
    if (index === null) return;
    rowToFocus.current = null;
    const inputs = rows.current!.querySelectorAll("input");
    (inputs[Math.min(index, inputs.length - 1)] ?? addRow.current!.querySelector("button")!).focus();
  }, [items]);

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
      {items !== null && (
        <>
          <div ref={rows} className="space-y-2">
            {items.map((item, index) => {
              const itemLabel = t("agents.profile.toolLimit.item", { list: label, number: index + 1 });
              return (
                <div key={index} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                  <input
                    aria-label={itemLabel}
                    className={cn(inputClassName, "mt-0")}
                    value={item}
                    onChange={(event) => onChange(items.map((current, row) => row === index ? event.target.value : current))}
                  />
                  <DashboardIconCap size="small" label={t("agents.profile.toolLimit.deleteItem", { item: itemLabel })} onClick={() => {
                    rowToFocus.current = index;
                    onChange(items.filter((_, row) => row !== index));
                  }}>
                    <Trash2 className="size-4" aria-hidden="true" />
                  </DashboardIconCap>
                </div>
              );
            })}
          </div>
          <div ref={addRow}>
            <Button type="button" size="sm" variant="outline" aria-label={t("agents.profile.toolLimit.addTo", { list: label })} onClick={() => {
              rowToFocus.current = items.length;
              onChange([...items, ""]);
            }}>{t("agents.profile.toolLimit.add")}</Button>
          </div>
        </>
      )}
    </div>
  );
}
