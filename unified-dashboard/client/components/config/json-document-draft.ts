import { isRecord } from "../../../../packages/wire-schema/src/json_record";

export type Draft = { base: string; text: string; version: number };

export const documentText = (value: unknown) => JSON.stringify(value, null, 2);

export const draftOf = (value: unknown, version: number): Draft => {
  const text = documentText(value);
  return { base: text, text, version };
};

export function createKeptDraft() {
  let kept: Draft | null = null;
  return {
    read: () => kept,
    keep: (draft: Draft) => { kept = draft.text === draft.base ? null : draft; },
    clear: () => { kept = null; },
  };
}

export function issueLines(issues: readonly unknown[]): string[] {
  return issues.flatMap(issue => {
    if (!isRecord(issue) || typeof issue.message !== "string") return [];
    const path = Array.isArray(issue.path) ? issue.path.join(".") : "";
    return [path ? `${path}: ${issue.message}` : issue.message];
  });
}
