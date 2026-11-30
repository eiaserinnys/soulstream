import { expect, it } from "vitest";
import { renderText } from "../src/text.js";
import type { NormalizedChatUiDocumentV1 } from "../src/types.js";

it("keeps saved Korean text and translates display text", () => {
  const doc: NormalizedChatUiDocumentV1 = {
    schema_version: 1,
    fields: {
      yes: { type: "boolean", initial: true },
      no: { type: "boolean", initial: false },
      choices: { type: "selection", initial: [], options: [{ id: "a", label: "A" }] },
    },
    body: [
      { id: "yes", kind: "checkbox", field: "yes", label: "A" },
      { id: "no", kind: "checkbox", field: "no", label: "B" },
      { id: "choices", kind: "form", items: [{ field: "choices", label: "C" }], submitLabel: "Go", action: { type: "compose" } },
      { id: "source", kind: "citation", source: "ref" },
    ],
    sources: { ref: { type: "assumption", label: "Reference" } },
    assumptions: ["Assumption"], data: {}, units: {}, computed: {},
  };
  const translations: Record<string, string> = {
    "shared.chatUi.yes": "Yes", "shared.chatUi.no": "No",
    "shared.chatUi.noSelection": "No selection", "shared.chatUi.source": "Source",
    "shared.chatUi.assumptions": "Assumptions",
  };
  expect(renderText(doc)).toBe("A: 예\n\nB: 아니오\n\nC: 선택 없음\n\n출처: Reference\n\n가정: Assumption");
  expect(renderText(doc, undefined, (key) => translations[key] ?? key)).toBe(
    "A: Yes\n\nB: No\n\nC: No selection\n\nSource: Reference\n\nAssumptions: Assumption",
  );
});
