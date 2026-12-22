/** @vitest-environment jsdom */
import { act } from "react";
import { expect, it, vi } from "vitest";
import { LoginSettingsTab } from "./LoginSettingsTab";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";

enableReactAct();

it("disables password login and explains when no password is configured", async () => {
  const request = vi.fn(async (input: RequestInfo | URL) => String(input).endsWith("/password-login")
    ? Response.json({ password_login_enabled: false, password_configured: false })
    : Response.json({ providers: [] }));
  const { container, root } = createDomView();
  try {
    await act(async () => root.render(<LoginSettingsTab request={request as typeof fetch} />));
    const toggle = container.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle.hasAttribute("data-disabled")).toBe(true);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(container.textContent).toContain("DASHBOARD_ADMIN_PASSWORD");
    await act(async () => toggle.click());
    expect(request.mock.calls).toHaveLength(2);
  } finally { await act(async () => root.unmount()); container.remove(); }
});

it("previews the custom callback before saving the provider", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const callback = `https://soul.example/api/auth/oidc/${id}/callback`;
  const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith("/password-login")) return Response.json({ password_login_enabled: true, password_configured: true });
    if (String(input).endsWith("/new")) return Response.json({ id, callbackUrl: callback });
    if (init?.method === "POST") return Response.json({ id, callbackUrl: callback });
    return Response.json({ providers: [] });
  });
  const { container, root } = createDomView();
  try {
    await act(async () => root.render(<LoginSettingsTab request={request as typeof fetch} />));
    const add = Array.from(container.querySelectorAll("button")).find(button => button.textContent?.includes("제공자 추가"));
    await act(async () => { add!.click(); await Promise.resolve(); });
    expect(document.querySelector('[data-testid="oidc-callback-url"]')?.textContent).toBe(callback);
    const inputs = Array.from(document.querySelectorAll<HTMLInputElement>('#oidc-provider-form input:not([readonly])'));
    const values = ["Example", "https://issuer.example", "client", "secret", "https://login.example"];
    for (const [index, input] of inputs.entries()) {
      const value = values[index]!;
      await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
    }
    expect(document.querySelector('[data-testid="oidc-callback-url"]')?.textContent).toBe(callback.replace("soul.example", "login.example"));
    await act(async () => document.querySelector<HTMLFormElement>("#oidc-provider-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    const sent = JSON.parse(String(request.mock.calls.find(([, init]) => init?.method === "POST")?.[1]?.body));
    expect(sent.id).toBe(id);
    expect(sent.callbackOrigin).toBe("https://login.example");
  } finally { await act(async () => root.unmount()); container.remove(); }
});

it("offers retry instead of an empty list when provider loading fails", async () => {
  let fail = true;
  const request = (async (input: RequestInfo | URL) => String(input).endsWith("/password-login") ? Response.json({ password_login_enabled: true, password_configured: true }) : fail ? new Response(null, { status: 500 }) : Response.json({ providers: [] })) as typeof fetch;
  const { container, root } = createDomView();
  try {
    await act(async () => root.render(<LoginSettingsTab request={request} />));
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.textContent).not.toContain("등록된 제공자가 없습니다.");
    fail = false;
    const retry = Array.from(container.querySelectorAll("button")).find(button => button.textContent?.includes("다시 시도"));
    await act(async () => { retry!.click(); await Promise.resolve(); });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain("등록된 제공자가 없습니다.");
  } finally { await act(async () => root.unmount()); container.remove(); }
});

it("keeps password login on and displays the refusal when no external login exists", async () => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  const request = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith("/password-login")) return init?.method === "PUT" ? new Response(null, { status: 409 }) : Response.json({ password_login_enabled: true, password_configured: true });
    return Response.json({ providers: [] });
  }) as typeof fetch;
  const { container, root } = createDomView();
  try {
    await act(async () => root.render(<LoginSettingsTab request={request} />));
    const toggle = container.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await act(async () => { toggle.click(); await Promise.resolve(); });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(container.textContent).toContain("외부 로그인으로 로그인해 주세요");
  } finally { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); }
});

it("lets a non-admin change their email and see linkable providers", async () => {
  const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PATCH") return Response.json({ email: "new@example.com" });
    expect(String(input)).toBe("/api/auth/config");
    return Response.json({ oidcProviders: [{ id: "example", name: "Example SSO" }] });
  });
  const refresh = vi.fn(async () => {});
  const { container, root } = createDomView();
  try {
    await act(async () => root.render(<LoginSettingsTab request={request as typeof fetch} userEmail="owner@local" isAdmin={false} onEmailChanged={refresh} />));
    expect(container.textContent).toContain("Example SSO");
    expect(container.textContent).not.toContain("제공자 추가");
    const input = container.querySelector<HTMLInputElement>('input[type="email"]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "new@example.com"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(request.mock.calls.find(([, init]) => init?.method === "PATCH")?.[0]).toBe("/api/auth/me/email");
    expect(refresh).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="status"]')).not.toBeNull();
  } finally { await act(async () => root.unmount()); container.remove(); }
});

it("explains when the requested email is not verified by a linked login", async () => {
  const request = (async (_input: RequestInfo | URL, init?: RequestInit) => init?.method === "PATCH"
    ? new Response(null, { status: 422 }) : Response.json({ oidcProviders: [] })) as typeof fetch;
  const { container, root } = createDomView();
  try {
    await act(async () => root.render(<LoginSettingsTab request={request} userEmail="owner@local" isAdmin={false} />));
    await act(async () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("연결된 로그인에서 인증한 이메일을 사용하세요.");
  } finally { await act(async () => root.unmount()); container.remove(); }
});

it.each([[true,true],[true,false],[false,true]])("legacy notice follows admin=%s and switch=%s", async (admin, legacy) => {
  const { container, root } = createDomView();
  const request = async () => Response.json({legacyServiceAccess:legacy,password_configured:true,password_login_enabled:false,providers:[]});
  try {
    await act(async () => root.render(<LoginSettingsTab request={request} isAdmin={admin} />));
    expect(container.textContent?.includes("LEGACY_SERVICE_ACCESS")).toBe(admin && legacy);
  } finally { await act(async () => root.unmount()); container.remove(); }
});

it("keeps web client administration and one-time secrets in the Admin section", async () => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  const { container, root } = createDomView();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  const client = { id: "1", client_id: "hub", name: "Hub", redirect_uris: ["https://hub.test"], enabled: true, first_party: false, token_endpoint_auth_method: "client_secret_basic" };
  const changes: string[] = [];
  const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (!path.includes("oidc-clients")) return Response.json({ providers: [], oidcProviders: [], password_login_enabled: true, password_configured: true });
    if (!init?.method) return Response.json({ clients: changes.length && !changes.includes("DELETE") ? [client] : [] });
    changes.push(init.method);
    if (init.method === "POST" && !path.endsWith("rotate-secret")) expect(JSON.parse(String(init.body)).first_party).toBe(false);
    if (init.method === "POST" && !path.endsWith("rotate-secret")) expect(JSON.parse(String(init.body)).allowAdminDirectory).toBe(true);
    if (init.method === "POST" && !path.endsWith("rotate-secret")) expect(JSON.parse(String(init.body)).allowAuditIngest).toBe(true);
    return Response.json({ client_id: "hub", client_secret: path.endsWith("rotate-secret") ? "second" : "first" });
  });
  const click = async (text: string) => act(async () => {
    Array.from((document.querySelector('[role="dialog"]') ?? document).querySelectorAll("button")).find(b => b.textContent === text)!.click();
  });
  const save = async () => act(async () => {
    document.querySelector("form#web-client")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  try {
    await act(async () => root.render(<LoginSettingsTab isAdmin={false} request={request as typeof fetch} />));
    expect(container.textContent).not.toContain("클라이언트 관리");
    await act(async () => root.render(<LoginSettingsTab key="admin" isAdmin request={request as typeof fetch} />));
    await click("클라이언트 관리");
    await click("클라이언트 추가");
    for (const [name,value] of [["name","Hub"],["redirect","https://hub.test"]]) {
      const input = document.querySelector('#web-client input[name="' + name + '"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    const directory = document.querySelectorAll<HTMLButtonElement>('#web-client [role="switch"]')[2]!;
    expect(directory.getAttribute("aria-checked")).toBe("false");
    await act(async () => directory.click());
    const audit = Array.from(document.querySelectorAll("#web-client label")).find(label => label.textContent === "감사 기록 수신 허용")!.querySelector<HTMLElement>('[role="switch"]')!;
    expect(audit.getAttribute("aria-checked")).toBe("false");
    await act(async () => audit.click());
    await save();
    expect(Array.from(document.querySelectorAll('[role="dialog"] code'), node => node.textContent)).toEqual(["hub", "first"]);
    await click("닫기");
    expect(document.querySelector('[role="dialog"] code')).toBeNull();
    await click("클라이언트 수정");
    await save();
    await click("비밀값 교체");
    expect(Array.from(document.querySelectorAll('[role="dialog"] code'), node => node.textContent)).toEqual(["hub", "second"]);
    await click("닫기");
    await click("삭제");
    expect(changes).toEqual(["POST","PATCH","POST","DELETE"]);
    expect(container.textContent).not.toContain("Hub");
  } finally { vi.unstubAllGlobals(); confirm.mockRestore(); await act(async () => root.unmount()); container.remove(); }
});

it("shows the member Slack ID and submits it independently of email", async () => {
  const request = vi.fn(async (_path: RequestInfo | URL, _init?: RequestInit) => Response.json({ providers: [] }));
  const { container, root } = createDomView();
  try {
    await act(async () => root.render(<LoginSettingsTab userEmail="qa@example.test" userSlackId="U123456" isAdmin={false} request={request} />));
    const input = container.querySelector<HTMLInputElement>("#account-slack")!;
    expect(input.value).toBe("U123456");
    await act(async () => input.form!.requestSubmit());
    expect(request).toHaveBeenCalledWith("/api/auth/me/slack-id", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ slackId: "U123456" }) }));
  } finally { await act(async () => root.unmount()); container.remove(); }
});
