/** @vitest-environment happy-dom */

import { act, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@seosoyoung/soul-ui", async () => {
  const usage = await import("../../../packages/soul-ui/src/lib/usage-summary");
  return {
    ...usage,
    Badge: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    cn: (...values: Array<string | false | null | undefined>) => values.filter(Boolean).join(" "),
    nodeIdToHue: () => 200,
    useTheme: () => ["dark", () => undefined],
    DashboardIconCap: ({ label, ...props }: { label?: string } & Record<string, unknown>) => (
      <button type="button" aria-label={label} {...props} />
    ),
  };
});

vi.mock("./NodeProvidersPanel", () => ({
  NodeProvidersPanel: (props: { node: { fetchedAt: string | null } | null; loading: boolean; access?: SetupAccess }) => (
    <div
      data-testid="providers"
      data-fetched-at={props.node?.fetchedAt ?? ""}
      data-loading={String(props.loading)}
      data-access={JSON.stringify(props.access)}
    />
  ),
  PendingClaudeRow: () => <div data-testid="pending-claude-row" />,
}));

import type { SetupAccess } from "../lib/claude-auth-api";
import { NodePanel } from "./NodePanel";
import { createDomView, enableReactAct, settleTicks, type DomView } from "../tests/dom_test_helpers";

enableReactAct();

function data(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function summaryNode(fetchedAt: string | null, stale = false, staleSince: string | null = null) {
  return {
    nodeId: "node-a",
    fetchedAt,
    stale,
    staleSince,
    providers: { claude: null, codex: null, antigravity: null, opencode_go: null },
  };
}

function snapshot(node: ReturnType<typeof summaryNode>) {
  return { generatedAt: "2026-11-07T15:50:00+09:00", collectedAt: "2026-11-07T15:50:00+09:00", nodes: [node] };
}

const hourMinute = (iso: string) => new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
}).format(new Date(iso));

const AT_1550 = "2026-11-07T15:50:00+09:00";
const AT_1605 = "2026-11-07T16:05:00+09:00";
const summaryAt = (fetchedAt: string) => data(snapshot(summaryNode(fetchedAt)));

function usageRequest(extra: (path: string) => Response | undefined = () => undefined) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    return extra(path) ?? summaryAt(path.endsWith("/api/usage/refresh") ? AT_1605 : AT_1550);
  });
}

const cogito = (nodeId: string) => ({ node_id: nodeId, status: "ok", data: { status: "ok" } });

function nodesMap() {
  return new Map([["node-a", { nodeId: "node-a", status: "connected" }]]);
}

describe("NodePanel", () => {
  let view: DomView;
  let host: HTMLDivElement;
  let client: QueryClient;

  beforeEach(() => {
    view = createDomView();
    host = view.container;
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  afterEach(async () => {
    await view.dispose();
    client.clear();
  });

  async function settle() {
    for (let index = 0; index < 10; index += 1) await settleTicks(1);
  }

  async function mount(request: typeof fetch, nodes = nodesMap(), access?: SetupAccess) {
    await view.render(
      <QueryClientProvider client={client}>
        <NodePanel access={access} request={request} sampleNodes={nodes as never} />
      </QueryClientProvider>,
    );
    await settle();
  }

  const card = () => host.querySelector<HTMLElement>('[data-testid="node-card"]')!;
  const head = () => card().firstElementChild as HTMLElement;
  const providers = () => host.querySelector<HTMLElement>('[data-testid="providers"]');

  async function pressRefresh() {
    const cap = head().querySelector<HTMLButtonElement>('button[aria-label="사용량 새로 고침"]')!;
    await act(async () => cap.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await settle();
    return cap;
  }

  async function expand() {
    await act(async () => head().dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await settle();
  }

  it("tells that no node is connected when the node list is empty", async () => {
    const request = vi.fn(async () => data({}));

    await mount(request, new Map() as never);

    expect(host.querySelector('[data-testid="node-card-list"]')?.textContent).toBe("연결된 노드가 없습니다");
  });

  it.each([false, true])("passes viewer setup access to the node provider rows (%s)", async (canManage) => {
    const access = { admin: false, email: "viewer@example.test", backends: [], canManage };
    await mount(vi.fn(async () => summaryAt(AT_1550)), nodesMap(), access);
    await act(async () => head().click());
    await settle();
    expect(providers()?.dataset.access).toBe(JSON.stringify(access));
  });

  it("fetches the usage summary only after the node is expanded", async () => {
    const request = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith("/api/usage/summary") ? summaryAt(AT_1550) : data({}));

    await mount(request);
    expect(request.mock.calls.some(([input]) => String(input).endsWith("/api/usage/summary"))).toBe(false);

    await expand();
    expect(request.mock.calls.some(([input]) => String(input).endsWith("/api/usage/summary"))).toBe(true);
    expect(providers()).not.toBeNull();
  });

  it("opens the node from the keyboard toggle at the end of the header", async () => {
    const request = usageRequest();

    await mount(request);

    const toggle = head().querySelector<HTMLButtonElement>('button[aria-label="펼치기"]')!;
    expect(toggle).not.toBeNull();
    expect(toggle.getAttribute("type")).toBe("button");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toBe("▼");
    // 층 밖 `.v3-shell button` 규칙이 단추 글자를 키우지 않게, 글리프는 text-xs span이 그린다.
    const glyph = toggle.querySelector("span");
    expect(glyph?.textContent).toBe("▼");
    expect(glyph?.classList.contains("text-xs")).toBe(true);
    expect(toggle.classList.contains("inline-flex")).toBe(true);
    toggle.focus();
    expect(document.activeElement).toBe(toggle);

    await act(async () => toggle.click());
    await settle();

    expect(providers()).not.toBeNull();
    const close = head().querySelector<HTMLButtonElement>('button[aria-label="접기"]')!;
    expect(close.getAttribute("aria-expanded")).toBe("true");
    expect(close.textContent).toBe("▲");
  });

  it("shows the update time of the expanded node next to the node name", async () => {
    const request = usageRequest();

    await mount(request);
    await expand();

    expect(head().textContent).toContain(`${hourMinute("2026-11-07T15:50:00+09:00")} 갱신`);
    expect(head().querySelector('button[aria-label="사용량 새로 고침"]')).not.toBeNull();
  });

  it("marks a stale summary with the collection delay badge", async () => {
    const request = vi.fn(async () => data(snapshot(summaryNode("2026-11-07T14:00:00+09:00", true, "2026-11-07T15:20:00+09:00"))));

    await mount(request);
    await expand();

    expect(head().textContent).toContain(`수집 지연 · ${hourMinute("2026-11-07T15:20:00+09:00")}`);
    expect(head().textContent).not.toContain("갱신");
  });

  it("posts a refresh, keeps the node expanded and swaps in the returned snapshot", async () => {
    const request = usageRequest();

    await mount(request);
    await expand();
    expect(providers()?.dataset.fetchedAt).toBe("2026-11-07T15:50:00+09:00");

    await pressRefresh();

    const refreshCall = request.mock.calls.find(([input]) => String(input).endsWith("/api/usage/refresh"));
    expect(refreshCall).toBeDefined();
    expect(providers()?.dataset.fetchedAt).toBe("2026-11-07T16:05:00+09:00");
    expect(head().textContent).toContain(`${hourMinute("2026-11-07T16:05:00+09:00")} 갱신`);
  });

  it("keeps the previous values and marks the failure when the refresh fails", async () => {
    let failRefresh = false;
    const request = usageRequest((path) => {
      if (failRefresh && path.endsWith("/api/usage/refresh")) throw new TypeError("network down");
      return undefined;
    });

    await mount(request);
    await expand();
    failRefresh = true;

    await pressRefresh();

    expect(providers()?.dataset.fetchedAt).toBe("2026-11-07T15:50:00+09:00");
    expect(head().textContent).toContain("갱신 실패");
    expect(providers()).not.toBeNull();
  });

  it("keeps the account data and marks the failure when only the account refetch fails", async () => {
    const accounts = { mode: "legacy", accounts: [], pool: null, scoped_pools: {} };
    client.setQueryData(["claude-auth-accounts", "node-a"], accounts);
    let failAccounts = false;
    const request = usageRequest((path) => {
      if (!path.endsWith("/claude-auth/accounts")) return undefined;
      if (failAccounts) throw new TypeError("accounts down");
      return data(accounts);
    });

    await mount(request);
    await expand();
    failAccounts = true;

    const refreshCap = await pressRefresh();

    // 요약 갱신은 성공했으므로 새 시각이 반영되고, 계정 재조회 실패만 배지로 드러난다.
    expect(providers()?.dataset.fetchedAt).toBe("2026-11-07T16:05:00+09:00");
    const failed = Array.from(head().querySelectorAll<HTMLElement>(".c724-badge-danger"))
      .find((badge) => badge.textContent === "갱신 실패");
    expect(failed).toBeDefined();
    expect(client.getQueryData(["claude-auth-accounts", "node-a"])).toEqual(accounts);

    // 배지는 새로 고침 단추 왼쪽에 있어야 단추가 밀리지 않는다.
    expect(failed!.compareDocumentPosition(refreshCap) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows the expanded node's cogito inside it, and only that node's", async () => {
    const request = usageRequest((path) => path === "/cogito/briefs"
      ? data({ status: "ok", checked_at: AT_1550, node_count: 2, nodes: [cogito("node-a"), cogito("node-b")] })
      : undefined);
    const nodes = new Map([
      ["node-a", { nodeId: "node-a", status: "connected" }],
      ["node-b", { nodeId: "node-b", status: "connected" }],
    ]);

    await mount(request, nodes as never);

    // 접힌 상태에서는 cogito 행이 없고, 목록 위 별도 카드도 없다.
    expect(host.querySelectorAll('[data-testid="cogito-node-health"]')).toHaveLength(0);
    expect(host.querySelector('[data-testid="cogito-health-panel"]')).toBeNull();

    await expand();

    const rows = Array.from(host.querySelectorAll<HTMLElement>('[data-testid="cogito-node-health"]'));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.dataset.nodeId).toBe("node-a");
    expect(rows[0]?.textContent).toContain("Cogito");

    // 사용량 패널 아래에, 그 노드의 펼친 영역 안에 있다.
    const providersRow = host.querySelector('[data-testid="providers"]')!;
    expect(providersRow.compareDocumentPosition(rows[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(card().contains(rows[0]!)).toBe(true);
  });

  it("refetches cogito together with the node refresh cap", async () => {
    const request = usageRequest((path) => path === "/cogito/briefs"
      ? data({ status: "ok", node_count: 1, nodes: [cogito("node-a")] })
      : undefined);

    await mount(request);
    await expand();
    const before = request.mock.calls.filter(([input]) => String(input) === "/cogito/briefs").length;

    await pressRefresh();

    const after = request.mock.calls.filter(([input]) => String(input) === "/cogito/briefs").length;
    expect(after).toBeGreaterThan(before);
  });

  it("does not collapse the node when the refresh cap is pressed", async () => {
    const request = usageRequest();

    await mount(request);
    await expand();

    await pressRefresh();

    expect(providers()).not.toBeNull();
  });

  it("puts the central pool card above the node cards and does not read its list until it is opened", async () => {
    const request = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith("/api/usage/summary") ? summaryAt(AT_1550) : data({}));

    await mount(request);

    const body = host.querySelector<HTMLElement>('[data-testid="node-panel-body"]')!;
    const central = host.querySelector<HTMLElement>('[data-testid="claude-central-pool-card"]')!;
    const list = host.querySelector<HTMLElement>('[data-testid="node-card-list"]')!;
    expect(body.firstElementChild).toBe(central);
    expect(central.textContent).toContain("중앙 풀");
    expect(central.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(request.mock.calls.some(([input]) => String(input) === "/api/claude-auth/central/accounts")).toBe(false);
  });
});
