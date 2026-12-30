import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, DashboardIconCap, Input } from "@seosoyoung/soul-ui";
import { Trash2 } from "lucide-react";
import type { AutomationPredicate, PredicateValue } from "../../lib/automation-api";
import { ChoiceSelect } from "./automation-controls";

type Leaf = Extract<AutomationPredicate, { fact: string }>;

const FACT_KEYS: Record<string, string> = {
  "card.linkedAs": "linkedAs",
  "card.status": "status",
  "card.folderId": "folderId",
  "card.archived": "archived",
  "actor.kind": "actorKind",
};

export function factLabel(t: (key: string) => string, fact: string): string {
  const key = FACT_KEYS[fact];
  return key ? t(`automation.predicate.facts.${key}`) : fact;
}

function isLeaf(value: AutomationPredicate): value is Leaf {
  return "fact" in value;
}

function isListLeaf(value: Leaf): value is Extract<Leaf, { op: "in" | "not_in" }> {
  return value.op === "in" || value.op === "not_in";
}

function isExistsLeaf(value: Leaf): value is Extract<Leaf, { op: "exists" }> {
  return value.op === "exists";
}

function scalarText(value: PredicateValue | undefined): string {
  if (value === undefined) return "";
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

function encodeLeaf(value: Leaf): string {
  if (isExistsLeaf(value)) return value.value === false ? "false" : "true";
  if (isListLeaf(value)) return value.value.map(scalarText).join(", ");
  return scalarText(value.value);
}

function parseScalar(text: string): PredicateValue {
  if (text === "null") return null;
  if (text === "true") return true;
  if (text === "false") return false;
  return text;
}

function parseList(text: string): PredicateValue[] {
  return text.split(",").map(part => parseScalar(part.trim()));
}

function blankLeaf(facts: string[]): Leaf {
  return { fact: facts[0] ?? "card.status", op: "eq", value: "" };
}

function replaceChild(group: AutomationPredicate, index: number, next: AutomationPredicate): AutomationPredicate {
  if ("and" in group) return { and: group.and.map((child, i) => i === index ? next : child) };
  if ("or" in group) return { or: group.or.map((child, i) => i === index ? next : child) };
  if ("not" in group) return { not: next };
  return group;
}

function removeChild(group: AutomationPredicate, index: number): AutomationPredicate {
  if ("and" in group) return { and: group.and.filter((_, i) => i !== index) };
  if ("or" in group) return { or: group.or.filter((_, i) => i !== index) };
  return group;
}

function addChild(group: AutomationPredicate, child: AutomationPredicate): AutomationPredicate {
  if ("and" in group) return { and: [...group.and, child] };
  if ("or" in group) return { or: [...group.or, child] };
  if ("not" in group) return { not: { and: [group.not, child] } };
  return group;
}

function changeKind(group: AutomationPredicate, kind: string): AutomationPredicate {
  const children = "and" in group ? group.and : "or" in group ? group.or : "not" in group ? [group.not] : [];
  if (kind === "not") {
    return { not: children.length === 1 ? children[0]! : { and: children } };
  }
  if (kind === "and") {
    if ("not" in group && !isLeaf(group.not) && "and" in group.not) return { and: group.not.and };
    return { and: children };
  }
  if ("not" in group && !isLeaf(group.not) && "or" in group.not) return { or: group.not.or };
  return { or: children };
}

function RemoveCondition({ onClick }: { onClick(): void }) {
  const { t } = useTranslation();
  return (
    <DashboardIconCap label={t("automation.editor.removeCondition")} size="small" appearance="bare" onClick={onClick}>
      <Trash2 className="h-4 w-4" aria-hidden="true" />
    </DashboardIconCap>
  );
}

function LeafEditor({ value, facts, onChange }: { value: Leaf; facts: string[]; onChange(next: Leaf): void }) {
  const { t } = useTranslation();
  const list = isListLeaf(value);
  const encoded = encodeLeaf(value);
  const emittedRef = useRef(encoded);
  const [text, setText] = useState(encoded);
  if (emittedRef.current !== encoded) {
    emittedRef.current = encoded;
    if (text !== encoded) setText(encoded);
  }
  const factOptions = (facts.includes(value.fact) ? facts : [value.fact, ...facts]).map(fact => ({ value: fact, label: factLabel(t, fact) }));
  const opOptions = [
    { value: "eq", label: t("automation.editor.opEq") },
    { value: "neq", label: t("automation.editor.opNeq") },
    { value: "in", label: t("automation.editor.opIn") },
    { value: "not_in", label: t("automation.editor.opNotIn") },
    { value: "gte", label: t("automation.editor.opGte") },
    { value: "lte", label: t("automation.editor.opLte") },
    { value: "exists", label: t("automation.editor.opExists") },
  ];
  const existsLeaf = isExistsLeaf(value);
  const changeOp = (nextOp: string) => {
    if (nextOp === "exists") {
      const next: Leaf = { fact: value.fact, op: "exists", value: true };
      emittedRef.current = encodeLeaf(next);
      setText(emittedRef.current);
      onChange(next);
      return;
    }
    const nextList = nextOp === "in" || nextOp === "not_in";
    if (nextList) {
      const current = isListLeaf(value) ? value.value : isExistsLeaf(value) ? [] : [value.value];
      const next: Leaf = { fact: value.fact, op: nextOp as "in" | "not_in", value: current };
      emittedRef.current = encodeLeaf(next);
      setText(emittedRef.current);
      onChange(next);
      return;
    }
    const nextValue: PredicateValue = isListLeaf(value) ? value.value[0] ?? null : isExistsLeaf(value) ? "" : value.value;
    const next: Leaf = { fact: value.fact, op: nextOp as "eq" | "neq" | "gte" | "lte", value: nextValue };
    emittedRef.current = encodeLeaf(next);
    setText(emittedRef.current);
    onChange(next);
  };
  const changeFact = (fact: string) => {
    if (isExistsLeaf(value)) {
      onChange({ fact, op: "exists", ...(value.value === undefined ? {} : { value: value.value }) });
    } else {
      onChange({ fact, op: value.op, value: value.value } as Leaf);
    }
  };
  const changeExists = (next: string) => {
    const boolValue = next !== "false";
    emittedRef.current = boolValue ? "true" : "false";
    setText(emittedRef.current);
    onChange({ fact: value.fact, op: "exists", value: boolValue });
  };
  const changeText = (next: string) => {
    setText(next);
    if (isListLeaf(value)) {
      const values = parseList(next);
      emittedRef.current = values.map(scalarText).join(", ");
      onChange({ fact: value.fact, op: value.op, value: values });
    } else if (!isExistsLeaf(value)) {
      const parsed = parseScalar(next);
      emittedRef.current = scalarText(parsed);
      onChange({ fact: value.fact, op: value.op, value: parsed });
    }
  };
  return (
    <div className="automation-predicate-leaf">
      <ChoiceSelect label={t("automation.editor.fact")} value={value.fact} options={factOptions} onChange={changeFact} />
      <ChoiceSelect label={t("automation.editor.operator")} value={value.op} options={opOptions} onChange={changeOp} />
      {existsLeaf ? (
        <ChoiceSelect
          label={t("automation.editor.value")}
          value={value.value === false ? "false" : "true"}
          options={[
            { value: "true", label: t("automation.editor.valueTrue") },
            { value: "false", label: t("automation.editor.valueFalse") },
          ]}
          onChange={changeExists}
        />
      ) : (
        <Input
          aria-label={t("automation.editor.value")}
          placeholder={list ? t("automation.editor.valueListPlaceholder") : t("automation.editor.valuePlaceholder")}
          value={text}
          onChange={event => changeText(event.target.value)}
        />
      )}
    </div>
  );
}

function PredicateNode({
  value,
  facts,
  onChange,
  depth,
  onRemove,
}: {
  value: AutomationPredicate;
  facts: string[];
  onChange(next: AutomationPredicate): void;
  depth: number;
  onRemove?: () => void;
}) {
  const { t } = useTranslation();
  if (isLeaf(value)) {
    return (
      <div className="automation-predicate-row" data-depth={depth}>
        <LeafEditor value={value} facts={facts} onChange={next => onChange(next)} />
        {onRemove ? <RemoveCondition onClick={onRemove} /> : null}
      </div>
    );
  }
  const kind = "and" in value ? "and" : "or" in value ? "or" : "not";
  const children = "and" in value ? value.and : "or" in value ? value.or : [value.not];
  const addCondition = () => onChange(addChild(value, blankLeaf(facts)));
  const addGroup = () => onChange(addChild(value, { or: [blankLeaf(facts)] }));
  return (
    <div className={`automation-predicate-group automation-predicate-group--${kind}`} data-group-kind={kind} data-depth={depth}>
      <div className="automation-predicate-group-head">
        <ChoiceSelect
          label={t("automation.editor.conditionMatch")}
          value={kind}
          options={[
            { value: "and", label: t("automation.editor.matchAnd") },
            { value: "or", label: t("automation.editor.matchOr") },
            { value: "not", label: t("automation.editor.matchNot") },
          ]}
          onChange={next => onChange(changeKind(value, next))}
        />
        {onRemove ? <RemoveCondition onClick={onRemove} /> : null}
      </div>
      <div className="automation-predicate-children">
        {children.map((child, index) => (
          <PredicateNode
            key={index}
            value={child}
            facts={facts}
            depth={depth + 1}
            onChange={next => onChange(replaceChild(value, index, next))}
            onRemove={kind !== "not" && children.length > 1 ? () => onChange(removeChild(value, index)) : undefined}
          />
        ))}
      </div>
      <div className="automation-predicate-actions">
        <Button type="button" variant="ghost" size="sm" onClick={addCondition}>{t("automation.editor.addCondition")}</Button>
        {depth < 2 ? (
          <Button type="button" variant="ghost" size="sm" onClick={addGroup}>{t("automation.editor.addGroup")}</Button>
        ) : null}
      </div>
    </div>
  );
}

export function AutomationPredicateEditor({
  value,
  facts,
  onChange,
}: {
  value: AutomationPredicate;
  facts: string[];
  onChange(next: AutomationPredicate): void;
}) {
  const { t } = useTranslation();
  if (isLeaf(value)) {
    return (
      <div className="automation-predicate">
        <PredicateNode value={value} facts={facts} depth={0} onChange={onChange} />
        <div className="automation-predicate-actions">
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange({ and: [value, blankLeaf(facts)] })}>
            {t("automation.editor.addCondition")}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange({ and: [value, { or: [blankLeaf(facts)] }] })}>
            {t("automation.editor.addGroup")}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="automation-predicate">
      <PredicateNode value={value} facts={facts} depth={0} onChange={onChange} />
    </div>
  );
}
