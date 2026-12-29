/** @vitest-environment happy-dom */

import { act, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClaudeAccount, ClaudeAccountList } from "../../../packages/wire-schema/generated/typescript/index";

vi.mock("@seosoyoung/soul-ui", async () => {
  const usage = await import("../../../packages/soul-ui/src/lib/usage-summary");
  return {
    ...usage,
    cn: (...values: Array<string | false | null | undefined>) => values.filter(Boolean).join(" "),
    Button: ({ children, render: _render, variant: _variant, size: _size, ...props }: Record<string, unknown> & { children?: ReactNode }) =>
      <button type="button" {...props}>{children}</button>,
    DashboardIconCap: ({ children, label, ...props }: Record<string, unknown> & { children?: ReactNode; label: string }) =>
      <button type="button" aria-label={label} {...props}>{children}</button>,
    Switch: ({ checked, onCheckedChange, ...props }: Record<string, unknown> & { checked: boolean; onCheckedChange: (checked: boolean) => void }) =>
      <button type="button" role="switch" aria-checked={checked} onClick={() => onCheckedChange(!checked)} {...props} />,
    Input: (props: Record<string, unknown>) => <input {...props} />,
  };
});

vi.mock("./NodeProvidersPanel", () => ({
  PendingClaudeRow: () => <div data-testid="pending-row" />,
}));

import type { ClaudeAccount as AccountWithAccess, SetupAccess } from "../lib/claude-auth-api";
import { CENTRAL_ACCOUNTS_QUERY_KEY, NodePanelCentralCard } from "./NodePanelCentralCard";
import { createDomView, enableReactAct, settleTicks, type DomView } from "../tests/dom_test_helpers";

enableReactAct();

const reset = "2030-01-01T00:00:00.000Z";

function account(id: string, priority: number): ClaudeAccount {
  return {
    id,
    email: `${id}@example.test`,
    plan: "Pro",
    enabled: true,
    priority,
    auth_state: "ok",
    source: "local",
    usage: {
      five_hour: { used_percent: 10, resets_at: reset },
      seven_day: { used_percent: 20, resets_at: reset },
      scoped: [{ key: "mike", label: "Mike", used_percent: 30, resets_at: reset }],
    },
    observed_at: null,
    blocked: null,
    active_sessions: 0,
  };
}

function list(accounts: AccountWithAccess[]): ClaudeAccountList {
  return {
    mode: "pool",
    accounts,
    pool: {
      available_count: accounts.length,
      total_count: accounts.length,
      best_weekly_remaining_percent: 80,
      best_weekly_resets_at: reset,
      earliest_available_at: null,
    },
    scoped_pools: {},
  };
}

function data(value: unknown): Response {
  return Response.json(value);
}

let view: DomView;
let host: HTMLDivElement;
let client: QueryClient;

beforeEach(() => {
  view = createDomView();
  host = view.container;
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});

afterEach(async () => {
  await view.dispose();
  client.clear();
});

const settle = () => settleTicks(10);

async function mount(request: typeof fetch, access?: SetupAccess) {
  await view.render(
    <QueryClientProvider client={client}>
      <NodePanelCentralCard access={access} request={request} />
    </QueryClientProvider>,
  );
  await settle();
}

const card = () => host.querySelector<HTMLElement>('[data-testid="claude-central-pool-card"]')!;
const head = () => host.querySelector<HTMLElement>('[data-testid="claude-central-pool-header"]')!;

async function expand() {
  await act(async () => head().dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await settle();
}

function accountIds(): string[] {
  return Array.from(host.querySelectorAll<HTMLElement>("[data-account-id]"), (row) => row.dataset.accountId ?? "");
}

describe("NodePanelCentralCard", () => {
  const viewer = { admin: false, email: "viewer@example.test", backends: [], canManage: false };

  it("omits the management-only central pool for a viewer without setup access", async () => {
    const request = vi.fn<typeof fetch>();
    await mount(request, viewer);
    expect(card()).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it("allows a granted central account to be managed while other accounts remain read-only", async () => {
    const initial = list([
      { ...account("granted", 1), can_manage: true, can_use: true },
      { ...account("other", 2), can_manage: false, can_use: true },
    ]);
    const request = vi.fn<typeof fetch>(async () => data(initial));
    await mount(request, { ...viewer, canManage: true });
    await expand();
    const pool = host.querySelector<HTMLElement>('[data-testid="claude-pool-row-header"]')!;
    await act(async () => pool.click());
    await settle();

    expect(pool.querySelector("button:not([aria-expanded])")).toBeNull();
    expect(host.querySelector('[data-account-id="other"] button')).toBeNull();
    const toggle = host.querySelector<HTMLButtonElement>('[data-account-id="granted"] [role="switch"]')!;
    await act(async () => toggle.click());
    await settle();
    expect(request).toHaveBeenCalledWith("/api/claude-auth/central/accounts/granted", expect.objectContaining({ method: "PATCH" }));
  });

  it("draws only the title while collapsed and does not read the central list", async () => {
    const request = vi.fn<typeof fetch>(async () => data(list([account("a", 1)])));
    await mount(request);

    expect(card().textContent).toContain("중앙 풀");
    expect(head().getAttribute("aria-expanded")).toBe("false");
    expect(request).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="claude-pool-row-header"]')).toBeNull();
  });

  it("opens from the keyboard toggle at the end of the header without double-toggling the row", async () => {
    const initial = list([account("a", 1)]);
    const request = vi.fn<typeof fetch>(async () => data(initial));
    await mount(request);

    const toggle = head().querySelector<HTMLButtonElement>('button[aria-label="펼치기"]')!;
    expect(toggle).not.toBeNull();
    expect(toggle.getAttribute("type")).toBe("button");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toBe("▼");
    toggle.focus();
    expect(document.activeElement).toBe(toggle);

    await act(async () => toggle.click());
    await settle();

    expect(head().getAttribute("aria-expanded")).toBe("true");
    const close = head().querySelector<HTMLButtonElement>('button[aria-label="접기"]')!;
    expect(close.getAttribute("aria-expanded")).toBe("true");
    expect(close.textContent).toBe("▲");
    expect(host.querySelector('[data-testid="claude-pool-row-header"]')).not.toBeNull();
  });

  it("reads the central list when opened and draws the same pool row as a node card", async () => {
    const initial = list([account("a", 1), account("b", 2)]);
    const request = vi.fn<typeof fetch>(async () => data(initial));
    await mount(request);

    await expand();

    expect(request).toHaveBeenCalledWith("/api/claude-auth/central/accounts", expect.objectContaining({ method: "GET" }));
    expect(client.getQueryData(CENTRAL_ACCOUNTS_QUERY_KEY)).toEqual(initial);
    expect(host.querySelector('[data-testid="claude-pool-row-header"]')?.textContent).toContain("2/2 가용");

    await act(async () => host.querySelector<HTMLElement>('[data-testid="claude-pool-row-header"]')!
      .dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await settle();
    expect(accountIds()).toEqual(["a", "b"]);
  });

  it("shows the shared pending row in place until the central list arrives", async () => {
    const request = vi.fn<typeof fetch>(() => new Promise<Response>(() => undefined));
    await mount(request);

    await expand();

    expect(host.querySelector('[data-testid="pending-row"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="claude-pool-row-header"]')).toBeNull();
  });

  it("shows the list failure in place and reads again through its retry button", async () => {
    const initial = list([account("a", 1)]);
    let fails = true;
    const request = vi.fn<typeof fetch>(async () => {
      if (fails) throw new Error("중앙 풀을 읽지 못했습니다");
      return data(initial);
    });
    await mount(request);

    await expand();
    expect(host.querySelector('[data-testid="claude-central-list-error"] [role="alert"]')?.textContent)
      .toBe("중앙 풀을 읽지 못했습니다");

    fails = false;
    const retry = Array.from(host.querySelectorAll<HTMLButtonElement>("button"))
      .find((item) => item.textContent?.trim() === "다시 시도")!;
    await act(async () => retry.click());
    await settle();

    expect(request).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[data-testid="claude-central-list-error"]')).toBeNull();
    expect(host.querySelector('[data-testid="claude-pool-row-header"]')?.textContent).toContain("1/1 가용");
  });
});
