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
const settings = { session_id: "private-id", interval_days: 7, card_limit: 12, weekly_misses: 5, monthly_percent: 20, version: 2, next_run_at: "2025-01-01" };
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
  const blocked = !["busy", "not_configured"].includes(reason);
  expect(Boolean(view.container.querySelector("[role=alert]"))).toBe(blocked);
  expect(content()?.includes("Checks can’t run.")).toBe(blocked);
});

it("shows the scheduled time when busy before the next check", async () => {
  const next = new Date(Date.now() + 60_000);
  await render(async () => Response.json({ settings: { ...settings, reason: "busy", next_run_at: next.toISOString() }, sessions: team }));
  expect(content()).toContain(`Next check ${next.toLocaleString(en.language)}`);
  expect(content()).not.toContain(en.t("settings.tabs.librarian.reasons.busy"));
});

it.each([null, "invalid"])("shows busy without a valid next check (%s)", async next_run_at => {
  await render(async () => Response.json({ settings: { ...settings, reason: "busy", next_run_at }, sessions: team }));
  expect(content()).toContain(en.t("settings.tabs.librarian.reasons.busy"));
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
  expect(document.activeElement?.querySelector("[role=alert]")).toBeTruthy();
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
  expect(document.activeElement?.textContent).toContain("Nothing was saved");
  await save();
  expect(content()).toContain("Couldn’t save");
  expect(document.activeElement?.textContent).toContain("Couldn’t save");
  await save();
  expect(content()).toContain("Someone else");
  expect(document.activeElement?.textContent).toContain("Someone else");
  await save();
  expect(puts[3]).toEqual({ session_id: "private-id", interval_days: 8, card_limit: 12, weekly_misses: 5, monthly_percent: 20, expectedVersion: 3 });
  expect(content()).toContain("Saved.");
  expect(document.activeElement?.textContent).toBe("Saved.");
});

it("shows progress during the live check and refreshes status after saving None", async () => {
  let finishLoad!: (response: Response) => void;
  let finishSave!: (response: Response) => void;
  let checks = 0;
  const empty = { ...settings, session_id: null, reason: "not_configured" };
  const request: typeof fetch = async (url, init) => {
    if (String(url).endsWith("persistent-sessions")) return Response.json({ sessions: [] });
    if (init?.method === "PUT") {
      expect(JSON.parse(String(init.body)).session_id).toBeNull();
      return new Promise(resolve => { finishSave = resolve; });
    }
    if (++checks === 1) return new Promise(resolve => { finishLoad = resolve; });
    return Response.json({ settings: { ...empty, version: 3 } });
  };
  await render(request);
  expect(view.container.querySelector('[data-slot="frame-loading"]')).toBeTruthy();
  await act(async () => finishLoad(Response.json({ settings: empty })));
  expect(content()).toContain("No check yet");
  expect(view.container.querySelector('[role="combobox"]')).toBeNull();
  await save();
  expect(content()).toContain("Saving…");
  await act(async () => finishSave(Response.json({ settings: { version: 3 } })));
  expect(checks).toBe(2);
  expect(content()).toContain("No Librarian chosen.");
});

it.each([
  ["started", "Started"],
  ["claimed", "Starting"],
  ["unknown", "The next check is on the usual date."],
  ["failed", "Soulstream tries again in about five minutes."],
])("reports the last result %s", async (last_result, message) => {
  await render(async () => Response.json({
    sessions: team, settings: { ...settings, last_result, last_run_at: "2026-12-01" },
  }));
  expect(content()).toContain(message);
  expect(content()).not.toMatch(/Succeeded|Finished/);
});

it.each([409, 200])("keeps the %i notice focused throughout a deferred refresh", async status => {
  let refresh!: (response: Response) => void;
  let loaded = false;
  await render(async (url, init) => {
    if (String(url).endsWith("persistent-sessions")) return Response.json({ sessions: team });
    if (init?.method === "PUT") return Response.json({}, { status });
    if (loaded) return new Promise(resolve => { refresh = resolve; });
    loaded = true;
    return Response.json({ settings });
  });

  const form = view.container.querySelector("form")!;
  const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  button.focus();
  await save();
  const notice = document.activeElement;
  expect(notice?.textContent).toContain(status === 409 ? "Someone else" : "Saved.");
  expect(form.contains(notice)).toBe(true);
  expect(view.container.querySelector('[data-slot="frame-loading"]')).toBeNull();
  expect(button.disabled).toBe(true);

  await act(async () => refresh(Response.json({ settings: { ...settings, version: 3, interval_days: 15 } })));
  expect(document.activeElement).toBe(notice);
  expect(button.disabled).toBe(false);
  expect(form.querySelector<HTMLInputElement>('input[type="number"]')!.value).toBe(status === 409 ? "7" : "15");
});

it("uses locale word breaks even when the host page does not set them", async () => {
  await render(async () => Response.json({ settings, sessions: team }));
  expect(view.container.querySelector("form")!.classList.contains("[word-break:var(--locale-word-break,keep-all)]")).toBe(true);
});

it("edits both bounded alert limits without a selected Librarian", async () => {
  let body;
  await render(async (_, init) => {
    if (init?.method === "PUT") body = JSON.parse(String(init.body));
    return Response.json({ settings: { ...settings, session_id: null }, sessions: [] });
  });
  expect(content()).toContain("Only team questions checked by the Librarian count toward these limits.");
  const inputs = view.container.querySelectorAll<HTMLInputElement>("fieldset input");
  expect(inputs).toHaveLength(2);
  for (const [index, input] of Array.from(inputs).entries()) {
    expect([input.min, input.max, input.step]).toEqual(["1", "100", "1"]);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, String(index + 8));
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  await save();
  expect(body).toMatchObject({ session_id: null, weekly_misses: 8, monthly_percent: 9, expectedVersion: 2 });
});
