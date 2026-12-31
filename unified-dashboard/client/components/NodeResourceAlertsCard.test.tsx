/** @vitest-environment jsdom */
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { NodeResourceAlertsCard } from "./NodeResourceAlertsCard";
import { I18nextProvider } from "react-i18next";
import { createI18n, type Language } from "@soulstream/i18n";
import { buttonByText, macrotasks, typeIntoSync } from "../tests/dom_test_helpers";
import type { SetupAccess } from "../lib/claude-auth-api";

const defaults = {
  enabled: true,
  cooldownSeconds: 1800,
  cpu: { enabled: true, usagePercentThreshold: 90, loadPerCoreThreshold: 2, sustainedSeconds: 180, recoveryMarginPercent: 5 },
  memory: { enabled: true, usagePercentThreshold: 90, minAvailableGib: 1, sustainedSeconds: 120, recoveryMarginPercent: 5 },
  disk: { enabled: true, usagePercentThreshold: 90, minAvailableGib: 5, sustainedSeconds: 60, recoveryMarginPercent: 5 },
  recovery: { enabled: true },
  lowLoad: { enabled: true, cpuMaxUsagePercent: 35, memoryMaxUsagePercent: 70, diskMaxUsagePercent: 80, sustainedSeconds: 300, cooldownSeconds: 1800 },
};
const payload = { value: defaults, version: 3, source: "settings", updatedAt: "2026-12-30T00:00:00+00:00", updatedBy: "admin" };
const admin: SetupAccess = { admin: true, email: "admin@example.test", backends: [], canManage: false };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let root: Root;
let host: HTMLDivElement;
const settle = () => macrotasks(8);

async function mount(fetcher: typeof fetch, access?: SetupAccess, language?: Language) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const card = <NodeResourceAlertsCard request={fetcher} access={access} />;
  flushSync(() => root.render(language ? <I18nextProvider i18n={createI18n(language)}>{card}</I18nextProvider> : card));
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
const alertText = () => host.querySelector('[role="alert"]')?.textContent ?? "";
const saveButton = (scope: ParentNode = host) => scope.querySelector<HTMLButtonElement>('button[type="submit"]')!;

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
  expect(inputIn(section("CPU"), "코어당 1분 부하").getAttribute("placeholder")).toBe("사용 안 함");
  expect(inputIn(section("RAM"), "최소 가용 용량(GiB)").getAttribute("placeholder")).toBe("사용 안 함");
  expect(inputIn(section("DISK"), "최소 가용 용량(GiB)").getAttribute("placeholder")).toBe("사용 안 함");
  expect(inputIn(section("CPU"), "연속 지속 시간(초)").value).toBe("180");
  expect(inputIn(section("CPU"), "회복 여유(%p)").value).toBe("5");
  expect(inputIn(section("RAM"), "최소 가용 용량(GiB)").value).toBe("1");
  expect(inputIn(section("RAM"), "연속 지속 시간(초)").value).toBe("120");
  expect(inputIn(section("DISK"), "최소 가용 용량(GiB)").value).toBe("5");
  expect(inputIn(section("DISK"), "연속 지속 시간(초)").value).toBe("60");
  expect(switchIn(section("CPU"), "CPU 경고 활성화").getAttribute("aria-checked")).toBe("true");
  const ranges: [string, string, string, string][] = [
    ["기본 설정", "재알림 쿨다운(분)", "1", "1440"],
    ["CPU", "사용률 임계치(%)", "1", "100"],
    ["CPU", "코어당 1분 부하", "0.1", "100"],
    ["CPU", "연속 지속 시간(초)", "0", "3600"],
    ["CPU", "회복 여유(%p)", "0", "50"],
    ["RAM", "최소 가용 용량(GiB)", "0.1", "1024"],
    ["DISK", "최소 가용 용량(GiB)", "0.1", "10240"],
  ];
  for (const [group, field, min, max] of ranges) {
    const input = inputIn(section(group), field);
    expect(input.getAttribute("min")).toBe(min);
    expect(input.getAttribute("max")).toBe(max);
    expect(input.getAttribute("step")).toBe("any");
  }
  expect(buttonByText("저장").getAttribute("aria-disabled")).toBe("true");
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
  expect(buttonByText("저장").getAttribute("aria-disabled")).toBe(null);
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
  expect(buttonByText("저장").getAttribute("aria-disabled")).toBe("true");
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
  expect(buttonByText("저장").getAttribute("aria-disabled")).toBe("true");
  flushSync(() => buttonByText("다시 불러오기").click());
  await settle();
  expect(reads).toBe(2);
  expect(host.querySelector('[role="alert"]')).toBe(null);
  expect(inputIn(section("기본 설정"), "재알림 쿨다운(분)").value).toBe("15");
  expect(buttonByText("저장").getAttribute("aria-disabled")).toBe("true");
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
  expect(buttonByText("저장").getAttribute("aria-disabled")).toBe("true");
  flushSync(() => buttonByText("다시 불러오기").click());
  await settle();
  expect(host.querySelector('[role="alert"]')).toBe(null);
  expect(inputIn(section("기본 설정"), "재알림 쿨다운(분)").value).toBe("30");
});

it("필수 칸을 비우거나 범위를 벗어나면 화면 언어로 안내하고 영어 zod 문구를 보이지 않는다", async () => {
  const fetcher = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => response(payload));
  await mount(fetcher as unknown as typeof fetch, admin);
  expand();
  await settle();
  const cooldown = inputIn(section("기본 설정"), "재알림 쿨다운(분)");
  typeIntoSync(cooldown, "");
  flushSync(() => buttonByText("저장").click());
  await settle();
  let text = alertText();
  expect(text).toContain("기본 설정");
  expect(text).toContain("재알림 쿨다운(분)");
  expect(text).toContain("1~1440");
  expect(text).not.toContain("Invalid input");
  expect(text).not.toContain("expected number");
  expect(text).not.toContain("cooldownSeconds");
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(0);
  expect(cooldown.value).toBe("");

  typeIntoSync(cooldown, "45");
  typeIntoSync(inputIn(section("CPU"), "사용률 임계치(%)"), "101");
  typeIntoSync(inputIn(section("CPU"), "연속 지속 시간(초)"), "1.5");
  flushSync(() => buttonByText("저장").click());
  await settle();
  text = alertText();
  expect(text).toContain("CPU의 사용률 임계치(%) 값은 1~100 사이로 입력해 주세요.");
  expect(text).toContain("CPU의 연속 지속 시간(초) 값은 0~3600 사이의 정수로 입력해 주세요.");
  expect(text).not.toContain("Invalid input");
  expect(text).not.toContain("cpu.usagePercentThreshold");
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(0);

  typeIntoSync(inputIn(section("CPU"), "사용률 임계치(%)"), "90");
  typeIntoSync(inputIn(section("CPU"), "연속 지속 시간(초)"), "180");
  flushSync(() => buttonByText("저장").click());
  await settle();
  expect(alertText()).toBe("");
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
});

it("영어 화면에서는 범위 안내와 사용 안 함 자리 글을 영어로 보여 준다", async () => {
  const fetcher = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => response(payload));
  await mount(fetcher as unknown as typeof fetch, admin, "en");
  expand();
  await settle();
  expect(inputIn(section("CPU"), "Load per core (1 min)").getAttribute("placeholder")).toBe("Unused");
  typeIntoSync(inputIn(section("General"), "Re-alert cooldown (minutes)"), "");
  flushSync(() => saveButton().click());
  await settle();
  expect(alertText()).toBe("Enter a value between 1 and 1440 for Re-alert cooldown (minutes) in General.");
  expect(alertText()).not.toContain("Invalid input");
});

it("실제 서버 꼴 422 응답의 필드 경로를 번역하고 원문과 경로를 보이지 않는다", async () => {
  let serverMessage = "cpu.usagePercentThreshold: Invalid input: expected number, received null";
  const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "PUT") {
      return response({ detail: { error: { code: "NODE_RESOURCE_ALERTS_INVALID", message: serverMessage } } }, 422);
    }
    return response(payload);
  });
  await mount(fetcher as unknown as typeof fetch, admin);
  expand();
  await settle();
  const cooldown = inputIn(section("기본 설정"), "재알림 쿨다운(분)");
  typeIntoSync(cooldown, "45");
  flushSync(() => buttonByText("저장").click());
  await settle();
  let alert = host.querySelector('[role="alert"]');
  expect(alert?.textContent).toBe("CPU의 사용률 임계치(%) 값은 1~100 사이로 입력해 주세요.");
  expect(alert?.textContent).not.toContain("Invalid input");
  expect(alert?.textContent).not.toContain("expected number");
  expect(alert?.textContent).not.toContain("cpu.usagePercentThreshold");
  expect(cooldown.value).toBe("45");

  serverMessage = "value: Invalid input: expected boolean, received string";
  typeIntoSync(cooldown, "60");
  flushSync(() => buttonByText("저장").click());
  await settle();
  alert = host.querySelector('[role="alert"]');
  expect(alert?.textContent).toBe("입력값을 확인해 주세요.");
  expect(alert?.textContent).not.toContain("Invalid input");
  expect(alert?.textContent).not.toContain("value:");
});

it("소수 설정 값을 불러와 다른 칸을 고쳐도 소수 값을 그대로 저장한다", async () => {
  const decimal = {
    ...defaults,
    cooldownSeconds: 90,
    cpu: { ...defaults.cpu, usagePercentThreshold: 89.5 },
    memory: { ...defaults.memory, minAvailableGib: 1.25 },
  };
  const decimalPayload = { ...payload, value: decimal };
  const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "PUT") {
      return response({ ...decimalPayload, version: 4, value: JSON.parse(String(init.body)).value });
    }
    return response(decimalPayload);
  });
  await mount(fetcher as unknown as typeof fetch, admin);
  expand();
  await settle();
  const cooldown = inputIn(section("기본 설정"), "재알림 쿨다운(분)");
  expect(cooldown.value).toBe("1.5");
  expect(inputIn(section("CPU"), "사용률 임계치(%)").value).toBe("89.5");
  expect(inputIn(section("RAM"), "최소 가용 용량(GiB)").value).toBe("1.25");
  for (const input of host.querySelectorAll<HTMLInputElement>('input[type="number"]')) {
    expect(input.getAttribute("step")).toBe("any");
  }
  typeIntoSync(inputIn(section("CPU"), "코어당 1분 부하"), "2.5");
  flushSync(() => buttonByText("저장").click());
  await settle();
  const write = fetcher.mock.calls.find(([, init]) => init?.method === "PUT")!;
  expect(JSON.parse(String(write[1]?.body)).value).toMatchObject({
    cooldownSeconds: 90,
    cpu: { usagePercentThreshold: 89.5, loadPerCoreThreshold: 2.5 },
    memory: { minAvailableGib: 1.25 },
  });
  expect(alertText()).toBe("");
});

it("409 뒤 다시 불러오기가 503으로 실패하면 초안을 지키고 바닥에 안내를 하나만 보여 주며 재시도로 복구한다", async () => {
  let reads = 0;
  const reloaded = { ...payload, version: 5, value: { ...defaults, cooldownSeconds: 900 } };
  const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "PUT") {
      return response({ detail: { error: { code: "NODE_RESOURCE_ALERTS_CONFLICT", message: "version conflict" } } }, 409);
    }
    reads += 1;
    if (reads === 1) return response(payload);
    if (reads === 2) return response({ detail: { error: { code: "unavailable" } } }, 503);
    return response(reloaded);
  });
  await mount(fetcher as unknown as typeof fetch, admin);
  expand();
  await settle();
  const cooldown = inputIn(section("기본 설정"), "재알림 쿨다운(분)");
  typeIntoSync(cooldown, "60");
  flushSync(() => buttonByText("저장").click());
  await settle();
  expect(alertText()).toContain("다른 곳에서 먼저 바뀌었습니다");

  flushSync(() => buttonByText("다시 불러오기").click());
  await settle();
  expect(reads).toBe(2);
  const alert = host.querySelector('[role="alert"]')!;
  expect(alert.textContent).toBe("노드 자원 경고 설정을 불러오지 못했습니다 (503).");
  expect(alert.textContent).not.toContain("다른 곳에서 먼저 바뀌었습니다");
  expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(cooldown.value).toBe("60");
  const actions = host.querySelector('[data-testid="node-resource-alerts-actions"]')!;
  expect(alert.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  flushSync(() => buttonByText("다시 불러오기").click());
  await settle();
  expect(reads).toBe(3);
  expect(host.querySelector('[role="alert"]')).toBe(null);
  expect(cooldown.value).toBe("15");
  expect(buttonByText("저장").getAttribute("aria-disabled")).toBe("true");
});

it("전체 활성화를 끄면 지표 활성화 스위치도 비활성화하고 다시 켜면 원래 값을 지킨다", async () => {
  const fetcher = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => response(payload));
  await mount(fetcher as unknown as typeof fetch, admin);
  expand();
  await settle();
  const general = section("기본 설정");
  const globalToggle = switchIn(general, "전체 활성화");
  const cpuToggle = switchIn(section("CPU"), "CPU 경고 활성화");
  flushSync(() => cpuToggle.click());
  expect(cpuToggle.getAttribute("aria-checked")).toBe("false");
  flushSync(() => globalToggle.click());
  expect(globalToggle.getAttribute("aria-checked")).toBe("false");
  for (const [name, checked] of [["CPU", "false"], ["RAM", "true"], ["DISK", "true"]]) {
    const metricToggle = switchIn(section(name!), `${name} 경고 활성화`);
    expect(metricToggle.getAttribute("aria-checked")).toBe(checked);
    expect(metricToggle.disabled).toBe(true);
    expect(metricToggle.getAttribute("aria-disabled")).toBe("true");
  }
  expect(inputIn(section("CPU"), "사용률 임계치(%)").value).toBe("90");
  expect(inputIn(section("CPU"), "사용률 임계치(%)").disabled).toBe(true);

  flushSync(() => globalToggle.click());
  expect(switchIn(section("CPU"), "CPU 경고 활성화").disabled).toBe(false);
  expect(switchIn(section("CPU"), "CPU 경고 활성화").getAttribute("aria-disabled")).toBe(null);
  expect(switchIn(section("CPU"), "CPU 경고 활성화").getAttribute("aria-checked")).toBe("false");
  expect(switchIn(section("RAM"), "RAM 경고 활성화").getAttribute("aria-checked")).toBe("true");
  expect(switchIn(section("DISK"), "DISK 경고 활성화").getAttribute("aria-checked")).toBe("true");
  expect(inputIn(section("CPU"), "사용률 임계치(%)").disabled).toBe(true);
  expect(inputIn(section("RAM"), "사용률 임계치(%)").disabled).toBe(false);
});

it("기본값 복원을 누르면 편집한 초안을 기본값으로 되돌린다", async () => {
  const custom = {
    ...defaults,
    cooldownSeconds: 900,
    cpu: { ...defaults.cpu, usagePercentThreshold: 70 },
  };
  const fetcher = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => response({ ...payload, value: custom }));
  await mount(fetcher as unknown as typeof fetch, admin);
  expand();
  await settle();
  const cooldown = inputIn(section("기본 설정"), "재알림 쿨다운(분)");
  const usage = inputIn(section("CPU"), "사용률 임계치(%)");
  expect(cooldown.value).toBe("15");
  expect(usage.value).toBe("70");
  flushSync(() => buttonByText("기본값 복원").click());
  expect(cooldown.value).toBe("30");
  expect(usage.value).toBe("90");
  expect(buttonByText("저장").getAttribute("aria-disabled")).toBe(null);
});

const LOW = "저부하 자동 재개 트리거";
const LOW_FIELDS = ["CPU 저부하 기준(%)", "RAM 저부하 기준(%)", "DISK 저부하 기준(%)", "연속 지속 시간(초)", "쿨다운(분)"];

it("recovery와 lowLoad가 없는 구버전 응답도 기본값으로 채워 보여 준다", async () => {
  const legacy = { enabled: defaults.enabled, cooldownSeconds: defaults.cooldownSeconds, cpu: defaults.cpu, memory: defaults.memory, disk: defaults.disk };
  const fetcher = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => response({ ...payload, value: legacy }));
  await mount(fetcher as unknown as typeof fetch, admin);
  expand();
  await settle();
  expect(switchIn(section("기본 설정"), "자원 회복 알림 활성화").getAttribute("aria-checked")).toBe("true");
  const low = section(LOW);
  const lowRows = [...low.querySelectorAll('[data-testid="config-field-row"]')];
  const expectedRows = ["트리거 활성화", "CPU 저부하 기준(%)", "RAM 저부하 기준(%)", "DISK 저부하 기준(%)", "연속 지속 시간(초)", "쿨다운(분)"].map((label) => [label, label]);
  expect(lowRows.map((row) => [row.querySelector("label, span")?.textContent, row.querySelector('button[role="switch"], input')?.getAttribute("aria-label")])).toEqual(expectedRows);
  expect(switchIn(low, "트리거 활성화").getAttribute("aria-checked")).toBe("true");
  expect(inputIn(low, "CPU 저부하 기준(%)").value).toBe("35");
  expect(inputIn(low, "RAM 저부하 기준(%)").value).toBe("70");
  expect(inputIn(low, "DISK 저부하 기준(%)").value).toBe("80");
  expect(inputIn(low, "연속 지속 시간(초)").value).toBe("300");
  expect(inputIn(low, "쿨다운(분)").value).toBe("30");
  expect(buttonByText("저장").getAttribute("aria-disabled")).toBe("true");
});

it("자원 회복 스위치와 저부하 값을 저장하면 PUT 본문에 recovery와 lowLoad가 초 환산으로 실린다", async () => {
  const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "PUT") return response({ ...payload, version: 4, value: JSON.parse(String(init.body)).value });
    return response(payload);
  });
  await mount(fetcher as unknown as typeof fetch, admin);
  expand();
  await settle();
  flushSync(() => switchIn(section("기본 설정"), "자원 회복 알림 활성화").click());
  const low = section(LOW);
  typeIntoSync(inputIn(low, "CPU 저부하 기준(%)"), "40");
  typeIntoSync(inputIn(low, "쿨다운(분)"), "20");
  flushSync(() => buttonByText("저장").click());
  await settle();
  const write = fetcher.mock.calls.find(([, init]) => init?.method === "PUT")!;
  expect(JSON.parse(String(write[1]?.body))).toEqual({
    expectedVersion: 3,
    value: {
      ...defaults,
      recovery: { enabled: false },
      lowLoad: { ...defaults.lowLoad, cpuMaxUsagePercent: 40, cooldownSeconds: 1200 },
    },
  });
  expect(host.querySelector('[role="status"]')?.textContent).toBe("저장했습니다.");
});

it("저부하 트리거를 끄면 하위 입력을, 전체 활성화를 끄면 회복 스위치와 저부하 전체를 비활성화한다", async () => {
  const fetcher = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => response(payload));
  await mount(fetcher as unknown as typeof fetch, admin);
  expand();
  await settle();
  const low = section(LOW);
  const lowToggle = switchIn(low, "트리거 활성화");
  flushSync(() => lowToggle.click());
  expect(lowToggle.getAttribute("aria-checked")).toBe("false");
  for (const label of LOW_FIELDS) expect(inputIn(low, label).disabled).toBe(true);
  flushSync(() => lowToggle.click());
  expect(inputIn(low, "CPU 저부하 기준(%)").disabled).toBe(false);
  flushSync(() => switchIn(section("기본 설정"), "전체 활성화").click());
  const recovery = switchIn(section("기본 설정"), "자원 회복 알림 활성화");
  expect(recovery.disabled).toBe(true);
  expect(recovery.getAttribute("aria-disabled")).toBe("true");
  expect(lowToggle.disabled).toBe(true);
  expect(lowToggle.getAttribute("aria-checked")).toBe("true");
  for (const label of LOW_FIELDS) expect(inputIn(low, label).disabled).toBe(true);
});

it("저부하 범위 오류를 클라이언트와 서버 422 경로로 안내하고 기본값 복원으로 recovery와 lowLoad를 되돌린다", async () => {
  const serverMessage = "lowLoad.cpuMaxUsagePercent: Invalid input: expected number, received null";
  const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "PUT") {
      return response({ detail: { error: { code: "NODE_RESOURCE_ALERTS_INVALID", message: serverMessage } } }, 422);
    }
    return response({ ...payload, value: { ...defaults, recovery: { enabled: false }, lowLoad: { ...defaults.lowLoad, enabled: false, cpuMaxUsagePercent: 55 } } });
  });
  await mount(fetcher as unknown as typeof fetch, admin);
  expand();
  await settle();
  const low = section(LOW);
  expect(switchIn(section("기본 설정"), "자원 회복 알림 활성화").getAttribute("aria-checked")).toBe("false");
  expect(inputIn(low, "CPU 저부하 기준(%)").value).toBe("55");
  expect(switchIn(low, "트리거 활성화").getAttribute("aria-checked")).toBe("false");
  flushSync(() => switchIn(low, "트리거 활성화").click());
  typeIntoSync(inputIn(low, "RAM 저부하 기준(%)"), "101");
  typeIntoSync(inputIn(low, "연속 지속 시간(초)"), "1.5");
  flushSync(() => buttonByText("저장").click());
  await settle();
  expect(alertText()).toContain("저부하 자동 재개 트리거의 RAM 저부하 기준(%) 값은 1~100 사이로 입력해 주세요.");
  expect(alertText()).toContain("저부하 자동 재개 트리거의 연속 지속 시간(초) 값은 0~3600 사이의 정수로 입력해 주세요.");
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(0);

  typeIntoSync(inputIn(low, "RAM 저부하 기준(%)"), "70");
  typeIntoSync(inputIn(low, "연속 지속 시간(초)"), "300");
  flushSync(() => buttonByText("저장").click());
  await settle();
  expect(alertText()).toBe("저부하 자동 재개 트리거의 CPU 저부하 기준(%) 값은 1~100 사이로 입력해 주세요.");
  expect(alertText()).not.toContain("lowLoad.cpuMaxUsagePercent");
  expect(alertText()).not.toContain("Invalid input");

  flushSync(() => buttonByText("기본값 복원").click());
  expect(switchIn(section("기본 설정"), "자원 회복 알림 활성화").getAttribute("aria-checked")).toBe("true");
  expect(switchIn(low, "트리거 활성화").getAttribute("aria-checked")).toBe("true");
  expect(inputIn(low, "CPU 저부하 기준(%)").value).toBe("35");
  expect(inputIn(low, "RAM 저부하 기준(%)").value).toBe("70");
  expect(inputIn(low, "DISK 저부하 기준(%)").value).toBe("80");
  expect(inputIn(low, "연속 지속 시간(초)").value).toBe("300");
  expect(inputIn(low, "쿨다운(분)").value).toBe("30");
});
