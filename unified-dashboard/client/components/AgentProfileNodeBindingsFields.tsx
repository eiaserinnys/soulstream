import { useId, useLayoutEffect, useRef } from "react";
import type { AgentProfileNodeOverrides } from "@soulstream/agent-profile-contract";
import { useTranslation } from "react-i18next";
import { DashboardIconCap } from "@seosoyoung/soul-ui";
import { Trash2 } from "lucide-react";
import { LabeledInput, SectionHeading } from "./AgentAtomContextFields";
import { CatalogSelectionField } from "./CatalogSelectionField";
import "./agent-profile-bindings.css";

export interface AgentProfileNodeBinding {
  node_id: string;
  workspace_dir: string;
  overrides?: AgentProfileNodeOverrides;
}

export function AgentProfileNodeBindingsFields({ value, nodeIds, savedNodeIds, validate, focusWorkspace, onChange }: {
  value: AgentProfileNodeBinding[];
  nodeIds: string[];
  savedNodeIds: string[];
  validate: boolean;
  focusWorkspace?: { nodeId: string } | null;
  onChange(next: AgentProfileNodeBinding[]): void;
}) {
  const { t } = useTranslation();
  const prefix = useId();
  const rows = useRef<HTMLDivElement>(null);
  const add = useRef<HTMLDivElement>(null);
  const rowToFocus = useRef<number | null>(null);
  const options = Array.from(new Set([...nodeIds, ...savedNodeIds, ...value.map(({ node_id }) => node_id).filter(Boolean)]));
  useLayoutEffect(() => {
    if (validate) rows.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [validate]);
  useLayoutEffect(() => {
    if (rowToFocus.current === null) return;
    const buttons = rows.current!.querySelectorAll<HTMLButtonElement>("[data-binding-node] button");
    (buttons[Math.min(rowToFocus.current, buttons.length - 1)] ?? add.current!.querySelector("button"))?.focus();
    rowToFocus.current = null;
  }, [value.length]);
  useLayoutEffect(() => {
    if (!focusWorkspace) return;
    Array.from(rows.current!.querySelectorAll<HTMLElement>("[data-binding-workspace]"))
      .find((field) => field.dataset.bindingWorkspace === focusWorkspace.nodeId)?.querySelector("input")?.focus();
  }, [focusWorkspace]);
  const update = (index: number, next: AgentProfileNodeBinding) =>
    onChange(value.map((row, current) => current === index ? next : row));
  return (
    <section>
      <div ref={add}>
        <SectionHeading title={t("agents.profile.binding.title")} actionLabel={t("agents.profile.binding.add")}
          onAction={() => { rowToFocus.current = value.length; onChange([...value, { node_id: "", workspace_dir: "" }]); }} />
      </div>
      <div ref={rows} className="agent-profile-binding-rows">
        {value.map((row, index) => {
          const nodeLabel = t("agents.profile.binding.node", { number: index + 1 });
          const folderLabel = t("agents.profile.binding.workspace", { number: index + 1 });
          const nodeError = validate && !row.node_id.trim();
          const folderError = validate && !row.workspace_dir.trim();
          const errorId = `${prefix}-workspace-${index}`;
          return (
            <div key={index} className="agent-profile-binding-row">
              <div data-binding-node className="agent-profile-binding-field">
                <CatalogSelectionField label={t("agents.assignment.node")} ariaLabel={nodeLabel}
                  labelClassName={`agent-profile-binding-label text-xs font-medium ${index ? "lg:sr-only" : ""}`}
                  triggerClassName="mt-1 min-w-0" value={row.node_id} selectedLabel={row.node_id || t("agents.profile.binding.choose")}
                  invalid={nodeError}
                  description={nodeError ? <span role="alert" className="agent-profile-binding-error">{t("agents.profile.binding.nodeRequired")}</span> : undefined}
                  options={[{ value: "", label: t("agents.profile.binding.choose") }, ...options.map((node_id) => ({
                    value: node_id, label: node_id, disabled: value.some((other, otherIndex) => otherIndex !== index && other.node_id === node_id),
                  }))]} onValueChange={(node_id) => update(index, { node_id, workspace_dir: row.workspace_dir })} />
              </div>
              <div className="agent-profile-binding-field" data-binding-workspace={row.node_id}>
                <LabeledInput label={t("agents.profile.binding.workspaceLabel")} aria-label={folderLabel}
                  labelTextClassName={index ? "lg:sr-only" : ""} value={row.workspace_dir}
                  aria-invalid={folderError || undefined} aria-describedby={folderError ? errorId : undefined}
                  className="mt-1 h-9 w-full rounded-floor border border-border bg-background px-2 text-base outline-none aria-invalid:border-destructive/36 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background sm:h-8 sm:text-sm"
                  onChange={(workspace_dir) => update(index, { ...row, workspace_dir })} />
                {folderError && <span id={errorId} role="alert" className="agent-profile-binding-error">{t("agents.profile.binding.workspaceRequired")}</span>}
              </div>
              <DashboardIconCap size="small" className={`agent-profile-binding-delete ${index ? "" : "agent-profile-binding-delete-first"}`}
                label={t("agents.profile.binding.remove", { number: index + 1 })}
                onClick={() => { rowToFocus.current = index; onChange(value.filter((_, current) => current !== index)); }}>
                <Trash2 className="size-4" aria-hidden="true" />
              </DashboardIconCap>
            </div>
          );
        })}
      </div>
    </section>
  );
}
