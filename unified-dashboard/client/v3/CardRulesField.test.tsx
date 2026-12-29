// @vitest-environment happy-dom
import { act } from "react";
import { expect, it, vi } from "vitest";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";
import { CardRulesField } from "./CardRulesField";
import { CardStatusPicker } from "./CardStatusPicker";
import { reviewCard } from "./components-review-fixtures";

enableReactAct();
it("writes a preset, then disables a rule without changing the preset", async () => {
  const { root, container } = createDomView();
  const onChange = vi.fn();
  vi.stubGlobal("PointerEvent", MouseEvent);
  const props = { presetIds: ["require-pass"], disabled: false, onChange };
  try {
    await act(() => root.render(<CardRulesField {...props} />));
    await act(() => container.querySelectorAll("button")[1]!.click());
    const preset = { version: 1, ruleSet: "independent-review@1" } as const;
    expect(onChange).toHaveBeenCalledWith(preset);
    await act(() => root.render(<CardRulesField {...props} value={preset} />));
    await act(() => container.querySelector<HTMLElement>('[role="switch"]')!.click());
    expect(onChange).toHaveBeenLastCalledWith({ ...preset, disabled: ["require-pass"] });
  } finally {
    vi.unstubAllGlobals();
    await act(() => root.unmount());
    container.remove();
  }
});
it("shows the rule and guidance on a disabled status", async () => {
  const { root, container } = createDomView();
  const load = async () => ({
    card: reviewCard,
    reports: [],
    sessions: [],
    questions: [],
    allowedTransitions: [
      {
        command: "set_card_status",
        to: "done",
        allowed: false,
        deniedBy: "require-pass",
        guidance: "Request review first.",
      },
    ],
  });
  try {
    await act(() =>
      root.render(
        <CardStatusPicker onOpen={vi.fn()} card={reviewCard} control={{ pending: false, load, change: vi.fn() }} />,
      ),
    );
    await act(async () => {
      container.querySelector("button")!.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const denied = document.querySelector(".v3-rule-guidance")!;
    expect(denied.textContent).toContain("require-pass · Request review first.");
    expect(denied.closest("button")?.disabled).toBe(true);
  } finally {
    await act(() => root.unmount());
    container.remove();
  }
});
