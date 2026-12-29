/** @vitest-environment happy-dom */
import { expect, it, vi } from "vitest";
import { createDomView, enableReactAct } from "../../tests/dom_test_helpers";
import { SettingsLeaveConfirm, SettingsSaveBar } from "./SettingsSaveBar";

enableReactAct();

it.each(["Save", "Save and move"])("%s retains focus and ignores presses while saving", async action => {
  const view = createDomView();
  const onSave = vi.fn();
  const render = (busy: boolean, saveBlocked = false) => {
    const props = { busy, saveBlocked, onSave, onDiscard: vi.fn() };
    return view.render(action === "Save"
      ? <SettingsSaveBar {...props} summary="Team" notice={null} />
      : <SettingsLeaveConfirm {...props} count={1} destination="Teams" onStay={vi.fn()} />);
  };
  try {
    await render(false);
    const save = view.container.querySelector<HTMLButtonElement>(".agent-save-actions button:last-child")!;
    save.focus();
    save.click();
    expect(onSave).toHaveBeenCalledTimes(1);
    await render(true, true);
    expect(document.activeElement).toBe(save);
    expect(save.disabled).toBe(false);
    expect(save.getAttribute("aria-disabled")).toBe("true");
    save.click();
    expect(onSave).toHaveBeenCalledTimes(1);
    await render(false, true);
    expect(save.disabled).toBe(true);
    save.click();
    expect(onSave).toHaveBeenCalledTimes(1);
  } finally { await view.dispose(); }
});
