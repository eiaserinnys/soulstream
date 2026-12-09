import { asRecord, isRecord } from "../../../../packages/wire-schema/src/json_record";
import {
  list, RATE_KEYS, rowsOf, SNAPSHOT_KEYS, TASK_KEYS, unique, type CatalogDocument, type CatalogList,
} from "../../../../packages/wire-schema/src/model_catalog_document";
import { issueLines } from "../config/json-document-draft";
import type { AddedRows } from "./model-catalog-draft";

export type CatalogView = { preset: number; model: number; alias: number; query: string };
export type FieldErrors = ReadonlyMap<string, readonly string[]>;

export type CatalogForm = {
  document: CatalogDocument;
  errors: FieldErrors;
  disabled: boolean;
  added: AddedRows;
  view: CatalogView;
  setView(patch: Partial<CatalogView>): void;
  change(fieldKey: string, mutate: (draft: CatalogDocument) => void): void;
  addRow(list: CatalogList, row: Record<string, unknown>): void;
  removeRow(list: CatalogList, index: number): void;
};

const ROW_FIELDS: Record<CatalogList, readonly string[]> = {
  presets: ["id", "label", "backend", "model", "provider", "group", "supported_efforts", "default_effort", "trusted_execution", "context_window"],
  models: ["model", "provider", "display_name", "aliases", "rates", "source"],
  preset_aliases: ["id", "target", "label"],
};
const DOCUMENT_FIELDS: readonly string[] = [
  "persistent_defaults.model_preset",
  ...TASK_KEYS.map(key => `task_defaults.${key}.model_preset`),
  ...SNAPSHOT_KEYS.map(key => `price_snapshot.${key}`),
];

export function readDocument(text: string): CatalogDocument | null {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

export function writeDocument(document: CatalogDocument, previousText: string): string {
  const indent = /\n([ \t]+)/.exec(previousText)?.[1] ?? "";
  const text = JSON.stringify(document, null, indent);
  return previousText.endsWith("\n") ? `${text}\n` : text;
}

export function childRecord(parent: Record<string, unknown>, key: string): Record<string, unknown> {
  const child = asRecord(parent[key]) ?? {};
  parent[key] = child;
  return child;
}

export function rowAt(document: CatalogDocument, name: CatalogList, index: number): Record<string, unknown> {
  const rows = list(document[name]);
  const row = asRecord(rows[index]) ?? {};
  rows[index] = row;
  return row;
}

export function setKey(target: Record<string, unknown>, key: string, value: unknown) {
  if (value === undefined) delete target[key];
  else target[key] = value;
}

export const isNewRow = (index: number, length: number, added: number) => index >= length - added;

function fieldKeyOf(path: readonly string[], document: CatalogDocument): string | null {
  const [head, index, field, leaf] = path;
  if (head !== "presets" && head !== "models" && head !== "preset_aliases") {
    const key = path.join(".");
    return DOCUMENT_FIELDS.includes(key) ? key : null;
  }
  if (index === undefined || field === undefined) return null;
  if (!(Number(index) < rowsOf(document, head).length) || !ROW_FIELDS[head].includes(field)) return null;
  const isRate = field === "rates" && (RATE_KEYS as readonly string[]).includes(leaf ?? "");
  return path.slice(0, isRate ? 4 : 3).join(".");
}

export function splitIssues(issues: readonly unknown[], document: CatalogDocument) {
  const fields = new Map<string, string[]>();
  const unmatched: unknown[] = [];
  for (const issue of issues) {
    const { path, message } = asRecord(issue) ?? {};
    const key = Array.isArray(path) ? fieldKeyOf(path.map(String), document) : null;
    if (key && typeof message === "string") fields.set(key, [...fields.get(key) ?? [], message]);
    else unmatched.push(issue);
  }
  return { fields, lines: issueLines(unmatched) };
}

export function withoutFieldErrors(errors: FieldErrors, fieldKey: string): FieldErrors {
  return new Map([...errors].filter(([key]) => key !== fieldKey && !key.startsWith(`${fieldKey}.`)));
}

export function errorRows(errors: FieldErrors, name: CatalogList): number[] {
  return unique([...errors.keys()].filter(key => key.startsWith(`${name}.`)).map(key => key.split(".")[1]!))
    .map(Number).sort((left, right) => left - right);
}
