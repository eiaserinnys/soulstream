/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { buttonByText, click, createDomView, enableReactAct, waitFor, type DomView } from "../tests/dom_test_helpers";
import { AgentOwnersTab } from "./AgentOwnersTab";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));

enableReactAct();
let view: DomView | undefined;
afterEach(async () => { await view?.dispose(); });

it("renders agents and hands a profile to the selected user", async () => {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({
      agents: [{
        id: "support", kind: "profile", name: "Support agent", version: 4,
        owner_display_name: "Former owner", owner_disabled_at: null,
      }],
      users: [{ id: "someone", email: "someone@example.test", display_name: "Someone" }],
    }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  view = createDomView();
  await view.render(<AgentOwnersTab request={request} />);
  expect(view.container.textContent).toContain("Support agent");
  expect(view.container.textContent).toContain("Former owner");
  await click(buttonByText("admin.agentOwners.handTo"));
  const picker = document.querySelector<HTMLButtonElement>('[aria-label="admin.agentOwners.chooseUser"]')!;
  await click(picker);
  const option = document.querySelector<HTMLElement>('[role="option"]')!;
  expect(option.textContent).toBe("Someone (someone@example.test)");
  await click(option);
  await click(buttonByText("admin.agentOwners.confirm"));
  expect(request).toHaveBeenLastCalledWith("/api/admin/agent-owners/hand-over", expect.objectContaining({
    method: "POST",
    body: JSON.stringify({ id: "support", kind: "profile", owner_user_id: "someone", expected_version: 4 }),
  }));
  await waitFor(() => expect(view?.container.textContent).toContain("admin.agentOwners.empty"));
});
