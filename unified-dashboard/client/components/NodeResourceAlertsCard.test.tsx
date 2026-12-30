/** @vitest-environment jsdom */
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { NodeResourceAlertsCard } from "./NodeResourceAlertsCard";
import { buttonByText, macrotasks, typeIntoSync } from "../tests/dom_test_helpers";
import type { SetupAccess } from "../lib/claude-auth-api";

const defaults = {
  enabled: true,
  cooldownSeconds: 1800,
  cpu: { enabled: true, usagePercentThreshold: 90, loadPerCoreThreshold: 2, sustainedSeconds: 180, recoveryMarginPercent: 5 },
  memory: { enabled: true, usagePercentThreshold: 90, minAvailableGib: 1, sustainedSeconds: 120, recoveryMarginPercent: 5 },
  disk: { enabled: true, usagePercentThreshold: 90, minAvailableGib: 5, sustainedSeconds: 60, recoveryMarginPercent: 5 },
};
const payload = { value: defaults, version: 3, source: "settings", updatedAt: "2026-12-30T00:00:00+00:00", updatedBy: "admin" };
const admin: SetupAccess = { admin: true, email: "admin@example.test", backends: [], canManage: false };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let root: Root;
let host: HTMLDivElement;
const settle = () => macrotasks(8);

async function mount(fetcher: typeof fetch, access?: SetupAccess) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  flushSync(() => root.render(<NodeResourceAlertsCard request={fetcher} access={access} />));
  await settle();
}
function expand() {
  const header = host.querySelector<HTMLElement>('[data-testid="node-resource-alerts-header"]')!;
  expect(header).toBeTruthy();
  flushSync(() => header.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}
const section = (label: string) => host.querySelector<HTMLElement>(`section[aria-label="${label}"]`)!;
const inputIn = (scope: HTMLElement, label: string) => scope.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const switchIn = (scope: HTMLElement, label: string) => scope.querySelector<HTMLButtonElement>(`button[role="switch"][aria-label="${label}"]`)!;

afterEach(() => {
  if (root) flushSync(() => root.unmount());
  document.body.innerHTML = "";
});

it("관리자가 아니면 카드를 보이지 않고 아무것도 읽지 않는다", async () => {
  const fetcher = vi.fn(async () => response(payload));
  await mount(fetcher as unknown as typeof fetch, { ...admin, admin: false });
  expect(host.innerHTML).toBe("");
  expect(fetcher).not.toHaveBeenCalled();
});

it("펼칠 때만 조회하고 30분 기본값과 CPU, RAM, DISK 값을 보여 준다", async () => {
  const fetcher = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => response(payload));
  await mount(fetcher as unknown as typeof fetch);
  expect(host.querySelector('[data-testid="node-resource-alerts-card"]')).toBeTruthy();
  expect(host.querySelector('[data-testid="node-resource-alerts-header"]')?.getAttribute("aria-expanded")).toBe("false");
  expect(fetcher).not.toHaveBeenCalled();
  expand();
  await settle();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0]![0]).toBe("/api/admin/settings/node-resource-alerts");
  expect(fetcher.mock.calls[0]![1]?.method ?? "GET").toBe("GET");
  expect(switchIn(section("기본 설정"), "전체 활성화").getAttribute("aria-checked")).toBe("true");
  expect(inputIn(section("기본 설정"), "재알림 쿨다운(분)").value).toBe("30");
  expect(inputIn(section("CPU"), "사용률 임계치(%)").value).toBe("90");
  expect(inputIn(section("CPU"), "코어당 1분 부하").value).toBe("2");
  expect(inputIn(section("CPU"), "연속 지속 시간(초)").value).toBe("180");
  expect(inputIn(section("CPU"), "회복 여유(%p)").value).toBe("5");
  expect(inputIn(section("RAM"), "최소 가용 용량(GiB)").value).toBe("1");
  expect(inputIn(section("RAM"), "연속 지속 시간(초)").value).toBe("120");
  expect(inputIn(section("DISK"), "최소 가용 용량(GiB)").value).toBe("5");
  expect(inputIn(section("DISK"), "연속 지속 시간(초)").value).toBe("60");
  expect(switchIn(section("CPU"), "CPU 경고 활성화").getAttribute("aria-checked")).toBe("true");
  expect(buttonByText("저장").disabled).toBe(true);
});

it("편집한 쿨다운을 초로 바꿔 저장하고 빈 보조 임계치는 null로 보낸다", async () => {
  const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body));
      return response({ ...payload, version: 4, value: body.value });
    }
    return response(payload);
  });
  await mount(fetcher as unknown as typeof fetch, admin);
  expand();
  await settle();
  typeIntoSync(inputIn(section("기본 설정"), "재알림 쿨다운(분)"), "45");
  typeIntoSync(inputIn(section("CPU"), "코어당 1분 부하"), "");
  flushSync(() => switchIn(section("DISK"), "DISK 경고 활성화").click());
  expect(inputIn(section("DISK"), "사용률 임계치(%)").disabled).toBe(true);
  expect(buttonByText("저장").disabled).toBe(false);
  flushSync(() => buttonByText("저장").click());
  await settle();
  const write = fetcher.mock.calls.find(([, init]) => init?.method === "PUT")!;
  expect(JSON.parse(String(write[1]?.body))).toEqual({
    expectedVersion: 3,
    value: {
      ...defaults,
      cooldownSeconds: 2700,
      cpu: { ...defaults.cpu, loadPerCoreThreshold: null },
      disk: { ...defaults.disk, enabled: false },
    },
  });
  expect(host.querySelector('[role="status"]')?.textContent).toBe("저장했습니다.");
  expect(buttonByText("저장").disabled).toBe(true);
  expect(inputIn(section("기본 설정"), "재알림 쿨다운(분)").value).toBe("45");
  expect(switchIn(section("DISK"), "DISK 경고 활성화").getAttribute("aria-checked")).toBe("false");
});

it("409 충돌에서 초안을 지키고 다시 불러오기로 새 값을 받는다", async () => {
  let reads = 0;
  const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "PUT") return response({ detail: { error: { code: "version_conflict", message: "버전 충돌" } } }, 409);
    reads += 1;
    return response(reads === 1 ? payload : { ...payload, version: 5, value: { ...defaults, cooldownSeconds: 900 } });
  });
  await mount(fetcher as unknown as typeof fetch, admin);
  expand();
  await settle();
  typeIntoSync(inputIn(section("기본 설정"), "재알림 쿨다운(분)"), "60");
  flushSync(() => buttonByText("저장").click());
  await settle();
  const alert = host.querySelector('[role="alert"][data-v3-selectable-content="true"]');
  expect(alert?.textContent).toContain("다른 곳에서 먼저 바뀌었습니다");
  expect(inputIn(section("기본 설정"), "재알림 쿨다운(분)").value).toBe("60");
  expect(buttonByText("저장").disabled).toBe(true);
  flushSync(() => buttonByText("다시 불러오기").click());
  await settle();
  expect(reads).toBe(2);
  expect(host.querySelector('[role="alert"]')).toBe(null);
  expect(inputIn(section("기본 설정"), "재알림 쿨다운(분)").value).toBe("15");
  expect(buttonByText("저장").disabled).toBe(true);
});

it("조회가 503으로 실패하면 알리고 다시 불러오기로 복구한다", async () => {
  let reads = 0;
  const fetcher = vi.fn(async () => {
    reads += 1;
    return reads === 1 ? response({ detail: { error: { code: "unavailable" } } }, 503) : response(payload);
  });
  await mount(fetcher as unknown as typeof fetch, admin);
  expand();
  await settle();
  const alert = host.querySelector('[role="alert"][data-v3-selectable-content="true"]');
  expect(alert?.textContent).toContain("노드 자원 경고 설정을 불러오지 못했습니다 (503)");
  expect(buttonByText("저장").disabled).toBe(true);
  flushSync(() => buttonByText("다시 불러오기").click());
  await settle();
  expect(host.querySelector('[role="alert"]')).toBe(null);
  expect(inputIn(section("기본 설정"), "재알림 쿨다운(분)").value).toBe("30");
});
