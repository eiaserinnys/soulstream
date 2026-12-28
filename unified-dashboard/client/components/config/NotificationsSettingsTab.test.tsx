/** @vitest-environment jsdom */
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@soulstream/i18n";
import { createDomView, enableReactAct } from "../../tests/dom_test_helpers";
import { NotificationsSettingsTab } from "./NotificationsSettingsTab";
import { visibleConfigTabs } from "./configTabs";

enableReactAct();
const i18n = createI18n("en");
let view: ReturnType<typeof createDomView>;
const click = async (element: HTMLElement) => act(async () => element.click());
const toggle = (name: string) => [...view.container.querySelectorAll<HTMLElement>('[role="switch"]')]
  .find(el => document.getElementById(el.getAttribute("aria-labelledby")!)?.textContent === name)!;
async function mount(fail = false) {
  view = createDomView();
  vi.stubGlobal("PointerEvent", MouseEvent);
  const prefs = { categories: { need_to_intervene: true, ready_for_review: true, errors_and_auth: true, session_complete: false, activity_updates: false }, mutedFolderIds: ["hidden"] };
  const patches: unknown[] = [];
  const request = vi.fn(async (url, init) => {
    if (url === "/api/folders?sessions=false") return Response.json({ folders: [{ id: "work", name: "Work" }] });
    if (url !== "/api/user/preferences/notifications") throw Error();
    if (init?.method === "PATCH") {
      const patch = JSON.parse(init.body);
      patches.push(patch);
      if (fail) return new Response(null, { status: 503 });
      Object.assign(prefs.categories, patch.categories);
      if (patch.mutedFolderIds) prefs.mutedFolderIds = patch.mutedFolderIds;
    }
    return Response.json(prefs);
  });
  await view.render(<I18nextProvider i18n={i18n}><NotificationsSettingsTab email=" ME@Example.com " request={request} /></I18nextProvider>);
  return patches;
}
afterEach(async () => {
  await view.dispose();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it("offers personal settings and patches just the changed category or mute list", async () => {
  const patches = await mount();
  expect(visibleConfigTabs(false, i18n.t).filter(tab => tab.group === "personal").at(-1)).toMatchObject({ id: "notifications", adminOnly: false });
  expect(view.container.textContent).not.toContain("hidden");
  await click(toggle("Session completion"));
  expect(toggle("Session completion").getAttribute("aria-checked")).toBe("true");
  await click(toggle("Work"));
  await click(toggle("Work"));
  expect(patches).toEqual([{ categories: { session_complete: true } }, { mutedFolderIds: ["hidden", "work"] }, { mutedFolderIds: ["hidden"] }]);
});
it("leaves the saved value on a failed write", async () => {
  await mount(true);
  await click(toggle("Session completion"));
  expect(toggle("Session completion").getAttribute("aria-checked")).toBe("false");
  expect(view.container.querySelector('[role="alert"]')).toBeTruthy();
});
it("requests permission only on click and keeps browser changes local", async () => {
  const requestPermission = vi.fn(async () => "granted");
  const send = vi.fn();
  vi.stubGlobal("Notification", class {
    static permission = "default";
    static requestPermission = requestPermission;
    constructor(title: string, options: NotificationOptions) { send(title, options); }
  });
  const patches = await mount();
  expect(requestPermission).not.toHaveBeenCalled();
  const action = () => view.container.querySelector<HTMLButtonElement>("button:not([role=switch])")!;
  await click(action());
  await click(toggle("Silent notifications"));
  await click(action());
  expect(send).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ silent: true }));
  await click(toggle("Show notifications"));
  expect(JSON.parse(localStorage.getItem("soulstream-notifications-device:me@example.com")!)).toEqual({ browserEnabled: false, silent: true });
  expect(patches).toEqual([]);
});
