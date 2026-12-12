import { useTranslation } from "react-i18next";
import { useLayoutEffect, useRef, type InputHTMLAttributes } from "react";
import { Button, DashboardIconCap } from "@seosoyoung/soul-ui";
import { Trash2 } from "lucide-react";
import { ATOM_CONTEXT_MODES, CONDITION_FIELDS, conditionText, updateCondition, type AgentAtomContext as SharedAtomContext, type AtomContextMode } from "../../../packages/wire-schema/src/agent_profile_context";

export interface AgentAtomContext extends SharedAtomContext {}

export const inputClassName = "mt-1 h-9 w-full rounded-floor border border-border bg-background px-2 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background sm:h-8 sm:text-sm";

export function SectionHeading({ title, actionLabel, onAction }: { title: string; actionLabel?: string; onAction?: () => void }) {
  return (
    <div className="mb-2 flex items-center justify-between">
      <h3 className="text-sm font-semibold">{title}</h3>
      {actionLabel && <Button type="button" size="sm" variant="outline" onClick={onAction}>{actionLabel}</Button>}
    </div>
  );
}

export function LabeledInput({ label, value, onChange, labelClassName = "", labelTextClassName = "", ...props }: {
  label: string;
  labelClassName?: string;
  labelTextClassName?: string;
  value: string;
  onChange: (value: string) => void;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  return (
    <label className={`block text-xs font-medium ${labelClassName}`}>
      <span className={labelTextClassName}>{label}</span>
      <input aria-label={label} className={inputClassName} value={value} onChange={(event) => onChange(event.target.value)} {...props} />
    </label>
  );
}

export function RowDeleteButton({ label, onClick }: { label: string; onClick(): void }) {
  return (
    <div className="flex h-9 items-center self-end sm:h-8">
      <DashboardIconCap size="small" label={label} onClick={onClick}>
        <Trash2 className="size-4" aria-hidden="true" />
      </DashboardIconCap>
    </div>
  );
}

export function useRowFocus(rowCount: number) {
  const rows = useRef<HTMLDivElement>(null);
  const add = useRef<HTMLDivElement>(null);
  const rowToFocus = useRef<number | null>(null);
  useLayoutEffect(() => {
    const index = rowToFocus.current;
    if (index === null) return;
    rowToFocus.current = null;
    const fields = rows.current!.querySelectorAll<HTMLElement>("[data-row-focus]");
    (fields[Math.min(index, fields.length - 1)] ?? add.current!.querySelector("button")!).focus();
  }, [rowCount]);
  return { rows, add, focusRow: (index: number) => { rowToFocus.current = index; } };
}

export function AgentAtomContextFields({ context, index, title, onChange, onRemove }: {
  context: AgentAtomContext;
  index: number;
  title?: string;
  onChange: (context: AgentAtomContext) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="rounded-floor border border-border bg-muted/10 p-3">
      {title && (
        <p className="mb-2 truncate text-sm font-semibold" title={title} data-testid="atom-context-summary" data-v3-selectable-content="true">{title}</p>
      )}
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2 lg:grid-cols-[minmax(0,1fr)_7rem_5rem_auto]">
        <div className="col-span-full min-w-0 lg:col-span-1"><LabeledInput
          data-row-focus=""
          label="Atom node UUID"
          value={context.node_id}
          onChange={(value) => onChange({ ...context, node_id: value })}
        /></div>
        <label className="text-xs font-medium">
          {t("agents.context.mode")}
          <select
            aria-label={t("agents.context.modeLabel", { number: index + 1 })}
            className={inputClassName}
            value={context.mode ?? "full"}
            onChange={(event) => onChange({ ...context, mode: event.target.value as AtomContextMode })}
          >
            {ATOM_CONTEXT_MODES.map((mode) => <option key={mode} value={mode}>{mode}</option>)}
          </select>
        </label>
        <LabeledInput
          label={t("agents.context.depth")}
          type="number"
          min="0"
          value={context.depth === undefined ? "" : String(context.depth)}
          onChange={(value) => {
            const { depth: _removed, ...withoutDepth } = context;
            onChange(value === "" ? withoutDepth : { ...context, depth: Number(value) });
          }}
        />
        <RowDeleteButton label={t("agents.context.remove", { number: index + 1 })} onClick={onRemove} />
      </div>
      <div className="mt-2 grid grid-cols-2 gap-2 lg:grid-cols-3">
        {CONDITION_FIELDS.map(({ field, label }) => (
          <LabeledInput
            key={field}
            label={t("agents.context.conditionLabel", { label: t(label) })}
            placeholder={t("agents.context.separateConditions")}
            value={conditionText(context.applies_when?.[field])}
            onChange={(value) => onChange(updateCondition(context, field, value))}
          />
        ))}
      </div>
    </div>
  );
}
