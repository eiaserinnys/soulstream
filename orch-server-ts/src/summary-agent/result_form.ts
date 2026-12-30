import { isRecord } from "@soulstream/wire-schema/json-record";

const itemKinds = ["folder", "card", "document", "page"] as const;
type ItemKind = typeof itemKinds[number];
export type ItemLink = { kind: ItemKind; id: string };
type Field = { type: "boolean" | "number" | "item_link" }
  | { type: "enum"; choices: readonly string[] };

export type ResultForm = Readonly<Record<string, Field>>;
type ResultValue = boolean | number | string | ItemLink;

export function isResultForm(value: unknown): value is ResultForm {
  if (!isRecord(value) || Object.keys(value).length === 0) return false;
  return Object.entries(value).every(([name, field]) => {
    if (!name.trim() || !isRecord(field)) return false;
    switch (field.type) {
      case "boolean":
      case "number":
      case "item_link":
        return Object.keys(field).length === 1;
      case "enum":
        return Object.keys(field).length === 2 && Array.isArray(field.choices)
          && field.choices.length > 0 && field.choices.every(choice => typeof choice === "string" && choice.trim())
          && new Set(field.choices).size === field.choices.length;
      default:
        return false;
    }
  });
}

export function validateResult(form: ResultForm, output: unknown): Record<string, ResultValue> | null {
  if (!isResultForm(form) || !isRecord(output) || Object.keys(output).length !== Object.keys(form).length) return null;
  const entries: [string, ResultValue][] = [];
  for (const [name, field] of Object.entries(form)) {
    if (!Object.hasOwn(output, name)) return null;
    const value = output[name];
    switch (field.type) {
      case "boolean":
        if (typeof value !== "boolean") return null;
        break;
      case "number":
        if (typeof value !== "number" || !Number.isFinite(value)) return null;
        break;
      case "enum":
        if (typeof value !== "string" || !field.choices.includes(value)) return null;
        break;
      case "item_link":
        if (!isItemLink(value)) return null;
        entries.push([name, { kind: value.kind, id: value.id }]);
        continue;
    }
    entries.push([name, value]);
  }
  return Object.fromEntries(entries);
}

function isItemLink(value: unknown): value is ItemLink {
  return isRecord(value) && Object.keys(value).length === 2
    && itemKinds.some(kind => kind === value.kind)
    && typeof value.id === "string" && value.id.length > 0 && !value.id.includes("\0");
}
