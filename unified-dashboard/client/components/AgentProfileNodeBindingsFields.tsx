import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@seosoyoung/soul-ui";
import { LabeledInput, SectionHeading } from "./AgentAtomContextFields";
import { CatalogSelectionField } from "./CatalogSelectionField";

export interface AgentProfileNodeBinding {
  node_id: string;
  workspace_dir: string;
}

export function AgentProfileNodeBindingsFields({ value, nodeIds, savedNodeIds, validate, onChange }: {
  value: AgentProfileNodeBinding[];
  nodeIds: string[];
  savedNodeIds: string[];
  validate: boolean;
  onChange(next: AgentProfileNodeBinding[]): void;
}) {
  const { t } = useTranslation();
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
  const update = (index: number, next: AgentProfileNodeBinding) =>
    onChange(value.map((row, current) => current === index ? next : row));
  return (
    <section>
      <div ref={add}>
        <SectionHeading title={t("agents.profile.binding.title")} actionLabel={t("agents.profile.binding.add")}
          onAction={() => { rowToFocus.current = value.length; onChange([...value, { node_id: "", workspace_dir: "" }]); }} />
      </div>
      <div ref={rows} className="space-y-2">
        {value.map((row, index) => {
          const nodeLabel = t("agents.profile.binding.node", { number: index + 1 });
          const folderLabel = t("agents.profile.binding.workspace", { number: index + 1 });
          return (
            <div key={index} className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
              <div data-binding-node className="col-start-1 row-start-1 min-w-0">
                <CatalogSelectionField label={nodeLabel} ariaLabel={nodeLabel} labelClassName="block text-xs font-medium"
                  triggerClassName="mt-1 min-w-0" value={row.node_id} selectedLabel={row.node_id || t("agents.profile.binding.choose")}
                  invalid={validate && !row.node_id.trim()}
                  message={validate && !row.node_id.trim() ? t("agents.profile.binding.nodeRequired") : undefined}
                  options={[{ value: "", label: t("agents.profile.binding.choose") }, ...options.map((node_id) => ({
                    value: node_id, label: node_id, disabled: value.some((other, otherIndex) => otherIndex !== index && other.node_id === node_id),
                  }))]} onValueChange={(node_id) => update(index, { ...row, node_id })} />
              </div>
              <div className="col-start-1 row-start-2 min-w-0 sm:col-start-2 sm:row-start-1">
                <LabeledInput label={folderLabel} value={row.workspace_dir} aria-invalid={validate && !row.workspace_dir.trim() || undefined}
                  onChange={(workspace_dir) => update(index, { ...row, workspace_dir })} />
                {validate && !row.workspace_dir.trim() && <small role="alert">{t("agents.profile.binding.workspaceRequired")}</small>}
              </div>
              <Button type="button" size="sm" variant="ghost" className="col-start-2 row-span-2 row-start-1 self-center sm:col-start-3 sm:row-span-1 sm:mt-5"
                aria-label={t("agents.profile.binding.remove", { number: index + 1 })}
                onClick={() => { rowToFocus.current = index; onChange(value.filter((_, current) => current !== index)); }}>{t("agents.delete")}</Button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
