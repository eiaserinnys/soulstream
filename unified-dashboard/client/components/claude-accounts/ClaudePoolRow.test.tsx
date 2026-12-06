/** @vitest-environment jsdom */

import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClaudeAccount, ClaudeAccountList, ClaudeAuthLoginFlow } from "../../../../packages/wire-schema/generated/typescript/index";
import type { ProviderQuotaSlots } from "@seosoyoung/soul-ui";
import { ClaudePoolRow } from "./ClaudePoolRow";

vi.mock("@seosoyoung/soul-ui", async () => {
  const React = await import("react");
  const usage = await import("../../../../packages/soul-ui/src/lib/usage-summary");
  return {
    ...usage,
    Button: ({ children, render, variant: _variant, size: _size, ...props }: Record<string, unknown> & { children?: unknown; render?: React.ReactElement }) => {
      if (render) return React.cloneElement(render, { ...props, children } as never);
      return React.createElement("button", { type: "button", ...props }, children as never);
    },
    DashboardIconCap: ({ children, label, ...props }: Record<string, unknown> & { children?: unknown; label: string }) =>
      React.createElement("button", { type: "button", "aria-label": label, ...props }, children as never),
    Input: (props: Record<string, unknown>) => React.createElement("input", props),
    Switch: ({ checked, onCheckedChange, ...props }: Record<string, unknown> & { checked: boolean; onCheckedChange: (checked: boolean) => void }) =>
      React.createElement("button", {
        type: "button",
        role: "switch",
        "aria-checked": checked,
        onClick: () => onCheckedChange(!checked),
        ...props,
      }),
  };
});

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const reset = "2030-01-01T00:00:00.000Z";
function account(id: string, priority: number | null, email = `${id}@example.test`): ClaudeAccount {
  return {
    id,
    email,
    plan: "Pro",
    enabled: true,
    priority,
    auth_state: "ok",
    source: "local",
    usage: {
      five_hour: { used_percent: (priority ?? 0) * 10, resets_at: reset },
      seven_day: { used_percent: (priority ?? 0) * 12, resets_at: reset },
      scoped: [{ key: "mike", label: "Mike", used_percent: (priority ?? 0) * 8, resets_at: reset }],
    },
    observed_at: null,
    blocked: null,
    active_sessions: 0,
  };
}

function list(
  accounts: ClaudeAccount[],
  poolOverrides: Partial<NonNullable<ClaudeAccountList["pool"]>> = {},
): ClaudeAccountList {
  return {
    mode: "pool",
    accounts,
    pool: {
      available_count: accounts.length,
      total_count: accounts.length,
      best_weekly_remaining_percent: 88,
      best_weekly_resets_at: reset,
      earliest_available_at: null,
      ...poolOverrides,
    },
    scoped_pools: {},
  };
}

function data(value: unknown): Response {
  return Response.json(value);
}

function flow(state: ClaudeAuthLoginFlow["state"], overrides: Partial<ClaudeAuthLoginFlow> = {}): ClaudeAuthLoginFlow {
  return {
    login_id: "login-a",
    account_id: null,
    state,
    auth_url: state === "url_ready" ? "https://example.invalid/auth" : null,
    expires_at: "2030-01-01T00:00:00.000Z",
    error: null,
    ...overrides,
  };
}

const SUMMARY_SLOTS: ProviderQuotaSlots = [
  { kind: "short", usedPercent: 30, resetAt: null, sevenDay: false },
  { kind: "weekly", usedPercent: 45, resetAt: null, sevenDay: true },
  { kind: "scoped", label: "Mike", usedPercent: 12, resetAt: null, sevenDay: true },
];

let host: HTMLDivElement;
let root: Root;
let client: QueryClient;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  vi.useRealTimers();
});

async function settle() {
  await act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
  });
  // act flush 중에 시작된 effect의 비동기 갱신을 한 번 더 흘려보낸다.
  await act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
  });
}

async function mount(
  initial: ClaudeAccountList,
  request: typeof fetch,
  strict = false,
  slots: ProviderQuotaSlots = SUMMARY_SLOTS,
) {
  const panel = <ClaudePoolRow nodeId="node-a" request={request} initialList={initial} slots={slots} />;
  await act(async () => root.render(strict
    ? <StrictMode><QueryClientProvider client={client}>{panel}</QueryClientProvider></StrictMode>
    : <QueryClientProvider client={client}>{panel}</QueryClientProvider>));
  await settle();
}

function accountIds(): string[] {
  return Array.from(host.querySelectorAll<HTMLElement>("[data-account-id]"), (row) => row.dataset.accountId ?? "");
}

function button(label: string, within: ParentNode = host): HTMLButtonElement {
  const found = Array.from(within.querySelectorAll<HTMLButtonElement>("button")).find((item) => item.getAttribute("aria-label") === label || item.textContent?.trim() === label);
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

function header(): HTMLElement {
  return host.querySelector<HTMLElement>('[data-testid="claude-pool-row-header"]')!;
}

async function expand() {
  await act(async () => header().dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await settle();
}

/** PATCH 를 순서대로 쌓고, 서버 목록을 실제처럼 priority 만 바꿔 돌려주는 가짜 요청. */
function patchTracker(initial: ClaudeAccountList) {
  let serverList = initial;
  const patches: Array<{ id: string; priority: number }> = [];
  const request = vi.fn<typeof fetch>(async (input, init) => {
    if (init?.method === "PATCH") {
      const accountId = String(input).split("/").at(-1)!;
      const patch = JSON.parse(String(init.body)) as { priority: number };
      patches.push({ id: accountId, priority: patch.priority });
      serverList = {
        ...serverList,
        accounts: serverList.accounts.map((item) => item.id === accountId ? { ...item, priority: patch.priority } : item),
      };
    }
    return data(serverList);
  });
  return { request: request as unknown as typeof fetch, patches, list: () => serverList };
}

describe("ClaudePoolRow", () => {
  it("shows the pool summary with the summary gauges while collapsed", async () => {
    const initial = list([account("first", 1), account("second", 2)]);
    await mount(initial, vi.fn(async () => data(initial)) as unknown as typeof fetch);

    expect(accountIds()).toEqual([]);
    expect(host.querySelector(".c724-pool-summary")?.textContent).toBe("2/2 가용");
    expect(host.textContent).toContain("계정 2");
    expect(host.querySelectorAll(".c724-quota-cell")).toHaveLength(3);
  });

  it("계정이 하나도 없으면 미설정과 연결을 보이고, 연결은 펼치지 않고 로그인 시트를 연다", async () => {
    const initial = list([], { available_count: 0, best_weekly_remaining_percent: null, best_weekly_resets_at: null });
    const requestMock = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input) === "/api/nodes/node-a/claude-auth/logins" && init?.method === "POST") return data(flow("url_ready"));
      return data(initial);
    });
    await mount(initial, requestMock as unknown as typeof fetch);

    expect(host.querySelector(".c724-meta-inline")?.textContent).toBe("미설정");
    expect(host.textContent).not.toContain("0/0 가용");

    await act(async () => button("연결").click());
    await settle();

    expect(requestMock).toHaveBeenCalledWith("/api/nodes/node-a/claude-auth/logins", expect.objectContaining({ method: "POST" }));
    expect(host.querySelector('[data-testid="claude-login-sheet"]')).not.toBeNull();
    expect(header().getAttribute("aria-expanded")).toBe("false");
  });

  it("계정이 있으면 미설정과 연결을 보이지 않는다", async () => {
    const initial = list([account("first", 1)]);
    await mount(initial, vi.fn(async () => data(initial)) as unknown as typeof fetch);

    expect(host.textContent).not.toContain("미설정");
    expect(() => button("연결")).toThrow("Missing button: 연결");
  });

  it("reveals the account list and the add button when the header is expanded", async () => {
    const initial = list([account("first", 1), account("second", 2)]);
    await mount(initial, vi.fn(async () => data(initial)) as unknown as typeof fetch);

    await expand();

    expect(accountIds()).toEqual(["first", "second"]);
    expect(host.textContent).toContain("계정 추가");
    expect(host.querySelectorAll(".c724-quota-cell")).toHaveLength(6);
    expect(host.querySelector(".c724-pool-account-item")).not.toBeNull();
  });

  it("keeps the expanded state when a switch inside an account row is toggled", async () => {
    const initial = list([account("first", 1), account("second", 2)]);
    const requestMock = vi.fn<typeof fetch>(async (input, init) => {
      if (init?.method === "PATCH") return data(list([account("first", 1), { ...account("second", 2), enabled: false }]));
      return data(initial);
    });
    await mount(initial, requestMock as unknown as typeof fetch);
    await expand();

    const second = host.querySelector('[data-account-id="second"]')!;
    await act(async () => button("second@example.test 사용", second).click());
    await settle();

    expect(accountIds()).toEqual(["first", "second"]);
    expect(host.textContent).toContain("계정 추가");
  });

  it("collapses the account list again through the collapse cap", async () => {
    const initial = list([account("first", 1)]);
    await mount(initial, vi.fn(async () => data(initial)) as unknown as typeof fetch);

    await expand();
    expect(accountIds()).toEqual(["first"]);

    await act(async () => button("계정 접기").click());
    await settle();

    expect(accountIds()).toEqual([]);
    expect(host.textContent).toContain("계정 1");
  });

  it("renders ranked rows with three horizontal quota cells and disabled boundary arrows", async () => {
    const second = account("second", 2);
    // 짧은 창은 시각으로, 일주일 넘는 창은 날짜로 해제 시각을 적으므로 가까운 시각을 쓴다.
    const soon = new Date(Date.now() + 2 * 60 * 60_000).toISOString();
    const initial = list([account("first", 1), {
      ...second,
      usage: { ...second.usage, five_hour: { used_percent: 100, resets_at: soon } },
    }]);
    await mount(initial, vi.fn(async () => data(initial)) as unknown as typeof fetch);
    await expand();

    expect(accountIds()).toEqual(["first", "second"]);
    expect(host.querySelectorAll(".c724-quota-cell")).toHaveLength(6);
    expect(button("우선순위 올리기", host.querySelector('[data-account-id="first"]')!).disabled).toBe(true);
    expect(button("우선순위 내리기", host.querySelector('[data-account-id="second"]')!).disabled).toBe(true);
    const releaseTime = new Intl.DateTimeFormat("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(soon));
    const fiveHourCell = host.querySelector('[data-account-id="second"] .c724-quota-cell')!;
    expect(fiveHourCell.querySelector(".c724-quota-pct")?.textContent).toBe("100%");
    expect(fiveHourCell.querySelector(".c724-quota-reset")?.textContent).toBe(`${releaseTime} 해제`);
    expect(host.textContent).toContain("2/2 가용");
  });

  it("shows the plain availability label for one account", async () => {
    const initial = list([account("only", 1)]);
    await mount(initial, vi.fn(async () => data(initial)) as unknown as typeof fetch);

    expect(host.querySelector(".c724-pool-summary")?.textContent).toBe("1/1 가용");
    expect(host.querySelector(".c724-pool-summary")?.textContent).not.toContain("주간");
  });

  it("shows the release time while part of the pool is blocked and drops it when expanded", async () => {
    const earliest = "2030-01-01T02:30:00.000Z";
    const initial = list([account("first", 1), account("second", 2)], {
      available_count: 1,
      earliest_available_at: earliest,
    });
    await mount(initial, vi.fn(async () => data(initial)) as unknown as typeof fetch);

    const releaseTime = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(earliest));
    expect(host.querySelector(".c724-pool-summary")?.textContent).toBe("1/2 가용");
    expect(header().querySelector(".c724-badge-warn")?.textContent).toBe(`${releaseTime} 해제`);

    await expand();
    expect(header().querySelector(".c724-badge-warn")).toBeNull();
  });

  it("shows the active session count of the pool accounts next to the availability label", async () => {
    const initial = list([
      { ...account("first", 1), active_sessions: 2 },
      { ...account("second", 2), active_sessions: 1 },
    ]);
    await mount(initial, vi.fn(async () => data(initial)) as unknown as typeof fetch);

    expect(header().querySelector(".c724-account-identity")?.textContent).toContain("세션 3");
  });

  it("drops the account count from the header once the list is expanded", async () => {
    const initial = list([account("first", 1), account("second", 2)]);
    await mount(initial, vi.fn(async () => data(initial)) as unknown as typeof fetch);
    expect(header().textContent).toContain("계정 2");

    await expand();
    expect(header().textContent).not.toContain("계정 2");
  });

  it("omits the quota grid when no quota slot is available", async () => {
    const initial = list([account("first", 1)]);
    await mount(initial, vi.fn(async () => data(initial)) as unknown as typeof fetch, false, [null, null, null]);

    expect(host.querySelector(".c724-quota-grid")).toBeNull();
  });

  it("turns the pool status dot amber while every enabled account is blocked", async () => {
    const initial = list([account("first", 1), account("second", 2)], {
      available_count: 0,
      earliest_available_at: reset,
    });
    await mount(initial, vi.fn(async () => data(initial)) as unknown as typeof fetch);

    expect(host.querySelector<HTMLElement>(".c724-status-dot")?.style.backgroundColor).toContain("amber-400");
  });

  it("hides priority arrows when only one account is enabled", async () => {
    const initial = list([account("enabled", 1), { ...account("disabled", 2), enabled: false }]);
    await mount(initial, vi.fn(async () => data(initial)) as unknown as typeof fetch);
    await expand();

    expect(host.querySelectorAll('button[aria-label^="우선순위"]')).toHaveLength(0);
  });

  it("optimistically moves priority and persists both changed account priorities", async () => {
    const initial = list([account("first", 1), account("second", 2), account("third", 3)]);
    let serverList = initial;
    const requestMock = vi.fn<typeof fetch>(async (input, init) => {
      if (init?.method === "PATCH") {
        const accountId = String(input).split("/").at(-1)!;
        const patch = JSON.parse(String(init.body)) as { priority: number };
        serverList = {
          ...serverList,
          accounts: serverList.accounts.map((item) => item.id === accountId ? { ...item, priority: patch.priority } : item),
        };
      }
      return data(serverList);
    });
    await mount(initial, requestMock as unknown as typeof fetch);
    await expand();

    await act(async () => button("우선순위 올리기", host.querySelector('[data-account-id="second"]')!).click());
    await settle();
    expect(accountIds()).toEqual(["second", "first", "third"]);
    expect(requestMock).toHaveBeenNthCalledWith(1, "/api/nodes/node-a/claude-auth/accounts/first", expect.objectContaining({
      method: "PATCH",
      body: JSON.stringify({ priority: 2 }),
    }));
    expect(requestMock).toHaveBeenNthCalledWith(2, "/api/nodes/node-a/claude-auth/accounts/second", expect.objectContaining({
      method: "PATCH",
      body: JSON.stringify({ priority: 1 }),
    }));
    expect(serverList.accounts.find((item) => item.id === "first")?.priority).toBe(2);
    expect(serverList.accounts.find((item) => item.id === "second")?.priority).toBe(1);
    expect(accountIds()).toEqual(["second", "first", "third"]);
  });

  it("새 계정처럼 우선순위가 모두 비어 있으면 이동 한 번에 화면 순서대로 1..N 을 저장한다", async () => {
    const initial = list([account("a", null), account("b", null), account("c", null), account("d", null)]);
    const tracker = patchTracker(initial);
    await mount(initial, tracker.request);
    await expand();
    expect(accountIds()).toEqual(["a", "b", "c", "d"]);

    await act(async () => button("우선순위 올리기", host.querySelector('[data-account-id="d"]')!).click());
    await settle();

    expect(accountIds()).toEqual(["a", "b", "d", "c"]);
    // 저장은 서버 목록 순서대로 보내고, 값은 화면 순서 기준 1..N 이다.
    expect(tracker.patches).toEqual([
      { id: "a", priority: 1 },
      { id: "b", priority: 2 },
      { id: "c", priority: 4 },
      { id: "d", priority: 3 },
    ]);
    expect(tracker.list().accounts.map((item) => [item.id, item.priority])).toEqual([
      ["a", 1],
      ["b", 2],
      ["c", 4],
      ["d", 3],
    ]);
    expect(client.getQueryData(["claude-auth-accounts", "node-a"])).toEqual(tracker.list());
  });

  it("값이 겹치거나 비어 있어도 누를 때마다 정확히 한 칸씩 움직인다", async () => {
    const initial = list([account("a", 3), account("b", 3), account("c", null)]);
    const tracker = patchTracker(initial);
    await mount(initial, tracker.request);
    await expand();
    expect(accountIds()).toEqual(["a", "b", "c"]);

    await act(async () => button("우선순위 올리기", host.querySelector('[data-account-id="c"]')!).click());
    await settle();
    expect(accountIds()).toEqual(["a", "c", "b"]);

    await act(async () => button("우선순위 올리기", host.querySelector('[data-account-id="c"]')!).click());
    await settle();
    expect(accountIds()).toEqual(["c", "a", "b"]);

    await act(async () => button("우선순위 내리기", host.querySelector('[data-account-id="c"]')!).click());
    await settle();
    expect(accountIds()).toEqual(["a", "c", "b"]);

    await act(async () => button("우선순위 내리기", host.querySelector('[data-account-id="c"]')!).click());
    await settle();
    expect(accountIds()).toEqual(["a", "b", "c"]);
  });

  it("올렸다가 내리면 처음 화면 순서로 돌아온다", async () => {
    const initial = list([account("a", null), account("b", 3), account("c", 3), account("d", null)]);
    const tracker = patchTracker(initial);
    await mount(initial, tracker.request);
    await expand();
    const before = accountIds();

    await act(async () => button("우선순위 올리기", host.querySelector('[data-account-id="d"]')!).click());
    await settle();
    expect(accountIds()).not.toEqual(before);

    await act(async () => button("우선순위 내리기", host.querySelector('[data-account-id="d"]')!).click());
    await settle();
    expect(accountIds()).toEqual(before);
  });

  it("비활성 계정은 활성 계정 뒤에 남고 화살표 이동은 활성 계정 사이에서만 일어난다", async () => {
    const initial = list([
      account("a", 5),
      account("b", 6),
      account("c", null),
      { ...account("d", 1), enabled: false },
    ]);
    const tracker = patchTracker(initial);
    await mount(initial, tracker.request);
    await expand();
    expect(accountIds()).toEqual(["a", "b", "c", "d"]);
    expect(button("우선순위 올리기", host.querySelector('[data-account-id="a"]')!).disabled).toBe(true);
    expect(button("우선순위 내리기", host.querySelector('[data-account-id="c"]')!).disabled).toBe(true);
    expect(host.querySelector('[data-account-id="d"] [aria-label="우선순위 올리기"]')).toBeNull();

    await act(async () => button("우선순위 올리기", host.querySelector('[data-account-id="c"]')!).click());
    await settle();

    expect(accountIds()).toEqual(["a", "c", "b", "d"]);
    expect(tracker.patches).toEqual([
      { id: "a", priority: 1 },
      { id: "b", priority: 3 },
      { id: "c", priority: 2 },
      { id: "d", priority: 4 },
    ]);
  });

  it("우선순위 저장이 실패하면 서버 목록을 다시 읽어 화면을 맞춘다", async () => {
    const initial = list([account("a", null), account("b", null), account("c", null)]);
    const reloaded = list([account("a", 4), account("b", 5), account("c", 6)]);
    const requestMock = vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.method === "PATCH") {
        return Response.json({ code: "save_failed", message: "저장에 실패했습니다." }, { status: 503 });
      }
      return data(reloaded);
    });
    await mount(initial, requestMock as unknown as typeof fetch);
    await expand();

    await act(async () => button("우선순위 올리기", host.querySelector('[data-account-id="c"]')!).click());
    await settle();

    expect(requestMock.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(1);
    expect(requestMock).toHaveBeenCalledWith("/api/nodes/node-a/claude-auth/accounts", expect.objectContaining({ method: "GET" }));
    expect(client.getQueryData(["claude-auth-accounts", "node-a"])).toEqual(reloaded);
    expect(accountIds()).toEqual(["a", "b", "c"]);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("저장에 실패했습니다.");
  });

  it("updates enabled state and confirms deletion inline, showing deferred removal", async () => {
    const initial = list([account("first", 1), account("second", 2)]);
    const refreshed: ClaudeAccountList = {
      ...initial,
      pool: {
        available_count: 1,
        total_count: 2,
        best_weekly_remaining_percent: 41,
        best_weekly_resets_at: reset,
        earliest_available_at: null,
      },
      scoped_pools: { mike: {
        available_count: 0,
        total_count: 2,
        best_weekly_remaining_percent: 12,
        best_weekly_resets_at: reset,
        earliest_available_at: reset,
      } },
    };
    const requestMock = vi.fn<typeof fetch>(async (input, init) => {
      if (init?.method === "PATCH") return data(list([account("first", 1), { ...account("second", 2), enabled: false }]));
      if (init?.method === "DELETE") return data({ deferred: true, accounts: initial.accounts, pool: { ...initial.pool!, total_count: 1 } });
      if (init?.method === "GET") return data(refreshed);
      return data(initial);
    });
    await mount(initial, requestMock as unknown as typeof fetch);
    await expand();

    const second = host.querySelector('[data-account-id="second"]')!;
    await act(async () => button("second@example.test 사용", second).click());
    await settle();
    expect(requestMock).toHaveBeenCalledWith("/api/nodes/node-a/claude-auth/accounts/second", expect.objectContaining({
      method: "PATCH",
      body: JSON.stringify({ enabled: false }),
    }));
    expect(second.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("false");

    await act(async () => button("계정 삭제", second).click());
    expect(host.querySelector('[data-testid="delete-confirm-second"]')?.textContent)
      .toContain("이 계정을 노드에서 삭제할까요?");
    const cancel = button("취소", host.querySelector('[data-testid="delete-confirm-second"]')!);
    cancel.focus();
    await act(async () => cancel.click());
    expect(document.activeElement).toBe(button("계정 삭제", second));
    await act(async () => button("계정 삭제", second).click());
    await act(async () => button("삭제", host.querySelector('[data-testid="delete-confirm-second"]')!).click());
    await settle();
    expect(host.textContent).toContain("삭제 예약됨 · 활성 세션 종료 후 제거");
    expect(accountIds()).toEqual(["first", "second"]);
    expect(requestMock).toHaveBeenCalledWith("/api/nodes/node-a/claude-auth/accounts", expect.objectContaining({ method: "GET" }));
    expect(client.getQueryData(["claude-auth-accounts", "node-a"])).toEqual(refreshed);
  });

  it("polls login states, prevents duplicate code submission, and refreshes the account list on done", async () => {
    vi.useFakeTimers();
    const initial = list([account("first", 1)]);
    const added = account("new-account", 2, "new@example.test");
    const requestMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(data(flow("requested")))
      .mockResolvedValueOnce(data(initial))
      .mockResolvedValueOnce(data(flow("url_ready")))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveCode = resolve; }))
      .mockResolvedValueOnce(data(flow("verifying")))
      .mockResolvedValueOnce(data(flow("done")))
      .mockResolvedValueOnce(data(list([account("first", 1), added])));
    let resolveCode!: (response: Response) => void;
    await mount(initial, requestMock as unknown as typeof fetch);
    await expand();

    await act(async () => button("계정 추가").click());
    await settle();
    expect(host.querySelector('[data-testid="claude-login-sheet"]')?.getAttribute("data-login-state")).toBe("requested");
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(host.querySelector('[data-testid="claude-login-sheet"]')?.getAttribute("data-login-state")).toBe("url_ready");

    const code = host.querySelector<HTMLInputElement>('input[aria-label="Claude 인증 코드"]')!;
    expect(host.querySelector(".c724-login-state-row")).toBeNull();
    expect(host.textContent).toContain("다른 계정은 시크릿 창이나 별도 브라우저 프로필에서 열어야 구분됩니다.");
    expect(host.textContent).not.toContain("코드 입력 대기");
    expect(host.textContent).not.toContain("인증 페이지에서 코드를 받은 뒤 붙여넣으세요.");
    expect(host.querySelector(".c724-login-open-link")?.getAttribute("class")).toContain("c724-login-open-link");
    expect(button("취소", host.querySelector('[data-testid="claude-login-sheet"]')!).textContent).toBe("취소");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(code, "synthetic-code#synthetic-state");
      code.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const confirm = button("확인");
    await act(async () => { confirm.click(); confirm.click(); });
    expect(requestMock).toHaveBeenCalledTimes(4);
    expect(String(requestMock.mock.calls[3]?.[0])).toBe("/api/nodes/node-a/claude-auth/logins/login-a/code");
    expect(JSON.parse(String(requestMock.mock.calls[3]?.[1]?.body))).toEqual({ code: "synthetic-code#synthetic-state" });

    await act(async () => resolveCode(data(flow("code_submitted"))));
    await settle();
    expect(code.value).toBe("");
    expect(code.disabled).toBe(true);
    expect(button("확인 중").disabled).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(host.querySelector('[data-testid="claude-login-sheet"]')?.getAttribute("data-login-state")).toBe("verifying");
    expect(code.disabled).toBe(true);
    expect(button("확인 중").disabled).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await settle();
    expect(host.querySelector('[data-testid="claude-login-sheet"]')).toBeNull();
    expect(accountIds()).toEqual(["first", "new-account"]);
    expect(host.querySelector('[data-account-id="new-account"]')?.getAttribute("data-highlighted")).toBe("true");
  });

  it("closes the sheet and highlights the account after relogin completes", async () => {
    vi.useFakeTimers();
    const initial = list([account("first", 1)]);
    const refreshed = list([{ ...account("first", 1), email: "updated@example.test" }]);
    const requestMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(data(flow("requested", { account_id: "first" })))
      .mockResolvedValueOnce(data(initial))
      .mockResolvedValueOnce(data(flow("done", { account_id: "first" })))
      .mockResolvedValueOnce(data(refreshed));
    await mount(initial, requestMock as unknown as typeof fetch);
    await expand();

    await act(async () => button("재로그인", host.querySelector('[data-account-id="first"]')!).click());
    await settle();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await settle();

    expect(host.querySelector('[data-testid="claude-login-sheet"]')).toBeNull();
    expect(host.querySelector('[data-account-id="first"]')?.getAttribute("data-highlighted")).toBe("true");
    expect(host.textContent).toContain("updated@example.test");
  });

  it("focuses the code input when the login sheet opens, and Escape returns focus to the opener", async () => {
    vi.useFakeTimers();
    const initial = list([account("first", 1)]);
    const requestMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(data(flow("requested")))
      .mockResolvedValueOnce(data(initial))
      .mockResolvedValueOnce(data(flow("url_ready")))
      .mockImplementation(() => Promise.resolve(data(flow("cancelled"))));
    await mount(initial, requestMock as unknown as typeof fetch);
    await expand();

    // 브라우저는 눌린 버튼에 초점을 준다. jsdom은 click으로 초점을 옮기지 않으므로 직접 준다.
    const opener = button("계정 추가");
    opener.focus();
    await act(async () => opener.click());
    await settle();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await settle();

    const code = host.querySelector<HTMLInputElement>('input[aria-label="Claude 인증 코드"]')!;
    expect(code).not.toBeNull();
    expect(document.activeElement).toBe(code);

    await act(async () => {
      code.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await settle();
    expect(host.querySelector('[data-testid="claude-login-sheet"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("retries login status polling after a transient request error", async () => {
    vi.useFakeTimers();
    const initial = list([account("first", 1)]);
    const requestMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(data(flow("requested")))
      .mockResolvedValueOnce(data(initial))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(data(flow("url_ready")));
    await mount(initial, requestMock as unknown as typeof fetch);
    await expand();

    await act(async () => button("계정 추가").click());
    await settle();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("offline");

    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(host.querySelector('[data-testid="claude-login-sheet"]')?.getAttribute("data-login-state")).toBe("url_ready");
    expect(requestMock).toHaveBeenCalledTimes(4);
  });

  it("shows human-readable duplicate-account errors and highlights the existing row", async () => {
    const initial = list([account("first", 1), account("existing", 2)]);
    const requestMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(data(flow("url_ready")))
      .mockResolvedValueOnce(data(initial))
      .mockResolvedValueOnce(Response.json({ code: "account_exists", message: "duplicate", existing_account_id: "existing" }, { status: 409 }));
    await mount(initial, requestMock as unknown as typeof fetch);
    await expand();

    await act(async () => button("계정 추가").click());
    await settle();
    const code = host.querySelector<HTMLInputElement>('input[aria-label="Claude 인증 코드"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(code, "synthetic-code#synthetic-state");
      code.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("확인").click());
    await settle();

    expect(host.textContent).toContain("이미 등록된 계정입니다.");
    expect(host.querySelector('[data-account-id="existing"]')?.getAttribute("data-highlighted")).toBe("true");
  });

  it("shows failed identity mismatch as a readable message and highlights its existing account", async () => {
    const initial = list([account("first", 1), account("existing", 2)]);
    const requestMock = vi.fn<typeof fetch>().mockResolvedValueOnce(data(flow("failed", {
      error: { code: "account_identity_mismatch", message: "identity mismatch", existing_account_id: "existing" },
    })));
    await mount(initial, requestMock as unknown as typeof fetch);
    await expand();

    await act(async () => button("재로그인", host.querySelector('[data-account-id="first"]')!).click());
    await settle();

    expect(host.querySelector('[data-testid="claude-login-sheet"]')?.getAttribute("data-login-state")).toBe("failed");
    expect(host.textContent).toContain("인증한 계정이 기존 계정과 다릅니다. 기존 계정을 유지했습니다.");
    expect(host.querySelector('[data-account-id="existing"]')?.getAttribute("data-highlighted")).toBe("true");
  });

  it("cancels an active login through the login DELETE route", async () => {
    const initial = list([account("first", 1)]);
    const requestMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(data(flow("url_ready")))
      .mockResolvedValueOnce(data(initial))
      .mockResolvedValueOnce(data(flow("cancelled")));
    await mount(initial, requestMock as unknown as typeof fetch);
    await expand();

    await act(async () => button("계정 추가").click());
    await settle();
    await act(async () => button("취소").click());
    await settle();

    expect(requestMock).toHaveBeenLastCalledWith("/api/nodes/node-a/claude-auth/logins/login-a", expect.objectContaining({ method: "DELETE" }));
    expect(host.querySelector('[data-testid="claude-login-sheet"]')).toBeNull();
  });

  it("cancels a pending login when its parent unmounts without cancelling StrictMode effect replay", async () => {
    const initial = list([account("first", 1)]);
    const requestMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(data(flow("url_ready")))
      .mockResolvedValueOnce(data(initial))
      .mockResolvedValueOnce(data(flow("cancelled")));
    await mount(initial, requestMock as unknown as typeof fetch, true);
    await expand();

    await act(async () => button("계정 추가").click());
    await settle();
    expect(host.querySelector('[data-login-state="url_ready"]')).not.toBeNull();
    expect(requestMock.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(0);

    await act(async () => root.render(<StrictMode><QueryClientProvider client={client}><div /></QueryClientProvider></StrictMode>));
    await settle();

    expect(requestMock).toHaveBeenLastCalledWith("/api/nodes/node-a/claude-auth/logins/login-a", expect.objectContaining({ method: "DELETE" }));
    expect(host.querySelector('[data-testid="claude-login-sheet"]')).toBeNull();
  });

  it("로그인 중인 계정에 남은 분과 새로 시도 단추를 보이고 만료 시각이 없으면 로그인 중만 보인다", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-13T09:00:00.000Z"));
    const withExpiry = {
      ...account("pending", 1),
      auth_state: "logging_in" as const,
      login_expires_at: new Date(Date.now() + 8 * 60_000).toISOString(),
    };
    const withoutExpiry = { ...account("stale", 2), auth_state: "logging_in" as const };
    await mount(list([withExpiry, withoutExpiry]), vi.fn<typeof fetch>() as unknown as typeof fetch);
    await expand();

    const pendingRow = host.querySelector<HTMLElement>('[data-account-id="pending"]')!;
    expect(pendingRow.textContent).toContain("로그인 중, 8분 남음");
    expect(button("새로 시도", pendingRow)).toBeTruthy();
    const staleRow = host.querySelector<HTMLElement>('[data-account-id="stale"]')!;
    expect(staleRow.textContent).toContain("로그인 중");
    expect(staleRow.textContent).not.toContain("분 남음");
    expect(button("새로 시도", staleRow)).toBeTruthy();
  });

  it("남은 시간은 화면을 연 채로 줄어들고 0이 되면 계정 목록을 한 번 다시 받는다", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-13T09:00:00.000Z"));
    const loggingIn = {
      ...account("pending", 1),
      auth_state: "logging_in" as const,
      login_expires_at: new Date(Date.now() + 2 * 60_000).toISOString(),
    };
    const expired = list([{ ...account("pending", 1), auth_state: "needs_relogin" }]);
    const requestMock = vi.fn<typeof fetch>().mockResolvedValueOnce(data(expired));
    await mount(list([loggingIn]), requestMock as unknown as typeof fetch);
    await expand();
    expect(host.textContent).toContain("로그인 중, 2분 남음");

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(host.textContent).toContain("로그인 중, 1분 남음");

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    await settle();
    // react-query의 알림은 setTimeout(0)으로 예약되므로 가짜 타이머에서 한 번 더 돌린다.
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(String(requestMock.mock.calls[0]?.[0])).toBe("/api/nodes/node-a/claude-auth/accounts");
    expect(host.textContent).toContain("재로그인 필요");

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(requestMock).toHaveBeenCalledTimes(1);
  });

  it("새로 시도는 같은 계정으로 로그인을 시작하고 새 흐름 기준 남은 시간으로 목록을 갱신한다", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-13T09:00:00.000Z"));
    const initial = list([{
      ...account("first", 1),
      auth_state: "logging_in" as const,
      login_expires_at: new Date(Date.now() + 2 * 60_000).toISOString(),
    }]);
    const refreshed = list([{
      ...account("first", 1),
      auth_state: "logging_in" as const,
      login_expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    }]);
    const requestMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(data(flow("requested", { account_id: "first" })))
      .mockResolvedValueOnce(data(refreshed));
    await mount(initial, requestMock as unknown as typeof fetch);
    await expand();

    await act(async () => button("새로 시도", host.querySelector('[data-account-id="first"]')!).click());
    await settle();

    expect(String(requestMock.mock.calls[0]?.[0])).toBe("/api/nodes/node-a/claude-auth/logins");
    expect(JSON.parse(String(requestMock.mock.calls[0]?.[1]?.body))).toEqual({ account_id: "first" });
    expect(String(requestMock.mock.calls[1]?.[0])).toBe("/api/nodes/node-a/claude-auth/accounts");
    expect(host.textContent).toContain("로그인 중, 10분 남음");
  });

  it("패널을 열어 둔 뒤 시작한 로그인의 남은 시간은 받은 목록 시점의 지금 시각으로 계산한다", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-13T09:00:00.000Z"));
    const initial = list([account("first", 1)]);
    const requestMock = vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      if (path === "/api/nodes/node-a/claude-auth/logins" && method === "POST") {
        return data(flow("requested", { account_id: "first" }));
      }
      if (path === "/api/nodes/node-a/claude-auth/accounts") {
        return data(list([{
          ...account("first", 1),
          auth_state: "logging_in",
          login_expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
        }]));
      }
      return data(initial);
    });
    await mount(initial, requestMock as unknown as typeof fetch);
    await expand();

    // 패널을 5분 열어 둔 사이 nowMs 는 마운트 시각에 머문다.
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000); });
    await act(async () => button("재로그인", host.querySelector('[data-account-id="first"]')!).click());
    await settle();

    expect(host.textContent).toContain("로그인 중, 10분 남음");
  });


async function mountCentral(initial: ClaudeAccountList, request: typeof fetch) {
  const panel = <ClaudePoolRow central request={request} initialList={initial} slots={[null, null, null]} />;
  await act(async () => root.render(<QueryClientProvider client={client}>{panel}</QueryClientProvider>));
  await settle();
}

describe("ClaudePoolRow central target", () => {
  it("sends account changes to the central API and never sends a null priority", async () => {
    const initial = list([account("a", null), account("b", null), account("c", null)]);
    let serverList = initial;
    const patches: Array<{ path: string; body: { enabled?: boolean; priority?: number } }> = [];
    const requestMock = vi.fn<typeof fetch>(async (input, init) => {
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as { enabled?: boolean; priority?: number };
        patches.push({ path: String(input), body });
        const accountId = String(input).split("/").at(-1)!;
        serverList = {
          ...serverList,
          accounts: serverList.accounts.map((item) => item.id === accountId ? { ...item, ...body } : item),
        };
        return data(serverList);
      }
      return data(serverList);
    });
    await mountCentral(initial, requestMock as unknown as typeof fetch);
    await expand();

    const first = host.querySelector('[data-account-id="a"]')!;
    await act(async () => button("a@example.test 사용", first).click());
    await settle();
    await act(async () => button("우선순위 올리기", host.querySelector('[data-account-id="c"]')!).click());
    await settle();

    expect(patches.length).toBeGreaterThan(0);
    expect(patches.every((entry) => entry.path.startsWith("/api/claude-auth/central/accounts/"))).toBe(true);
    expect(patches.every((entry) => entry.body.priority === undefined || typeof entry.body.priority === "number")).toBe(true);
    expect(patches.some((entry) => entry.body.enabled === false)).toBe(true);
  });

  it("deletes a central account immediately, reloads the central list, and reports it without deferred wording", async () => {
    const initial = list([account("a", 1), account("b", 2)]);
    const refreshed = list([account("b", 2)]);
    const requestMock = vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input);
      if (path === "/api/claude-auth/central/accounts" && (init?.method ?? "GET") === "GET") return data(refreshed);
      if (init?.method === "DELETE") return data({ success: true });
      return data(initial);
    });
    await mountCentral(initial, requestMock as unknown as typeof fetch);
    await expand();

    await act(async () => button("계정 삭제", host.querySelector('[data-account-id="a"]')!).click());
    await act(async () => button("삭제", host.querySelector('[data-testid="delete-confirm-a"]')!).click());
    await settle();

    expect(requestMock).toHaveBeenCalledWith("/api/claude-auth/central/accounts/a", expect.objectContaining({ method: "DELETE" }));
    expect(requestMock).toHaveBeenCalledWith("/api/claude-auth/central/accounts", expect.objectContaining({ method: "GET" }));
    expect(host.textContent).toContain("계정 삭제됨");
    expect(host.textContent).not.toContain("삭제 예약됨");
    expect(accountIds()).toEqual(["b"]);
  });

  it("asks to delete a central account from the central pool, not from a node", async () => {
    const initial = list([account("a", 1)]);
    const requestMock = vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.method === "DELETE") return data({ success: true });
      return data(initial);
    });
    await mountCentral(initial, requestMock as unknown as typeof fetch);
    await expand();

    await act(async () => button("계정 삭제", host.querySelector('[data-account-id="a"]')!).click());
    const confirm = host.querySelector('[data-testid="delete-confirm-a"]')!;
    expect(confirm.textContent).toContain("이 계정을 중앙 풀에서 삭제할까요?");
    expect(confirm.textContent).not.toContain("노드에서");
  });

  it("starts and completes a central login, then invalidates the node account queries", async () => {
    const initial = list([account("a", 1)]);
    const added = account("new", 2, "new@example.test");
    const refreshed = list([account("a", 1), added]);
    let loginFlow: ClaudeAuthLoginFlow | null = null;
    let listState = initial;
    const requestMock = vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      if (path === "/api/claude-auth/central/logins" && method === "POST") {
        loginFlow = flow("url_ready");
        return data(loginFlow);
      }
      if (path === "/api/claude-auth/central/logins/login-a/code" && method === "POST") {
        loginFlow = flow("done");
        listState = refreshed;
        return data(loginFlow);
      }
      if (path === "/api/claude-auth/central/accounts") return data(listState);
      return data(initial);
    });
    client.setQueryData(["claude-auth-accounts", "node-a"], initial);
    await mountCentral(initial, requestMock as unknown as typeof fetch);
    await expand();

    await act(async () => button("계정 추가").click());
    await settle();
    expect(requestMock).toHaveBeenCalledWith("/api/claude-auth/central/logins", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({}),
    }));
    expect(host.querySelector('[data-testid="claude-login-sheet"]')?.getAttribute("data-login-state")).toBe("url_ready");

    const code = host.querySelector<HTMLInputElement>('input[aria-label="Claude 인증 코드"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(code, "central-code#state");
      code.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("확인").click());
    await settle();

    expect(requestMock).toHaveBeenCalledWith("/api/claude-auth/central/logins/login-a/code", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ code: "central-code#state" }),
    }));
    expect(host.querySelector('[data-testid="claude-login-sheet"]')).toBeNull();
    expect(accountIds()).toEqual(["a", "new"]);
    expect(client.getQueryState(["claude-auth-accounts", "node-a"])?.isInvalidated).toBe(true);
  });

  it("does not draw the central receive row in the central target", async () => {
    const initial = list([account("a", 1)]);
    const panel = <ClaudePoolRow central request={vi.fn(async () => data(initial)) as unknown as typeof fetch}
      initialList={initial} slots={[null, null, null]}
      centralReceiveRow={<div data-testid="receive-row" />} />;
    await act(async () => root.render(<QueryClientProvider client={client}>{panel}</QueryClientProvider>));
    await settle();
    await expand();

    expect(host.querySelector('[data-testid="receive-row"]')).toBeNull();
  });
});

describe("ClaudePoolRow node target with central accounts", () => {
  const nodeList = (): ClaudeAccountList => list([
    account("local-a", 1),
    account("local-b", 2),
    {
      ...account("central-a", 1),
      source: "central",
    },
  ], { available_count: 2, total_count: 3 });

  const received = (id: string, email: string): ClaudeAccount => ({ ...account(id, 1, email), source: "central" });
  const ACTION_LABELS = ["계정 사용", "재로그인", "계정 삭제", "우선순위 올리기", "우선순위 내리기"];
  const hasControl = (row: Element): boolean =>
    row.querySelector('[role="switch"], .c724-account-actions') !== null
    || Array.from(row.querySelectorAll("button")).some((item) => ACTION_LABELS.some((label) => item.getAttribute("aria-label")?.startsWith(label)));

  it("counts ranks and enabled accounts from local accounts only and keeps received rows without controls", async () => {
    const initial = nodeList();
    await mount(initial, vi.fn(async () => data(initial)) as unknown as typeof fetch);
    expect(header().textContent).toContain("계정 3");

    await expand();
    expect(accountIds()).toEqual(["local-a", "local-b", "central-a"]);
    // 로컬 계정 둘만으로 순위 화살표를 그린다. 받은 계정은 순위 계산에 들지 않는다.
    expect(button("우선순위 내리기", host.querySelector('[data-account-id="local-b"]')!).disabled).toBe(true);
    expect(hasControl(host.querySelector('[data-account-id="central-a"]')!)).toBe(false);
  });

  it("shows received central accounts under a 중앙 풀 label with usage bars and no controls when the node has no local account", async () => {
    const initial = list([
      received("c-1", "studio-alpha@example.test"),
      received("c-2", "studio-bravo@example.test"),
      received("c-3", "studio-charlie@example.test"),
    ], { available_count: 3, total_count: 3 });
    await mount(initial, vi.fn(async () => data(initial)) as unknown as typeof fetch);
    await expand();

    expect(host.querySelector(".c724-pool-group-label")?.textContent).toBe("중앙 풀");
    expect(host.querySelectorAll(".c724-account-list")).toHaveLength(1);
    for (const email of ["studio-alpha@example.test", "studio-bravo@example.test", "studio-charlie@example.test"]) {
      expect(host.textContent).toContain(email);
    }
    expect(accountIds()).toEqual(["c-1", "c-2", "c-3"]);
    for (const row of Array.from(host.querySelectorAll('[data-account-id]'))) {
      expect(row.querySelector(".c724-quota-cell")).not.toBeNull();
      expect(hasControl(row)).toBe(false);
    }
  });

  it("keeps local row controls and gives received rows none when local and received accounts mix", async () => {
    const initial = list([
      account("local-a", 1),
      received("c-1", "studio-alpha@example.test"),
      received("c-2", "studio-bravo@example.test"),
    ], { available_count: 3, total_count: 3 });
    await mount(initial, vi.fn(async () => data(initial)) as unknown as typeof fetch);
    await expand();

    const localRow = host.querySelector('[data-account-id="local-a"]')!;
    expect(localRow.querySelector('[role="switch"]')).not.toBeNull();
    expect(button("재로그인", localRow)).toBeDefined();
    expect(button("계정 삭제", localRow)).toBeDefined();
    expect(host.querySelectorAll(".c724-account-list")).toHaveLength(2);
    for (const id of ["c-1", "c-2"]) expect(hasControl(host.querySelector(`[data-account-id="${id}"]`)!)).toBe(false);
  });

  it("counts received central accounts in the collapsed header", async () => {
    const initial = list([
      received("c-1", "studio-alpha@example.test"),
      received("c-2", "studio-bravo@example.test"),
      received("c-3", "studio-charlie@example.test"),
    ], { available_count: 3, total_count: 3 });
    await mount(initial, vi.fn(async () => data(initial)) as unknown as typeof fetch);

    expect(header().textContent).toContain("3/3 가용");
    expect(header().textContent).toContain("계정 3");
  });

  it("draws no 중앙 풀 label when the node receives no central account", async () => {
    const initial = list([account("local-a", 1), account("local-b", 2)]);
    await mount(initial, vi.fn(async () => data(initial)) as unknown as typeof fetch);
    await expand();

    expect(host.querySelector(".c724-pool-group-label")).toBeNull();
    expect(host.textContent).not.toContain("중앙 풀");
  });

  it("passes local-only priorities when moving a node account", async () => {
    const initial = list([
      account("local-a", 5),
      { ...account("central-a", 6), source: "central" },
      account("local-b", 4),
    ]);
    const patched: Array<{ id: string; priority: number }> = [];
    const requestMock = vi.fn<typeof fetch>(async (input, init) => {
      if (init?.method === "PATCH") {
        const id = String(input).split("/").at(-1)!;
        const body = JSON.parse(String(init.body)) as { priority: number };
        patched.push({ id, priority: body.priority });
        return data(initial);
      }
      return data(initial);
    });
    await mount(initial, requestMock as unknown as typeof fetch);
    await expand();
    expect(accountIds()).toEqual(["local-b", "local-a", "central-a"]);

    await act(async () => button("우선순위 내리기", host.querySelector('[data-account-id="local-b"]')!).click());
    await settle();

    expect(patched.length).toBeGreaterThan(0);
    expect(patched.every((entry) => entry.id.startsWith("local-"))).toBe(true);
  });

  it("draws the injected central receive row at the top of the expanded body", async () => {
    const initial = nodeList();
    const panel = <ClaudePoolRow nodeId="node-a" request={vi.fn(async () => data(initial)) as unknown as typeof fetch}
      initialList={initial} slots={[null, null, null]}
      centralReceiveRow={<div data-testid="receive-row" />} />;
    await act(async () => root.render(<QueryClientProvider client={client}>{panel}</QueryClientProvider>));
    await settle();
    await expand();

    const slot = host.querySelector('[data-testid="receive-row"]');
    const body = host.querySelector(".c724-pool-account-body")!;
    expect(slot).not.toBeNull();
    expect(body.firstElementChild).toBe(slot);
  });
});
});
