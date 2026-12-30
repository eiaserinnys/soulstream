import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input } from "@seosoyoung/soul-ui";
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

function scalarText(value: PredicateValue): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

function parseScalar(text: string, fact: string): PredicateValue {
  if (text === "null") return null;
  if (text === "true") return true;
  if (text === "false") return false;
  if (fact === "card.archived") return text;
  return text;
}

function parseList(text: string): PredicateValue[] {
  return text.split(",").map(part => parseScalar(part.trim(), ""));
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
  return group;
}

function changeKind(group: AutomationPredicate, kind: string): AutomationPredicate {
  const children = "and" in group ? group.and : "or" in group ? group.or : "not" in group ? [group.not] : [];
  if (kind === "not") return { not: children[0] ?? { fact: "card.status", op: "eq", value: "" } };
  return kind === "and" ? { and: children } : { or: children };
}

function LeafEditor({ value, facts, onChange }: { value: Leaf; facts: string[]; onChange(next: Leaf): void }) {
  const { t } = useTranslation();
  const list = isListLeaf(value);
  const encoded = isListLeaf(value) ? value.value.map(scalarText).join(", ") : scalarText(value.value);
  const [text, setText] = useState(encoded);
  const factOptions = (facts.includes(value.fact) ? facts : [value.fact, ...facts]).map(fact => ({ value: fact, label: factLabel(t, fact) }));
  const opOptions = [
    { value: "eq", label: t("automation.editor.opEq") },
    { value: "neq", label: t("automation.editor.opNeq") },
    { value: "in", label: t("automation.editor.opIn") },
    { value: "not_in", label: t("automation.editor.opNotIn") },
  ];
  const changeOp = (nextOp: string) => {
    const nextList = nextOp === "in" || nextOp === "not_in";
    if (nextList) {
      const nextValue: PredicateValue[] = isListLeaf(value) ? value.value : [value.value];
      onChange({ fact: value.fact, op: nextOp as "in" | "not_in", value: nextValue });
    } else {
      const nextValue: PredicateValue = isListLeaf(value) ? value.value[0] ?? null : value.value;
      onChange({ fact: value.fact, op: nextOp as "eq" | "neq", value: nextValue });
    }
  };
  const changeFact = (fact: string) => {
    if (isListLeaf(value)) onChange({ fact, op: value.op, value: value.value });
    else onChange({ fact, op: value.op, value: value.value });
  };
  const changeText = (next: string) => {
    setText(next);
    if (isListLeaf(value)) onChange({ fact: value.fact, op: value.op, value: parseList(next) });
    else onChange({ fact: value.fact, op: value.op, value: parseScalar(next, value.fact) });
  };
  return (
    <div className="automation-predicate-leaf">
      <ChoiceSelect label={t("automation.editor.fact")} value={value.fact} options={factOptions} onChange={changeFact} />
      <ChoiceSelect label={t("automation.editor.operator")} value={value.op} options={opOptions} onChange={changeOp} />
      <Input
        aria-label={t("automation.editor.value")}
        placeholder={list ? t("automation.editor.valueListPlaceholder") : t("automation.editor.valuePlaceholder")}
        value={text}
        onChange={event => changeText(event.target.value)}
      />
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
      <div className="automation-predicate-row">
        <LeafEditor key={`${value.fact}:${value.op}`} value={value} facts={facts} onChange={next => onChange(next)} />
        {onRemove ? <Button type="button" size="xs" variant="ghost" onClick={onRemove}>{t("automation.editor.remove")}</Button> : null}
      </div>
    );
  }
  const kind = "and" in value ? "and" : "or" in value ? "or" : "not";
  const children = "and" in value ? value.and : "or" in value ? value.or : [value.not];
  const label = kind === "and" ? t("automation.editor.matchAnd") : kind === "or" ? t("automation.editor.matchOr") : t("automation.editor.matchNot");
  return (
    <div className={`automation-predicate-group automation-predicate-group--${kind}`} data-group-kind={kind}>
      <div className="automation-predicate-group-head">
        {depth === 0 ? (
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
        ) : <span className="automation-predicate-kind">{label}</span>}
        {onRemove ? <Button type="button" size="xs" variant="ghost" onClick={onRemove}>{t("automation.editor.remove")}</Button> : null}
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
      {kind !== "not" ? (
        <div className="automation-predicate-actions">
          <Button type="button" size="xs" variant="ghost" onClick={() => onChange(addChild(value, blankLeaf(facts)))}>
            {t("automation.editor.addCondition")}
          </Button>
          {depth < 2 ? (
            <Button type="button" size="xs" variant="ghost" onClick={() => onChange(addChild(value, { or: [blankLeaf(facts)] }))}>
              {t("automation.editor.addGroup")}
            </Button>
          ) : null}
        </div>
      ) : null}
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
          <Button type="button" size="xs" variant="ghost" onClick={() => onChange({ and: [value, blankLeaf(facts)] })}>
            {t("automation.editor.addCondition")}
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
