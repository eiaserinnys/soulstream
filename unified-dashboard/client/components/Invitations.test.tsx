/** @vitest-environment jsdom */
import { act } from "react";
import { afterAll, expect, it, vi } from "vitest";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";
import { Invitations } from "./Invitations";

enableReactAct();
vi.stubGlobal("PointerEvent", MouseEvent);
afterAll(() => vi.unstubAllGlobals());

async function enterEmail(host: HTMLElement) {
  const input = host.querySelector("input[type=email]")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, "a@example.org");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function fixture(available: unknown = true) {
  const view = createDomView();
  const host = view.container;
  const request = vi.fn(async (_path: RequestInfo | URL, init?: RequestInit) =>
    init
      ? Response.json({ token: "sample" })
      : Response.json({
          membersAvailable: available,
          invitations: [
            { id: "1", email: "one@example.org", members: true },
            { id: "2", email: "two@example.org", members: false },
          ],
        }),
  );
  const render = (refresh = 0, membersName?: string) =>
    view.render(<Invitations {...{ request, refresh, membersName }} />);
  await render();
  return {
    ...view,
    request,
    render,
    box: () => host.querySelector<HTMLElement>("[role=checkbox]"),
    send: () =>
      act(async () => {
        host
          .querySelector("form")!
          .dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          );
      }),
    posts: () =>
      request.mock.calls.flatMap(([, init]) =>
        init ? [JSON.parse(String(init.body))] : [],
      ),
  };
}

it("starts unchecked and resets after one grant", async () => {
  const v = await fixture();
  try {
    expect(v.box()?.getAttribute("aria-checked")).toBe("false");
    expect(v.container.querySelectorAll("[role=checkbox]")).toHaveLength(1);
    expect(v.container.textContent).not.toContain("Admin");
    await enterEmail(v.container);
    await act(async () => v.box()!.click());
    await v.send();
    expect(v.box()?.getAttribute("aria-checked")).toBe("false");
    await enterEmail(v.container);
    await v.send();
    expect(v.posts()).toEqual([
      { email: "a@example.org", members: true },
      { email: "a@example.org" },
    ]);
  } finally {
    await v.dispose();
  }
});

it("keeps failed input and refreshes after conflict without resending", async () => {
  const v = await fixture();
  try {
    await enterEmail(v.container);
    await act(async () => v.box()!.click());
    v.request.mockResolvedValueOnce(Response.json({}, { status: 500 }));
    await v.send();
    expect(v.box()?.getAttribute("aria-checked")).toBe("true");
    v.request
      .mockResolvedValueOnce(
        Response.json({ code: "MEMBERS_UNAVAILABLE" }, { status: 409 }),
      )
      .mockResolvedValueOnce(Response.json({ membersAvailable: false }));
    await v.send();
    expect(v.posts()).toEqual(
      Array(2).fill({ email: "a@example.org", members: true }),
    );
    expect(v.box()).toBeNull();
    expect(v.container.querySelector("[role=alert]")?.textContent).toContain(
      "초대를 만들지 않았습니다",
    );
    await v.render(1);
    expect(v.box()?.getAttribute("aria-checked")).toBe("false");
  } finally {
    await v.dispose();
  }
});

it.each([false, "true", null])(
  "allows plain invites with availability %s",
  async (value) => {
    const v = await fixture(value);
    try {
      expect(v.box()).toBeNull();
      await enterEmail(v.container);
      await v.send();
      expect(v.posts()).toEqual([{ email: "a@example.org" }]);
    } finally {
      await v.dispose();
    }
  },
);

it("labels only granted invitations with the current name", async () => {
  const v = await fixture();
  try {
    expect(v.box()?.parentElement?.textContent).toContain("Members");
    await v.render(0, "Readers");
    const rows = v.container.querySelectorAll("section > div");
    expect(rows[0].textContent).toContain("Readers");
    expect(rows[1].textContent).not.toContain("Readers");
    expect(v.box()?.parentElement?.textContent).toContain("Readers");
  } finally {
    await v.dispose();
  }
});

it("allows plain submission while loading or after a failed read", async () => {
  const view = createDomView();
  const request = vi.fn(async (_path: RequestInfo | URL, init?: RequestInit) =>
    init ? Response.json({ token: "ok" }) : Response.json({}, { status: 500 }),
  );
  request.mockImplementationOnce(() => new Promise<Response>(() => {}));
  try {
    await view.render(<Invitations request={request} />);
    for (let i = 0; i < 2; i++) {
      expect(view.container.querySelector("[role=checkbox]")).toBeNull();
      expect(
        view.container
          .querySelector("button[type=submit]")
          ?.hasAttribute("disabled"),
      ).toBe(false);
      await enterEmail(view.container);
      await act(async () => {
        view.container
          .querySelector("form")!
          .dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          );
      });
    }
    expect(
      request.mock.calls
        .filter(([, init]) => init)
        .map(([, init]) => init?.body),
    ).toEqual(Array(2).fill('{"email":"a@example.org"}'));
  } finally {
    await view.dispose();
  }
});

vi.mock("@seosoyoung/soul-ui", async (original) => ({
  ...(await original<typeof import("@seosoyoung/soul-ui")>()),
  useAuth: () => ({
    isLoading: false,
    authEnabled: true,
    isAuthenticated: true,
    user: { email: "admin@example.org", isAdmin: true },
  }),
}));

it("clears only the grant on All settings → Users in the narrow modal", async () => {
  const { ConfigModal } = await import("./ConfigModal");
  const view = createDomView();
  const posts: unknown[] = [];
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media.includes("max-width"),
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
  const request: typeof fetch = async (path, init) => {
    if (String(path).endsWith("/multi-user"))
      return Response.json({ enabled: true, version: 1, people: [] });
    if (String(path).endsWith("/invitations")) {
      if (init?.method === "POST") {
        posts.push(JSON.parse(String(init.body)));
        return Response.json({ token: "sample" });
      }
      return Response.json({ membersAvailable: true, invitations: [] });
    }
    return Response.json({ users: [], roles: [], categories: [] });
  };
  vi.stubGlobal("fetch", request);
  const box = () =>
    document.querySelector<HTMLElement>("form [role=checkbox]")!;
  const users = () =>
    act(async () => {
      const tabs = document.querySelectorAll<HTMLButtonElement>(
        "[data-testid=config-category-nav] button",
      );
      [...tabs].find((tab) => tab.textContent === "사용자")!.click();
    });
  try {
    await view.render(<ConfigModal open onOpenChange={vi.fn()} />);
    await users();
    await enterEmail(document.body);
    await act(async () => {
      const role = document.querySelector<HTMLInputElement>(
        'input[placeholder="역할 이름"]',
      )!;
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(role, "Draft");
      role.dispatchEvent(new Event("input", { bubbles: true }));
      box().click();
    });
    expect(box().getAttribute("aria-checked")).toBe("true");
    await act(async () =>
      document.querySelector<HTMLButtonElement>(".config-back")!.click(),
    );
    expect(
      document
        .querySelector(".config-layout")
        ?.getAttribute("data-mobile-index"),
    ).toBe("true");
    await users();
    expect(box().getAttribute("aria-checked")).toBe("false");
    expect(
      document.querySelector<HTMLInputElement>(
        'input[placeholder="역할 이름"]',
      )!.value,
    ).toBe("Draft");
    const email = document.querySelector<HTMLInputElement>(
      "form input[type=email]",
    )!;
    expect(email.value).toBe("a@example.org");
    await act(async () => email.form!.requestSubmit());
    expect(posts).toEqual([{ email: "a@example.org" }]);
  } finally {
    await view.dispose();
    vi.unstubAllGlobals();
  }
}, 30000);
