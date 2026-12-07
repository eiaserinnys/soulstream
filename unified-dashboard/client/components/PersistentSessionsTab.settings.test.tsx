/** @vitest-environment jsdom */

import { act, useMemo, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useDashboardStore } from "@seosoyoung/soul-ui";
import { createI18n, type Language } from "@soulstream/i18n";
import { PersistentSessionsTab } from "./PersistentSessionsTab";
import type { AssignmentData } from "../v3/AgentNodeAssignmentFields";
import { type PersistentSession, createPersistentSessionsApi } from "../lib/persistent-sessions";
import { PersistentSessionDetails, usePersistentSessionDetailsController } from "./PersistentSessionDetails";
import { persistentSessionQuotaRows } from "./PersistentSessionMonitoring";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  useDashboardStore.getState().setActiveSession("sample-pas");
  useDashboardStore.getState().setPersistentSessionDisplaySettings("sample-pas", makeSession().settings);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("saves one display field immediately and publishes only the returned settings", async () => {
  const resource = makeSession();
  const calls: Array<{ path: string; method: string; body: unknown }> = [];
  let release!: () => void;
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input), "https://sample.invalid");
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ path: url.pathname, method, body });
    if (url.pathname === "/api/persistent-sessions/sample-pas" && method === "GET") return Response.json({ session: resource });
    if (url.pathname === "/api/persistent-sessions/sample-pas/instructions") return Response.json({ instructions: [] });
    if (url.pathname === "/api/sessions/sample-pas/timeline") return Response.json({ messages: [], next_cursor: null });
    if (method === "PUT") return await new Promise<Response>((resolve) => {
      release = () => {
        resource.settings.show_character = false;
        resolve(Response.json({ session: resource, model_change: "none" }));
      };
    });
    throw new Error(`Unexpected request: ${method} ${url.pathname}`);
  };

  await act(async () => root.render(<PersistentSessionsTab request={listed(request, resource)} assignment={assignment} initialPersistentSessionId="sample-pas" />));
  await settle();
  expect(calls.some((call) => call.path === "/api/persistent-sessions/sample-pas/instructions" && call.method === "GET")).toBe(true);
  expect([...document.body.querySelectorAll<HTMLButtonElement>("[role=switch]")].map((control) => control.getAttribute("aria-label"))).toEqual([
    "캐릭터 표시", "캐릭터 움직임", "세대 구분선 표시", "Jev 후보 표시", "작업 세부 표시", "노드 연결 알림",
  ]);
  const switchControl = switchFor("캐릭터 표시");
  expect(switchControl?.getAttribute("aria-checked")).toBe("true");
  expect(switchControl?.getAttribute("aria-label")).toBe("캐릭터 표시");

  switchControl?.focus();
  await act(async () => switchControl?.click());
  expect(calls.filter((call) => call.method === "PUT")).toEqual([{
    path: "/api/persistent-sessions/sample-pas",
    method: "PUT",
    body: { settings: { show_character: false } },
  }]);
  expect(switchControl?.getAttribute("aria-checked")).toBe("true");
  expect(switchControl?.disabled).toBe(false);
  expect(switchControl?.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(switchControl);
  expect(document.body.querySelectorAll('[role="status"]')).toHaveLength(1);
  expect([...document.body.querySelectorAll('[role="switch"]')].every((control) => control.classList.contains("opacity-50"))).toBe(true);
  expect(document.body.querySelector('[role="status"]')?.closest('[data-testid="config-field-row"]')?.textContent).toContain("캐릭터 표시");

  await act(async () => release());
  await settle();
  expect(switchFor("캐릭터 표시")?.getAttribute("aria-checked")).toBe("false");
  expect(useDashboardStore.getState().persistentSessionDisplaySettings?.showCharacter).toBe(false);
});

it("keeps the persisted switch value when an immediate update fails", async () => {
  const resource = makeSession();
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input), "https://sample.invalid");
    if (url.pathname === "/api/persistent-sessions/sample-pas" && (init?.method ?? "GET") === "GET") return Response.json({ session: resource });
    if (url.pathname === "/api/persistent-sessions/sample-pas/instructions") return Response.json({ instructions: [] });
    if (url.pathname === "/api/sessions/sample-pas/timeline") return Response.json({ messages: [], next_cursor: null });
    if ((init?.method ?? "GET") === "PUT") return Response.json({ error: { message: "예시 저장 실패" } }, { status: 503 });
    throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${url.pathname}`);
  };

  await act(async () => root.render(<PersistentSessionsTab request={listed(request, resource)} assignment={assignment} initialPersistentSessionId="sample-pas" />));
  await settle();
  await act(async () => switchFor("캐릭터 표시")?.click());
  await settle();

  expect(switchFor("캐릭터 표시")?.getAttribute("aria-checked")).toBe("true");
  expect(useDashboardStore.getState().persistentSessionDisplaySettings?.showCharacter).toBe(true);
  // 표시 항목의 저장 오류는 표시 절에만 보이고 계정 절에는 번지지 않는다.
  const sectionText = (label: string) => document.querySelector(`[data-testid=persistent-session-settings-sections] > section[aria-label="${label}"]`)!.textContent;
  expect(sectionText("표시와 모션")).toContain("저장하지 못했습니다. 다시 눌러 주세요.");
  expect(sectionText("계정과 모델")).not.toContain("저장하지 못했습니다. 다시 눌러 주세요.");
  expect(document.body.textContent?.split("저장하지 못했습니다. 다시 눌러 주세요.").length).toBe(2);
});

it("shows node connect notice on without a stored key and saves only that key when turned off", async () => {
  let resource = makeSession();
  const calls: unknown[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input), "https://sample.invalid");
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body));
      calls.push(body);
      resource = { ...resource, settings: { ...resource.settings, ...body.settings } };
      return Response.json({ session: resource, model_change: "none" });
    }
    if (url.pathname === "/api/persistent-sessions/sample-pas/instructions") return Response.json({ instructions: [] });
    throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${url.pathname}`);
  };

  await act(async () => root.render(<PersistentSessionsTab request={listed(request, resource)} assignment={assignment} initialPersistentSessionId="sample-pas" />));
  await settle();
  expect(switchFor("노드 연결 알림")?.getAttribute("aria-checked")).toBe("true");

  await act(async () => switchFor("노드 연결 알림")?.click());
  await settle();
  expect(calls).toEqual([{ settings: { notify_node_connected: false } }]);
  expect(switchFor("노드 연결 알림")?.getAttribute("aria-checked")).toBe("false");
});

it.each([
  ["캐릭터 표시", "show_character", "showCharacter"],
  ["캐릭터 움직임", "animate_character", "animateCharacter"],
  ["세대 구분선 표시", "show_generation_separator", "showGenerationSeparator"],
  ["Jev 후보 표시", "show_jev_candidates", "showJevCandidates"],
] as const)("preserves drafts and the immediately saved %s through account save", async (label, key, storeKey) => {
  let resource = makeSession();
  const calls: Array<{ path: string; method: string; body: unknown }> = [];
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input), "https://sample.invalid");
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ path: url.pathname, method, body });
    if (method === "PUT") {
      resource = { ...resource, display_name: body.display_name ?? resource.display_name, settings: { ...resource.settings, ...body.settings } };
      return Response.json({ session: resource, model_change: "none" });
    }
    if (url.pathname === "/api/persistent-sessions/sample-pas/instructions") return Response.json({ instructions: [] });
    throw new Error(`Unexpected request: ${method} ${url.pathname}`);
  };

  await act(async () => root.render(<DraftPreservationHarness resource={resource} request={request} />));
  await settle();
  const nameInput = [...document.body.querySelectorAll<HTMLInputElement>("input")].find((input) => input.closest("[data-testid=config-field-row]")?.textContent?.includes("세션 이름"));
  expect(nameInput).toBeDefined();
  expect(nameInput?.getAttribute("aria-label")).toBe("세션 이름");
  expect(document.body.querySelector('[aria-label="기본 모델"]')).not.toBeNull();
  expect(document.body.querySelector('[aria-label="모델 선택"]')).toBeNull();
  await setInput(nameInput!, "보존할 이름 초안");
  click("모델 초안 선택");
  click("표시와 모션");
  await act(async () => switchFor(label)?.click());
  await settle();
  expect(calls.filter((call) => call.method === "PUT").map((call) => call.body)).toEqual([{ settings: { [key]: false } }]);

  click("계정과 모델");
  await settle();
  const persistedNameInput = [...document.body.querySelectorAll<HTMLInputElement>("input")].find((input) => input.closest("[data-testid=config-field-row]")?.textContent?.includes("세션 이름"));
  expect(persistedNameInput?.value).toBe("보존할 이름 초안");
  expect(document.body.querySelector('[aria-label="기본 모델"]')?.textContent).toContain("Quebec");
  click("변경 저장");
  await settle();
  expect(calls.filter((call) => call.method === "PUT").map((call) => call.body)).toEqual([
    { settings: { [key]: false } },
    { display_name: "보존할 이름 초안", settings: { default_model: { model_preset: "sample-sol", reasoning_effort: null }, show_work_details: false } },
  ]);
  expect(resource.settings[key]).toBe(false);
  expect(useDashboardStore.getState().persistentSessionDisplaySettings?.[storeKey]).toBe(false);
  click("표시와 모션");
  expect(switchFor(label)?.getAttribute("aria-checked")).toBe("false");
});

it("shows server-calculated weekly headroom for session providers and omits remaining percent", async () => {
  const resource = makeSession();
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input), "https://sample.invalid");
    if (url.pathname === "/api/persistent-sessions/sample-pas" && (init?.method ?? "GET") === "GET") return Response.json({ session: resource });
    if (url.pathname === "/api/persistent-sessions/sample-pas/instructions") return Response.json({ instructions: [] });
    if (url.pathname === "/api/sessions/sample-pas/timeline") return Response.json({ messages: [], next_cursor: null });
    if (url.pathname === "/api/nodes/sample-node/model-presets") return Response.json({ model_presets: [
      { id: "sample-opus", label: "Opus", backend: "claude", available: true, reason: null, reason_label: null, resets_at: "2026-10-08T00:00:00.000Z", usage_warning: false,
        weekly_headroom: { status: "ok", headroom: 12.5, remaining_percent: 72.5, window_remaining_percent: 60, resets_at: "2026-10-08T00:00:00.000Z", observed_at: "2026-10-06T02:00:00.000Z", quota_label: "7일" } },
      { id: "sample-sol", label: "Quebec", backend: "codex", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
        weekly_headroom: { status: "ok", headroom: -56.6, remaining_percent: 21, window_remaining_percent: 77.6, resets_at: null, observed_at: "2026-10-06T02:01:00.000Z", quota_label: "7일" } },
    ] });
    throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${url.pathname}`);
  };

  await act(async () => root.render(<PersistentSessionsTab request={listed(request, resource)} assignment={assignment} initialPersistentSessionId="sample-pas" />));
  await settle();

  expect(document.body.textContent).toContain("12.5%");
  expect(document.body.textContent).toContain("-56.6%");
  expect(document.body.textContent).not.toContain("72.5%");
  expect(document.body.textContent).not.toContain("77.6%");
});

it("omits weekly headroom when the server has no usable value", () => {
  const resource = makeSession();
  const rows = persistentSessionQuotaRows(resource, [
    { id: "sample-opus", label: "Opus", backend: "claude", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false, weekly_headroom: null },
    { id: "sample-sol", label: "Quebec", backend: "codex", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
      weekly_headroom: { status: "unavailable", headroom: null, remaining_percent: 0, window_remaining_percent: 0, resets_at: null, observed_at: null, quota_label: "7일" } },
  ]);
  expect(rows).toEqual([]);
});

it("shows ordered fallback ranks and keeps current/default grouped", () => {
  const resource = makeSession();
  const rankedResource = {
    ...resource,
    settings: {
      ...resource.settings,
      default_model: { model_preset: "sample-opus", reasoning_effort: null },
      fallback_models: [
        { model_preset: "gemini-4-argon", reasoning_effort: "high" },
        { model_preset: "codex-6.1-quebec", reasoning_effort: "high" },
      ],
    },
    runtime: { ...resource.runtime, current_model: { ...resource.runtime.current_model, model_preset: "sample-opus" } },
  } as unknown as PersistentSession;
  const rows = persistentSessionQuotaRows(rankedResource, [
    { id: "sample-opus", label: "Opus", backend: "claude", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
      weekly_headroom: { status: "ok" as const, headroom: 12.5, remaining_percent: 72.5, window_remaining_percent: 60, resets_at: null, observed_at: null, quota_label: "7일" } },
    { id: "gemini-4-argon", label: "Argon", backend: "antigravity", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
      weekly_headroom: { status: "ok" as const, headroom: 1.4, remaining_percent: 99.7, window_remaining_percent: 98.3, resets_at: null, observed_at: null, quota_label: "7일" } },
    { id: "codex-6.1-quebec", label: "Quebec 6.1", backend: "codex", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
      weekly_headroom: { status: "ok" as const, headroom: 20, remaining_percent: 80, window_remaining_percent: 80, resets_at: null, observed_at: null, quota_label: "7일" } },
  ]);

  expect(rows.map((row) => row.label)).toEqual([
    "Claude · 현재·기본",
    "Antigravity · 대체 1",
    "Codex · 대체 2",
  ]);
});

it("labels a single fallback without a rank number", () => {
  const resource = makeSession();
  const singleFallbackResource = {
    ...resource,
    settings: {
      ...resource.settings,
      default_model: { model_preset: "sample-opus", reasoning_effort: null },
      fallback_models: [{ model_preset: "sample-sol", reasoning_effort: "high" }],
    },
    runtime: { ...resource.runtime, current_model: { ...resource.runtime.current_model, model_preset: "sample-opus" } },
  } as unknown as PersistentSession;
  const rows = persistentSessionQuotaRows(singleFallbackResource, [
    { id: "sample-opus", label: "Opus", backend: "claude", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
      weekly_headroom: { status: "ok" as const, headroom: 12.5, remaining_percent: 72.5, window_remaining_percent: 60, resets_at: null, observed_at: null, quota_label: "7일" } },
    { id: "sample-sol", label: "Quebec", backend: "codex", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
      weekly_headroom: { status: "ok" as const, headroom: 20, remaining_percent: 80, window_remaining_percent: 80, resets_at: null, observed_at: null, quota_label: "7일" } },
  ]);

  expect(rows.map((row) => row.label)).toEqual(["Claude · 현재·기본", "Codex · 대체"]);
});

it("names weekly headroom by the provider quota name and replaces the server's Korean default outside Korean", () => {
  const preset = (id: string, backend: string, quotaLabel: string) => ({ id, label: id, backend, available: true, reason: null,
    reason_label: null, resets_at: null, usage_warning: false,
    weekly_headroom: { status: "ok" as const, headroom: 12.5, remaining_percent: 72.5, window_remaining_percent: 60,
      resets_at: null, observed_at: null, quota_label: quotaLabel } });
  const rows = (language: Language) => persistentSessionQuotaRows(makeSession(),
    [preset("sample-sol", "codex", "7일"), preset("sample-opus", "claude", "Mike")], createI18n(language).t, language)
    .map((row) => row.value);

  expect(rows("en")).toEqual(["7-day headroom 12.5%", "Mike headroom 12.5%"]);
  expect(rows("ko")).toEqual(["7일 여유 12.5%", "Mike 여유 12.5%"]);
});

it("uses the shared account detail draft and save action", async () => {
  const resource = makeSession();
  const calls: Array<{ method: string; body: unknown }> = [];
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input), "https://sample.invalid");
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    if (url.pathname === "/api/persistent-sessions/sample-pas" && method === "GET") return Response.json({ session: resource });
    if (url.pathname === "/api/persistent-sessions/sample-pas/instructions") return Response.json({ instructions: [] });
    if (url.pathname === "/api/sessions/sample-pas/timeline") return Response.json({ messages: [], next_cursor: null });
    if (method === "PUT") {
      calls.push({ method, body });
      resource.display_name = body.display_name;
      return Response.json({ session: resource, model_change: "none" });
    }
    throw new Error(`Unexpected request: ${method} ${url.pathname}`);
  };

  await act(async () => root.render(<PersistentSessionsTab request={listed(request, resource)} assignment={assignment} initialPersistentSessionId="sample-pas" />));
  await settle();
  const nameInput = [...document.body.querySelectorAll<HTMLInputElement>("input")].find((input) => input.closest("[data-testid=config-field-row]")?.textContent?.includes("세션 이름"));
  expect(nameInput).toBeDefined();
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(nameInput, "수정한 검수 세션");
    nameInput!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const save = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "변경 저장");
  await act(async () => save?.click());
  await settle();

  expect(calls).toEqual([{
    method: "PUT",
    body: { display_name: "수정한 검수 세션", settings: { default_model: { model_preset: "sample-opus", reasoning_effort: null }, show_work_details: false } },
  }]);
  expect(document.body.textContent).toContain("수정한 검수 세션");
});

it("cancels instruction editing with Escape and keeps the saved text", async () => {
  const resource = makeSession();
  const instruction = {
    id: "instruction-1",
    text: "간결하게 답합니다.",
    source_turns: ["T195"],
    created_at: "2026-10-06T10:00:00.000Z",
    updated_at: "2026-10-06T11:00:00.000Z",
    origin: "user",
  };
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input), "https://sample.invalid");
    if (url.pathname === "/api/persistent-sessions/sample-pas/instructions") return Response.json({ instructions: [instruction] });
    throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${url.pathname}`);
  };

  await act(async () => root.render(<PersistentSessionsTab request={listed(request, resource)} assignment={assignment} initialPersistentSessionId="sample-pas" />));
  await settle();
  click("수정");

  const editInput = document.querySelector<HTMLInputElement>('input[aria-label="지속 지시 수정"]')!;
  await act(async () => editInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));

  expect(document.querySelector('input[aria-label="지속 지시 수정"]')).toBeNull();
  expect(document.body.textContent).toContain("간결하게 답합니다.");
});

it("opens the requested session and draws all five sections in the settings dialog order", async () => {
  const resource = makeSession();
  const instruction = {
    id: "instruction-1",
    text: "간결하게 답합니다.",
    source_turns: ["T195"],
    created_at: "2026-10-06T10:00:00.000Z",
    updated_at: "2026-10-06T11:00:00.000Z",
    origin: "user",
  };
  let storyRequests = 0;
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input), "https://sample.invalid");
    if (url.pathname === "/api/persistent-sessions/sample-pas/instructions") return Response.json({ instructions: [instruction] });
    if (url.pathname === "/api/sessions/sample-pas/story") {
      storyRequests += 1;
      return Response.json({ highlight: null, narrative: "부분 줄거리", unfolded_turn_summaries: [], narrative_through_event_id: null, fold_count: 0, updated_at: null });
    }
    throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${url.pathname}`);
  };

  await act(async () => root.render(<PersistentSessionsTab request={listed(request, resource)} assignment={assignment} initialPersistentSessionId="sample-pas" />));
  await settle();

  // 목록이 아니라 요청한 세션의 상세가 열려 있다.
  expect(document.querySelector("[data-testid=persistent-sessions-tab] h3.text-base")?.textContent).toBe("검수 세션");
  expect([...document.body.querySelectorAll("[data-testid=persistent-session-settings-sections] > section")].map((section) => section.getAttribute("aria-label"))).toEqual([
    "지속 지시", "계정과 모델", "표시와 모션", "기록", "세션 스토리",
  ]);
  const section = (label: string) => document.querySelector<HTMLElement>(`[data-testid=persistent-session-settings-sections] > section[aria-label="${label}"]`)!;
  expect(section("지속 지시").textContent).toContain("이 세션에 계속 적용됩니다.");
  expect(section("지속 지시").textContent).toContain("T195");
  expect(section("계정과 모델").textContent).toContain("세션 이름");
  expect(section("계정과 모델").textContent).toContain("변경 저장");
  expect([...section("표시와 모션").querySelectorAll("[role=switch]")]).toHaveLength(6);
  expect(section("세션 스토리").textContent).toContain("부분 줄거리");
  expect(storyRequests).toBe(1);
  expect(document.body.textContent).not.toContain("세션 추가");
});

it("notifies the outer window with the saved session and keeps the list row in step", async () => {
  const resource = makeSession();
  const saved: PersistentSession[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input), "https://sample.invalid");
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    if (url.pathname === "/api/persistent-sessions/sample-pas/instructions") return Response.json({ instructions: [] });
    if (method === "PUT") {
      resource.display_name = body.display_name;
      return Response.json({ session: { ...resource }, model_change: "none" });
    }
    throw new Error(`Unexpected request: ${method} ${url.pathname}`);
  };
  await act(async () => root.render(<PersistentSessionsTab request={listed(request, resource)} assignment={assignment} initialPersistentSessionId="sample-pas" onSessionSaved={(session) => saved.push(session)} />));
  await settle();
  const nameInput = [...document.body.querySelectorAll<HTMLInputElement>("input")].find((input) => input.getAttribute("aria-label") === "세션 이름")!;
  await setInput(nameInput, "바뀐 표시 이름");
  click("변경 저장");
  await settle();

  expect(saved.map((session) => session.display_name)).toEqual(["바뀐 표시 이름"]);
  expect(document.querySelector("[data-testid=persistent-sessions-tab] aside")?.textContent).toContain("바뀐 표시 이름");
  expect(useDashboardStore.getState().persistentSessionDisplaySettings?.sessionId).toBe("sample-pas");
});

it("leaves nothing selected when the requested session is not in the list", async () => {
  const resource = makeSession();
  const request: typeof fetch = async (input, init) => { throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${String(input)}`); };
  await act(async () => root.render(<PersistentSessionsTab request={listed(request, resource)} assignment={assignment} initialPersistentSessionId="missing" />));
  await settle();
  expect(document.querySelector("[data-testid=persistent-session-settings-sections]")).toBeNull();
  expect(document.body.textContent).toContain("새 영구 에이전트 세션");
});

it("cancels an instruction draft without a request and closes a failed submission with its text retained", async () => {
  const resource = makeSession();
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input), "https://sample.invalid");
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ method, path: url.pathname, body });
    if (url.pathname === "/api/persistent-sessions/sample-pas" && method === "GET") return Response.json({ session: resource });
    if (url.pathname === "/api/persistent-sessions/sample-pas/instructions" && method === "GET") return Response.json({ instructions: [] });
    if (url.pathname === "/api/sessions/sample-pas/timeline") return Response.json({ messages: [], next_cursor: null });
    if (url.pathname === "/api/persistent-sessions/sample-pas/instructions" && method === "POST") return Response.json({ error: { message: "예시 저장 실패" } }, { status: 503 });
    throw new Error(`Unexpected request: ${method} ${url.pathname}`);
  };

  await act(async () => root.render(<PersistentSessionsTab request={listed(request, resource)} assignment={assignment} initialPersistentSessionId="sample-pas" />));
  await settle();
  click("지시 추가");
  await setInput(document.querySelector<HTMLInputElement>('[aria-label="새 지속 지시"]')!, "취소할 초안");
  click("취소");
  expect(document.querySelector('[aria-label="새 지속 지시"]')).toBeNull();
  expect(calls.filter((call) => call.method === "POST")).toHaveLength(0);

  click("지시 추가");
  const addInput = document.querySelector<HTMLInputElement>('[aria-label="새 지속 지시"]')!;
  await setInput(addInput, "실패해도 남을 초안");
  click("추가");
  await settle();
  expect(document.querySelector<HTMLInputElement>('[aria-label="새 지속 지시"]')?.value).toBe("실패해도 남을 초안");
  expect(document.body.textContent).toContain("추가 실패: 예시 저장 실패");
  expect(calls.filter((call) => call.method === "POST").map((call) => call.body)).toEqual([{ text: "실패해도 남을 초안" }]);
});

it("closes the add form only after the instruction is acknowledged", async () => {
  const resource = makeSession();
  let release!: () => void;
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input), "https://sample.invalid");
    const method = init?.method ?? "GET";
    if (url.pathname === "/api/persistent-sessions/sample-pas" && method === "GET") return Response.json({ session: resource });
    if (url.pathname === "/api/persistent-sessions/sample-pas/instructions" && method === "GET") return Response.json({ instructions: [] });
    if (url.pathname === "/api/sessions/sample-pas/timeline") return Response.json({ messages: [], next_cursor: null });
    if (url.pathname === "/api/persistent-sessions/sample-pas/instructions" && method === "POST") return await new Promise<Response>((resolve) => {
      release = () => resolve(Response.json({ instruction: {
        id: "instruction-created",
        text: "저장 확인 뒤 닫힐 지시",
        source_turns: [],
        created_at: "2026-10-08T00:00:00.000Z",
        updated_at: "2026-10-08T00:00:00.000Z",
        origin: "user",
      } }));
    });
    throw new Error(`Unexpected request: ${method} ${url.pathname}`);
  };

  await act(async () => root.render(<PersistentSessionsTab request={listed(request, resource)} assignment={assignment} initialPersistentSessionId="sample-pas" />));
  await settle();
  click("지시 추가");
  await setInput(document.querySelector<HTMLInputElement>('[aria-label="새 지속 지시"]')!, "저장 확인 뒤 닫힐 지시");
  click("추가");
  await settle();
  expect(document.querySelector<HTMLInputElement>('[aria-label="새 지속 지시"]')?.value).toBe("저장 확인 뒤 닫힐 지시");

  await act(async () => release());
  await settle();
  expect(document.querySelector('[aria-label="새 지속 지시"]')).toBeNull();
  expect(document.body.textContent).toContain("저장 확인 뒤 닫힐 지시");
});

it("saves the usage display mode after acknowledgement and keeps the old selection on failure", async () => {
  let resource = makeSession();
  const calls: Array<{ method: string; body: unknown }> = [];
  let release!: () => void;
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input), "https://sample.invalid");
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    if (url.pathname === "/api/persistent-sessions/sample-pas" && method === "GET") return Response.json({ session: resource });
    if (url.pathname === "/api/persistent-sessions/sample-pas/instructions") return Response.json({ instructions: [] });
    if (url.pathname === "/api/sessions/sample-pas/timeline") return Response.json({ messages: [], next_cursor: null });
    if (method === "PUT") {
      calls.push({ method, body });
      return await new Promise<Response>((resolve) => {
        release = () => {
          resource = { ...resource, settings: { ...resource.settings, turn_usage_mode: body.settings.turn_usage_mode, show_turn_usage: body.settings.turn_usage_mode !== "hidden" } };
          resolve(Response.json({ session: resource, model_change: "none" }));
        };
      });
    }
    throw new Error(`Unexpected request: ${method} ${url.pathname}`);
  };

  await act(async () => root.render(<PersistentSessionsTab request={listed(request, resource)} assignment={assignment} initialPersistentSessionId="sample-pas" />));
  await settle();
  const row = [...document.body.querySelectorAll<HTMLElement>("[data-testid=config-field-row]")].find((item) => item.textContent?.includes("턴 끝 사용량"))!;
  const buttons = [...row.querySelectorAll<HTMLButtonElement>("button")];
  expect(buttons.map((button) => button.textContent?.trim())).toEqual(["접어서", "펼쳐서", "숨김"]);
  expect(buttons.map((button) => button.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);
  act(() => buttons[1]?.click());
  expect(calls).toEqual([{ method: "PUT", body: { settings: { turn_usage_mode: "expanded" } } }]);
  expect(buttons.map((button) => button.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);
  await act(async () => release());
  await settle();
  expect(buttons.map((button) => button.getAttribute("aria-pressed"))).toEqual(["false", "true", "false"]);
  expect(useDashboardStore.getState().persistentSessionDisplaySettings?.turnUsageMode).toBe("expanded");
});

it("names the selected session and displays the read-only agent value without repeated explanation", async () => {
  const resource = makeSession();
  const request: typeof fetch = async (input) => {
    const url = new URL(String(input), "https://sample.invalid");
    if (url.pathname === "/api/persistent-sessions/sample-pas") return Response.json({ session: resource });
    if (url.pathname === "/api/persistent-sessions/sample-pas/instructions") return Response.json({ instructions: [] });
    if (url.pathname === "/api/sessions/sample-pas/timeline") return Response.json({ messages: [], next_cursor: null });
    if (url.pathname === "/api/nodes/sample-node/model-presets") return Response.json({ model_presets: [] });
    throw new Error(`Unexpected request: ${url.pathname}`);
  };

  await act(async () => root.render(<PersistentSessionsTab request={listed(request, resource)} assignment={assignment} initialPersistentSessionId="sample-pas" />));
  await settle();

  expect(document.querySelector("[data-testid=persistent-sessions-tab] h3.text-base")?.textContent).toBe("검수 세션");
  const accountRows = [...document.body.querySelectorAll<HTMLElement>("[data-testid=config-field-row]")];
  const agentRow = accountRows.find((row) => row.textContent?.includes("에이전트"));
  expect(agentRow?.querySelector('[data-testid="config-field-value"]')?.textContent).toBe("라온빈");
  expect(agentRow?.querySelector("input")).toBeNull();
  expect(agentRow?.textContent).not.toContain("만든 뒤에는 바꿀 수 없습니다.");
  expect(document.body.textContent).not.toContain("만든 뒤에는 바꿀 수 없습니다.");
});

it("shows a failed instruction edit beside its retained draft and save controls", async () => {
  const resource = makeSession();
  const instruction = {
    id: "instruction-edit-failure",
    text: "저장에 실패할 지시",
    source_turns: ["T195"],
    created_at: "2026-10-06T10:00:00.000Z",
    updated_at: "2026-10-06T11:00:00.000Z",
    origin: "agent",
  };
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input), "https://sample.invalid");
    const method = init?.method ?? "GET";
    if (url.pathname === "/api/persistent-sessions/sample-pas" && method === "GET") return Response.json({ session: resource });
    if (url.pathname === "/api/persistent-sessions/sample-pas/instructions" && method === "GET") return Response.json({ instructions: [instruction] });
    if (url.pathname === "/api/sessions/sample-pas/timeline") return Response.json({ messages: [], next_cursor: null });
    if (url.pathname === "/api/nodes/sample-node/model-presets") return Response.json({ model_presets: [] });
    if (url.pathname === `/api/persistent-sessions/sample-pas/instructions/${instruction.id}` && method === "PUT") {
      return Response.json({ error: { code: "NODE_UNAVAILABLE", message: "예시 편집 저장 실패" } }, { status: 503 });
    }
    throw new Error(`Unexpected request: ${method} ${url.pathname}`);
  };

  await act(async () => root.render(<PersistentSessionsTab request={listed(request, resource)} assignment={assignment} initialPersistentSessionId="sample-pas" />));
  await settle();
  const row = document.querySelector<HTMLElement>('[data-testid="persistent-instruction-row"]')!;
  click("수정");
  const input = row.querySelector<HTMLInputElement>('[aria-label="지속 지시 수정"]')!;
  await setInput(input, "저장 재시도할 편집 초안");
  click("저장");
  await settle();

  expect(row.querySelector('[role="alert"]')?.textContent).toContain("저장 실패: 예시 편집 저장 실패");
  expect(row.querySelector<HTMLInputElement>('[aria-label="지속 지시 수정"]')?.value).toBe("저장 재시도할 편집 초안");
  expect([...row.querySelectorAll<HTMLButtonElement>("button")].some((button) => button.textContent === "저장")).toBe(true);
  expect(document.body.querySelectorAll('[role="alert"]')).toHaveLength(1);
});

async function settle() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

async function setInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function DraftPreservationHarness({ resource: initialResource, request }: { resource: PersistentSession; request: typeof fetch }) {
  const [resource, setResource] = useState(initialResource);
  const [section, setSection] = useState<"account" | "display">("account");
  const api = useMemo(() => createPersistentSessionsApi(request), [request]);
  const details = usePersistentSessionDetailsController({ resource, api, onSaved: (session) => { setResource(session); useDashboardStore.getState().setPersistentSessionDisplaySettings(session.session_id, session.settings); } });
  return <>
    <button type="button" onClick={() => details.onFieldChange("modelPreset", "sample-sol")}>모델 초안 선택</button>
    <button type="button" onClick={() => setSection("account")}>계정과 모델</button>
    <button type="button" onClick={() => setSection("display")}>표시와 모션</button>
    <PersistentSessionDetails
      resource={resource}
      draft={details.draft}
      pending={details.pending}
      savingDisplayField={details.savingDisplayField}
      error={details.error}
      errorScope={details.errorScope}
      section={section}
      immediateDisplaySave
      modelPresetCatalog={modelPresetCatalog}
      listAgents={api.listAgents}
      onFieldChange={details.onFieldChange}
      onSave={() => { void details.save(); }}
    />
  </>;
}

function click(label: string) {
  const button = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === label);
  if (!button) throw new Error(`Button not found: ${label}`);
  act(() => button.click());
}

function switchFor(label: string) {
  const row = [...document.body.querySelectorAll<HTMLElement>("[data-testid=config-field-row]")]
    .find((element) => element.textContent?.includes(label));
  return row?.querySelector<HTMLButtonElement>("[role=switch]");
}

function makeSession(): PersistentSession {
  return {
  session_id: "sample-pas",
  display_name: "검수 세션",
  node_id: "sample-node",
  folder_id: "sample-folder",
  agent_id: "agent-q",
  agent_name: "라온빈",
  persistent: true,
  settings: {
    default_model: { model_preset: "sample-opus", reasoning_effort: null },
    fallback_models: [],
    show_generation_separator: true,
    show_character: true,
    animate_character: true,
    show_jev_candidates: true,
    turn_usage_mode: "collapsed",
    show_turn_usage: true,
  },
  runtime: {
    current_model: { model_preset: "sample-sol", reasoning_effort: "high", model: "sample-sol-model" },
    pending: { target_model_preset: "sample-opus", target_reasoning_effort: null },
  },
  };
}

const modelPresetCatalog = {
  status: "ready" as const,
  nodeId: "sample-node",
  presets: [
    { id: "sample-opus", label: "Opus", backend: "claude", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false },
    { id: "sample-sol", label: "Quebec", backend: "codex", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false },
  ],
};

const assignment = { modelPresetCatalog } as unknown as AssignmentData;

/**
 * 설정 탭은 먼저 영구 세션 목록을 읽고 그 안에서 세션을 고른다. 각 시험의 전송에 목록과 줄거리 기본 응답을 더한다.
 * 시험이 직접 처리하는 요청은 그 응답을 쓰고, 처리하지 않은(던진) 줄거리·모델·타임라인 읽기만 빈 응답으로 받는다.
 */
function listed(inner: typeof fetch, resource: PersistentSession): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input), "https://sample.invalid");
    const method = init?.method ?? "GET";
    if (url.pathname === "/api/persistent-sessions" && method === "GET") {
      return Response.json({
        sessions: [resource],
        total: 1,
        create_defaults: { node_id: "sample-node", preferred_agent_id: "agent-q", settings: resource.settings, initial_instruction: "", unavailable_reason: null },
      });
    }
    try {
      return await inner(input, init);
    } catch (caught) {
      if (url.pathname === "/api/sessions/sample-pas/story" && method === "GET") {
        return Response.json({ highlight: null, narrative: null, unfolded_turn_summaries: [], narrative_through_event_id: null, fold_count: 0, updated_at: null });
      }
      if (url.pathname === "/api/nodes/sample-node/model-presets" && method === "GET") return Response.json({ model_presets: [] });
      if (url.pathname === "/api/sessions/sample-pas/timeline" && method === "GET") return Response.json({ messages: [], next_cursor: null });
      throw caught;
    }
  };
}
