/** @vitest-environment jsdom */
import { act } from "react";
import { expect, it, vi } from "vitest";
import { LoginSettingsTab } from "./LoginSettingsTab";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";

enableReactAct();

it("shows a callback URL before credentials are entered and preserves it when saved", async () => {
  const callback = "https://soul.example/api/auth/oidc/123/callback";
  const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith("/new")) return Response.json({ id: "123", callbackUrl: callback });
    if (init?.method === "POST") return Response.json({ id: "123", callbackUrl: callback });
    return Response.json({ providers: [] });
  });
  const { container, root } = createDomView();
  try {
    await act(async () => root.render(<LoginSettingsTab request={request as typeof fetch} />));
    const add = Array.from(container.querySelectorAll("button")).find(button => button.textContent?.includes("제공자 추가"));
    await act(async () => { add!.click(); await Promise.resolve(); });
    expect(document.querySelector('[data-testid="oidc-callback-url"]')?.textContent).toBe(callback);
    const inputs = Array.from(document.querySelectorAll<HTMLInputElement>('#oidc-provider-form input:not([readonly])'));
    for (const [input, value] of inputs.map((input, index) => [input, ["Example", "https://issuer.example", "client", "secret"][index]!] as const)) {
      await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
    }
    await act(async () => document.querySelector<HTMLFormElement>("#oidc-provider-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    const sent = JSON.parse(String(request.mock.calls.find(([, init]) => init?.method === "POST")?.[1]?.body));
    expect(sent.id).toBe("123");
    expect(sent.callbackUrl).toBe(callback);
  } finally { await act(async () => root.unmount()); container.remove(); }
});
