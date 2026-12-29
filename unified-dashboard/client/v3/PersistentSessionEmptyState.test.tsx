/** @vitest-environment happy-dom */
import { act, StrictMode } from "react";
import { expect, it, vi } from "vitest";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";
import type { PersistentCreateDefaults } from "../lib/persistent-sessions";
import { PersistentSessionEmptyState } from "./PersistentSessionEmptyState";
enableReactAct();
const screen = (bootstrap: ReturnType<typeof vi.fn>, missing?: boolean, reason?: string) =>
  <StrictMode><PersistentSessionEmptyState api={{bootstrap:bootstrap as never}} isAdmin={false}
    onCreate={vi.fn()} onOpenCodingAgents={vi.fn()} defaults={{
      main_pas_missing:missing, main_unavailable_reason:reason, bootstrap_enabled:!!missing,
    } as PersistentCreateDefaults}/></StrictMode>;

it("requests once across rerenders and retries after a failure", async () => {
  const view=createDomView();
  const bootstrap=vi.fn().mockRejectedValue(new Error("No available default PAS model"));
  try {
    await view.render(screen(bootstrap,true));
    await view.render(screen(bootstrap,true));
    expect(bootstrap).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBeTruthy();
    expect(view.container.textContent).not.toContain("No available default PAS model");
    await act(async()=>view.container.querySelector("button")!.click());
    expect(bootstrap).toHaveBeenCalledTimes(2);
  } finally { await view.dispose(); }
});
it("leaves disabled bootstrap alone", async () => {
  const view=createDomView();
  const bootstrap=vi.fn();
  try { await view.render(screen(bootstrap)); expect(bootstrap).not.toHaveBeenCalled(); }
  finally { await view.dispose(); }
});
it.each(["No default PAS profile is configured", "No access to the default PAS profile",
  "연결된 노드가 없습니다. 노드를 연결한 뒤 다시 만드세요.", "No connected node has the default PAS profile",
  "No available Claude sandbox and account for this person", "No available default PAS model"])("offers recovery without exposing %s", async reason=>{
  const view=createDomView();
  const bootstrap=vi.fn().mockRejectedValue(new Error(reason));
  try {
    await view.render(screen(bootstrap,true,reason));
    expect(view.container.querySelector('[data-testid="persistent-empty-unavailable"]')).not.toBeNull();
    expect(view.container.textContent).not.toContain(reason);
    expect(bootstrap).not.toHaveBeenCalled();
  } finally { await view.dispose(); }
});
