/** @vitest-environment happy-dom */

import { act, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClaudeAccountList } from "../../../../packages/wire-schema/generated/typescript/index";
import type { ClaudeCentralSettings } from "@seosoyoung/soul-ui";

vi.mock("@seosoyoung/soul-ui", () => ({
  Button: ({ children, render: _render, variant: _variant, size: _size, ...props }: Record<string, unknown> & { children?: ReactNode }) =>
    <button type="button" {...props}>{children}</button>,
  Switch: ({ checked, onCheckedChange, ...props }: Record<string, unknown> & { checked: boolean; onCheckedChange: (checked: boolean) => void }) =>
    <button type="button" role="switch" aria-checked={checked} onClick={() => onCheckedChange(!checked)} {...props} />,
}));

import { ClaudeCentralReceiveRow } from "./ClaudeCentralReceiveRow";
import { buttonByText, click, createDomView, enableReactAct, settleTicks, type DomView } from "../../tests/dom_test_helpers";

enableReactAct();

function data(value: unknown): Response {
  return Response.json(value);
}

function settings(receive: boolean, defaultReceive = false): ClaudeCentralSettings {
  return {
    default_receive: defaultReceive,
    nodes: { "node-a": receive },
    effective: [{ node_id: "node-a", receive, connected: true }],
  };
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

async function press(element: HTMLElement) {
  await click(element);
  await settle();
}

async function mount(request: typeof fetch) {
  await view.render(
    <QueryClientProvider client={client}>
      <ClaudeCentralReceiveRow nodeId="node-a" request={request} />
    </QueryClientProvider>,
  );
  await settle();
}

const row = () => host.querySelector<HTMLElement>('[data-testid="claude-central-receive"]')!;
const switchEl = () => host.querySelector<HTMLButtonElement>('[data-testid="claude-central-receive-switch"]')!;

describe("ClaudeCentralReceiveRow", () => {
  it("draws the node's saved receive value and writes only that node through the central settings PUT", async () => {
    const initial = settings(true);
    const next = settings(false);
    const accountList: ClaudeAccountList = { mode: "pool", accounts: [], pool: null, scoped_pools: {} };
    const request = vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.method === "PUT") return data(next);
      return data(initial);
    });
    client.setQueryData(["claude-auth-accounts", "node-a"], accountList);

    await mount(request);
    expect(row().dataset.receive).toBe("on");
    expect(switchEl().getAttribute("aria-checked")).toBe("true");

    await press(switchEl());

    expect(request).toHaveBeenCalledWith("/api/claude-auth/central/settings", expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ nodes: { "node-a": false } }),
    }));
    expect(row().dataset.receive).toBe("off");
    expect(switchEl().getAttribute("aria-checked")).toBe("false");
    expect(client.getQueryData(["claude-central-settings"])).toEqual(next);
    expect(client.getQueryState(["claude-auth-accounts", "node-a"])?.isInvalidated).toBe(true);
  });

  it("shows the requested value with the switch disabled while the save is pending", async () => {
    const initial = settings(true);
    const next = settings(false);
    let resolvePut!: (response: Response) => void;
    const request = vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.method === "PUT") return new Promise<Response>((resolve) => { resolvePut = resolve; });
      return data(initial);
    });
    await mount(request);

    await press(switchEl());
    expect(row().dataset.receive).toBe("off");
    expect(switchEl().disabled).toBe(true);

    await act(async () => resolvePut(data(next)));
    await settle();
    expect(switchEl().disabled).toBe(false);
    expect(row().dataset.receive).toBe("off");
  });

  it("keeps the switch in place and retries through it after a failed save", async () => {
    const initial = settings(true);
    const saved = settings(false);
    let puts = 0;
    const request = vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.method === "PUT") {
        puts += 1;
        if (puts === 1) throw new Error("설정 저장 실패");
        return data(saved);
      }
      return data(initial);
    });
    await mount(request);

    await press(switchEl());
    expect(row().dataset.receive).toBe("on");
    expect(switchEl().getAttribute("aria-checked")).toBe("true");
    expect(switchEl().disabled).toBe(false);
    const alert = host.querySelector('[role="alert"]')!;
    expect(alert.textContent).toBe("설정 저장 실패");
    const line = row().querySelector(".c724-account-top")!;
    // 오류 글은 받기 줄 아래에 서서 줄 높이를 바꾸지 않는다.
    expect(line.contains(alert)).toBe(false);
    expect(line.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(Array.from(host.querySelectorAll("button")).some((item) => item.textContent?.trim() === "다시 시도")).toBe(false);

    // 다시 시도는 스위치를 다시 누르는 것이다.
    await press(switchEl());
    expect(puts).toBe(2);
    expect(request).toHaveBeenLastCalledWith("/api/claude-auth/central/settings", expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ nodes: { "node-a": false } }),
    }));
    expect(row().dataset.receive).toBe("off");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("shows the settings load failure in place and reads again through the retry button", async () => {
    let fail = true;
    const request = vi.fn<typeof fetch>(async () => {
      if (fail) throw new Error("설정을 읽지 못했습니다");
      return data(settings(true));
    });
    await mount(request);

    // 이름은 남고 스위치 자리만 다시 시도로 바뀐다.
    expect(row().textContent).toContain("중앙 풀 받기");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("설정을 읽지 못했습니다");
    expect(host.querySelector('[data-testid="claude-central-receive-switch"]')).toBeNull();

    fail = false;
    await press(buttonByText("다시 시도", host));
    expect(request).toHaveBeenCalledTimes(2);
    expect(switchEl().getAttribute("aria-checked")).toBe("true");
  });
});
