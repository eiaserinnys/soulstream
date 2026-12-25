import { expect, test } from "./test";

import { installV3VisualQaRoutes } from "./v3-visual-fixtures";
import { chatUiSession, installChatUiRoutes, openChatUi } from "./chat-ui-fixtures";

test("renders the built v3 dashboard with its deterministic API fixture", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("soul-dashboard-theme", "dark");
    localStorage.setItem("ls.webglGlass", "0");
    const serviceWorker = navigator.serviceWorker;
    if (!serviceWorker) return;
    Object.defineProperty(serviceWorker, "register", {
      configurable: true,
      value: async () => ({
        update: async () => undefined,
        active: null,
        installing: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }),
    });
    Object.defineProperty(serviceWorker, "controller", {
      configurable: true,
      get: () => null,
    });
  });
  await installV3VisualQaRoutes(page);

  await page.goto("/v3", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("card-home")).toBeVisible();
  await expect(page.getByTestId("cockpit-status-bar")).toBeVisible();
  await expect(page.getByTestId("home-pas-dock")).toBeVisible();
  await expect(page.locator(".v3-card-inbox")).toHaveCount(0);
  await expect(page.getByTestId("persistent-session-entry")).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test("HTTP history and SSE UI append through the actual chat composer without sending", async ({ page }) => {
  const harness = await installChatUiRoutes(page, { live: true });
  const root = await openChatUi(page);
  const draft = root.locator('textarea[data-slot="chat-input-body"]');
  await draft.fill("스모크 초안");
  harness.releaseLive();
  await expect(root.locator(".chat-ui")).toHaveCount(2);
  await root.getByRole("button", { name: "이 조건으로 질문", exact: true }).last().click();
  await expect(draft).toHaveValue("스모크 초안\n\n8명, 연간 결제: 아니오, 월 232,000원 조건으로 비교해 줘.");
  await expect(draft).toBeFocused();
  expect(harness.sends).toEqual([]);
  harness.releaseFinal(); harness.releaseDuplicate();
  await expect(root.getByText("앞뒤 최종 답", { exact: true })).toBeVisible();
  expect(harness.errors).toEqual([]);
});

test("fresh dock does not resume the full-page transcript cursor", async ({ page }) => {
  await installChatUiRoutes(page, {ui:false});
  let dockOpened = false;
  const dockRequests: string[] = [];
  await page.route("**/api/sessions/*/events*", route => {
    const url = new URL(route.request().url());
    if (dockOpened) dockRequests.push(url.search);
    if (dockOpened && url.searchParams.has("lastEventId")) return route.fulfill({status:503, body:"replay unavailable"});
    return route.fulfill({contentType:"text/event-stream",body:'event: history_sync\ndata: {"type":"history_sync","last_event_id":8,"is_live":true}\n\n'});
  });
  await page.goto("/persistent/" + chatUiSession);
  await expect(page.getByText(/기존 일반 답 8/)).toBeVisible();
  dockOpened = true;
  await page.evaluate(() => {
    window.history.pushState({}, "", "/v3");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  const dock = page.getByTestId("home-pas-dock");
  await expect.poll(() => dockRequests[0]).toBe("");
  await expect(dock.getByText(/기존 일반 답 8/)).toBeVisible();
});

for (const revisit of ["return from full-page chat", "switch away and back"] as const) {
  test(`dock Reconnect starts fresh after a failed replay on ${revisit}`, async ({ page }) => {
    await installChatUiRoutes(page, { ui: false });
    let rejectReplay = false;
    const requests: (string | null)[] = [];
    await page.route("**/api/sessions/*/events*", route => {
      const url = new URL(route.request().url());
      const operator = url.pathname.split("/")[3] === chatUiSession;
      const cursor = url.searchParams.get("lastEventId");
      if (operator && rejectReplay) {
        requests.push(cursor);
        if (cursor) return route.fulfill({ status: 503, body: "replay unavailable" });
      }
      const marker = 'event: history_sync\ndata: {"type":"history_sync","last_event_id":8,"is_live":true}\n\n';
      const update = operator && rejectReplay
        ? 'id: 9\nevent: assistant_message\ndata: {"type":"assistant_message","timestamp":9,"content":"Live after recovery","tool_use_id":"fixture-9","_final_for_live_stream":true}\n\n'
        : "";
      return route.fulfill({ contentType: "text/event-stream", body: marker + update });
    });

    await page.goto("/v3");
    const dock = page.getByTestId("home-pas-dock");
    await expect(dock.getByText(/기존 일반 답 8/)).toBeVisible();
    if (revisit === "return from full-page chat") {
      const navigate = (path: string) => page.evaluate(target => {
        window.history.pushState({}, "", target);
        window.dispatchEvent(new PopStateEvent("popstate"));
      }, path);
      await navigate("/persistent/" + chatUiSession);
      await expect(dock).toHaveCount(0);
      await expect(page.getByText(/기존 일반 답 8/)).toBeVisible();
      rejectReplay = true;
      await navigate("/v3");
    } else {
      const select = async (id: string) => {
        await dock.getByTestId("home-pas-switch").click();
        await dock.locator(`[data-pas-choice="${id}"] button`).first().click();
      };
      const otherTimeline = page.waitForResponse(response =>
        new URL(response.url()).pathname === "/api/sessions/run-alpha-1/timeline");
      await select("run-alpha-1");
      await otherTimeline;
      await expect(dock.getByText(/기존 일반 답 8/)).toBeVisible();
      rejectReplay = true;
      await select(chatUiSession);
    }

    const retry = dock.getByTestId("v3-session-stream-retry");
    await expect(retry).toBeVisible();
    expect(requests[0]).toBe("8");
    await retry.click();
    await expect(dock.getByText(/기존 일반 답 8/)).toBeVisible();
    await expect(dock.getByText("Live after recovery")).toBeVisible();
    expect(requests).toContain(null);
    await expect(retry).toBeHidden();
  });
}
