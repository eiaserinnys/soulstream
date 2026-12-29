/** @vitest-environment happy-dom */
import { createElement } from "react";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vitest";
import { AgentAtomContextFields } from "./AgentAtomContextFields";
import { createDomView, typeIntoSync } from "../tests/dom_test_helpers";

it("edits folder_id as the folder condition", () => {
  const { container, root } = createDomView();
  const onChange = vi.fn();
  flushSync(() => root.render(createElement(AgentAtomContextFields, { context: { node_id: "test" }, index: 0, onChange, onRemove: () => {} })));
  const field = container.querySelector<HTMLInputElement>('input[aria-label="조건 · 폴더 ID"]');
  expect(field).not.toBeNull();
  expect(container.textContent).not.toContain("컨테이너 종류");
  typeIntoSync(field!, "folder-a");
  expect(onChange).toHaveBeenCalledWith({ node_id: "test", applies_when: { folder_id: ["folder-a"] } });
  flushSync(() => root.unmount());
  container.remove();
});
