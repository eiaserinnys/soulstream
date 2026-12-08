import { useTranslation } from "react-i18next";
import { useLayoutEffect, useRef, type InputHTMLAttributes } from "react";
import { Button, DashboardIconCap } from "@seosoyoung/soul-ui";
import { Trash2 } from "lucide-react";

export type AppliesWhenField = "source" | "node_id" | "folder_id" | "agent" | "backend" | "os" | "card_role";
export type AtomContextMode = "full" | "index" | "titles";

export interface AgentAtomContext {
  node_id: string;
  depth?: number;
  titles_only?: boolean;
  include_ids?: boolean;
  mode?: AtomContextMode;
  applies_when?: Record<string, unknown>;
}

const CONDITION_FIELDS: ReadonlyArray<{ field: AppliesWhenField; label: string }> = [
  { field: "source", label: "agents.context.callerSource" },
  { field: "node_id", label: "agents.context.sessionNode" },
  { field: "folder_id", label: "agents.context.folderId" },
  { field: "agent", label: "agents.agent" },
  { field: "backend", label: "agents.context.backend" },
  { field: "os", label: "agents.context.os" },
  { field: "card_role", label: "agents.context.cardRole" },
];

export function conditionChips(contexts: readonly AgentAtomContext[]): Array<{ key: string; labelKey: string | null; field: string; values: string }> {
  const chips = new Map<string, { key: string; labelKey: string | null; field: string; values: string }>();
  for (const context of contexts) {
    for (const [field, value] of Object.entries(context.applies_when ?? {})) {
      const values = conditionText(value);
      if (!values) continue;
      const labelKey = field === "node_id" ? "agents.assignment.node" : CONDITION_FIELDS.find((item) => item.field === field)?.label ?? null;
      const key = `${field}:${values}`;
      chips.set(key, { key, labelKey, field, values });
    }
  }
  return Array.from(chips.values());
}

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

export function AgentAtomContextFields({ context, index, summary, onChange, onRemove }: {
  context: AgentAtomContext;
  index: number;
  summary?: { title?: string };
  onChange: (context: AgentAtomContext) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="rounded-floor border border-border bg-muted/10 p-3">
      {summary && context.node_id && (
        <p className="mb-2 flex min-w-0 items-baseline gap-2 text-sm" data-testid="atom-context-summary">
          {summary.title && <strong className="min-w-0 truncate" title={summary.title}>{summary.title}</strong>}
          <span className="agent-help shrink-0 font-mono text-xs" data-v3-selectable-content="true">{context.node_id.slice(0, 8)}</span>
          <span className="agent-help shrink-0 whitespace-nowrap text-xs">{t("agents.context.bodyDepth", { depth: context.depth ?? 3 })}</span>
        </p>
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
            <option value="full">full</option>
            <option value="index">index</option>
            <option value="titles">titles</option>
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

export function conditionSummary(appliesWhen: AgentAtomContext["applies_when"]): string {
  if (!appliesWhen) return "";
  return Object.entries(appliesWhen)
    .map(([field, value]) => {
      const text = conditionText(value);
      return text ? `${field}: ${text}` : "";
    })
    .filter(Boolean)
    .join(" · ");
}

function updateCondition(context: AgentAtomContext, field: AppliesWhenField, text: string): AgentAtomContext {
  const appliesWhen = { ...(context.applies_when ?? {}) };
  const values = text.split(",").map((value) => value.trim()).filter(Boolean);
  if (values.length > 0) appliesWhen[field] = values;
  else delete appliesWhen[field];
  if (Object.keys(appliesWhen).length === 0) {
    const { applies_when: _removed, ...withoutCondition } = context;
    return withoutCondition;
  }
  return { ...context, applies_when: appliesWhen };
}

function conditionText(value: unknown): string {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string").join(", ");
  return typeof value === "string" ? value : "";
}
