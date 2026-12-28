/** @vitest-environment jsdom */
import { act } from "react";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@soulstream/i18n";
import { afterEach, expect, it, vi } from "vitest";
import { createDomView, enableReactAct, type DomView } from "../tests/dom_test_helpers";
import { LibrarianTab } from "./LibrarianTab";
import { visibleConfigTabs } from "./config/configTabs";

enableReactAct();
const en = createI18n("en");
let view: DomView;
afterEach(async () => { await view?.dispose(); });
const settings = { session_id: "private-id", interval_days: 7, card_limit: 12, version: 2, next_run_at: "2025-01-01" };
const team = [{ session_id: "private-id", display_name: "River", persistent: true, pas_kind: "team" }];
async function render(request: typeof fetch) {
  view = createDomView();
  await view.render(<I18nextProvider i18n={en}><LibrarianTab request={request} /></I18nextProvider>);
}
const content = () => view.container.textContent;
const save = async () => act(async () => view.container.querySelector("form")!.requestSubmit());

it("never grants the tab to a role", () => {
  expect(visibleConfigTabs(false, en.t, false, ["librarian"], true).some(t => t.id === "librarian")).toBe(false);
});

it.each("not_configured busy multi_user_off not_team not_persistent archived admin_profile missing_folder shared_folder missing_node snapshot_failed worker_not_ready missing_profile shared_key missing_own_key key_disabled other_key wrong_key_link personal_follow invalid_follow personal_key inactive_key key_scope write_outside_knowledge sandbox_denied atom_disconnected atom_unavailable".split(" "))("explains %s instead of next check", async reason => {
  await render(async () => Response.json({ settings: { ...settings, reason }, sessions: team }));
  expect(content()).toContain(en.t("settings.tabs.librarian.reasons." + reason));
  expect(content()).not.toContain("Next check");
});

it("guides setup and hides unavailable identifiers and unknown codes", async () => {
  await render(async () => Response.json({ settings: { ...settings, reason: "unexpected_code" }, sessions: [] }));
  expect(content()).toContain("Make team assistant");
  expect(content()).toContain("No longer available");
  expect(content()).toContain("Check the assistant");
  expect(content()).not.toMatch(/unexpected_code|private-id/);
});

it("retries loading, explains save errors and preserves edits across conflicts", async () => {
  let version = 2;
  const statuses = [422, 500, 409, 200];
  const puts: unknown[] = [];
  const request = vi.fn<typeof fetch>(async (_, init) => {
    if (init?.method === "PUT") {
      puts.push(JSON.parse(String(init.body)));
      const status = statuses.shift();
      if (status === 409) version++;
      return Response.json({ reason: "shared_key" }, { status });
    }
    return Response.json({ settings: { ...settings, version }, sessions: team });
  });
  request.mockRejectedValueOnce(new Error());
  await render(request);
  expect(content()).toContain("Couldn’t load");
  await act(async () => view.container.querySelector("button")!.click());
  expect(content()).toContain("Within about a minute");
  const input = view.container.querySelector<HTMLInputElement>("input[type=number]")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "8");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await save();
  expect(content()).toContain("shared Atom key");
  expect(content()).toContain("Nothing was saved");
  await save();
  expect(content()).toContain("Couldn’t save");
  await save();
  expect(content()).toContain("Someone else");
  await save();
  expect(puts[3]).toEqual({ session_id: "private-id", interval_days: 8, card_limit: 12, expectedVersion: 3 });
  expect(content()).toContain("Saved.");
});
