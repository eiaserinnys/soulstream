import { expect, it } from "vitest";
import { isResultForm, validateResult } from "../src/summary-agent/result_form.js";

it("validates exactly the declared fixed fields", () => {
  const form = {
    ready: { type: "boolean" },
    count: { type: "number" },
    status: { type: "enum", choices: ["open", "closed"] },
    source: { type: "item_link" },
  } as const;
  const valid = { ready: true, count: 2, status: "open", source: { kind: "card", id: "card-id" } };
  expect(isResultForm(form)).toBe(true);
  expect(validateResult(form, valid)).toEqual(valid);
  for (const field of [{ type: "string" }, { type: "enum", choices: [] }, { type: "boolean", description: "text" }]) {
    expect(isResultForm({ field })).toBe(false);
  }
  for (const patch of [{ extra: "text" }, { ready: 1 }, { count: Infinity }, { status: "other" },
    { source: { ...valid.source, label: "text" } }, { source: { kind: "url", id: "external" } }]) {
    expect(validateResult(form, { ...valid, ...patch })).toBeNull();
  }
  expect(validateResult(form, { ...valid, source: undefined })).toBeNull();
});
