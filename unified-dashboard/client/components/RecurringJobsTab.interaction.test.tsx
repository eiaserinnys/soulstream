/**
 * @vitest-environment jsdom
 */

import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const shared = vi.hoisted(() => ({ openSession: vi.fn() }));

vi.mock("@seosoyoung/soul-ui", async () => {
  const React = await import("react");
  return {
    useSystemTimezone: () => "Asia/Tokyo",
    Button: ({ children, variant: _variant, size: _size, ...props }: any) => React.createElement("button", props, children),
    Input: ({ size: _size, ...props }: any) => React.createElement("input", props),
    FrameLoading: ({ label }: any) => React.createElement("p", { role: "status" }, label),
    NewSessionFolderSelector: ({ folders, selectedFolderId, onFolderChange, label }: any) => React.createElement(
      "label",
      null,
      label,
      React.createElement("select", {
        "aria-label": label,
        value: selectedFolderId ?? "",
        onChange: (event: any) => onFolderChange(event.target.value || null),
      }, [React.createElement("option", { key: "empty", value: "" }, "폴더를 선택하세요"), ...folders.map((folder: any) => React.createElement("option", { key: folder.id, value: folder.id }, folder.name))]),
    ),
    Select: ({ children }: any) => React.createElement(React.Fragment, null, children),
    SelectTrigger: ({ children }: any) => React.createElement("button", { type: "button" }, children),
    SelectPopup: ({ children }: any) => React.createElement("div", null, children),
    SelectItem: ({ children }: any) => React.createElement("div", null, children),
    useDashboardStore: (selector: any) => selector({
      catalog: { folders: [{ id: "folder-a", name: "음악" }] },
      setActiveSession: shared.openSession,
    }),
    useFolderCardStore: (selector: any) => selector({
      overview: { snapshot: { tasks: [] } },
      loadOverview: async () => undefined,
    }),
  };
});

vi.mock("../v3/AgentNodeAssignmentFields", async () => {
  const React = await import("react");
  return {
    AgentNodeAssignmentFields: ({ nodeId, agentId, onNodeIdChange, onAgentIdChange }: any) => React.createElement(
      "div",
      null,
      React.createElement("input", { "aria-label": "노드", value: nodeId, onChange: (event: any) => onNodeIdChange(event.target.value) }),
      React.createElement("input", { "aria-label": "에이전트", value: agentId, onChange: (event: any) => onAgentIdChange(event.target.value) }),
    ),
  };
});

import { RecurringJobsTab } from "./RecurringJobsTab";
import { RecurringScheduleEditor } from "./RecurringScheduleEditor";
import { defaultRecurringSchedule } from "../lib/recurring-schedule";

describe("RecurringJobsTab lifecycle", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  afterEach(() => {
    if (root) flushSync(() => root?.unmount());
    container?.remove();
    document.body.innerHTML = "";
    root = undefined;
    container = undefined;
    shared.openSession.mockReset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it("keeps busy actions focusable and rejects repeated saves, while archived actions remain disabled", async () => {
    let finishSave!: (response: Response) => void;
    let archived = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.endsWith("/runs?limit=50")) return json({ runs: [] });
      if (init?.method === "PATCH") return new Promise<Response>((resolve) => { finishSave = resolve; });
      return json({ jobs: [recurringJob(archived ? { archived_at: "2026-09-22T00:00:00Z" } : {})] });
    });
    vi.stubGlobal("fetch", fetchMock);
    await renderTab();
    await waitFor(() => expect(buttonContaining("음악 추천")).toBeDefined());
    flushSync(() => buttonContaining("음악 추천")?.click());
    clickButton("변경 저장");
    for (const label of ["지금 실행", "일시정지", "보관", "다음 5회 보기", "저장 중..."]) {
      expect(button(label)?.getAttribute("aria-disabled")).toBe("true");
      expect(button(label)?.disabled).toBe(false);
    }
    clickButton("저장 중...");
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(1);
    finishSave(json({ job: recurringJob() }));
    await waitFor(() => expect(button("변경 저장")?.getAttribute("aria-disabled")).toBe("false"));
    archived = true;
    clickButton("새로고침");
    await waitFor(() => expect(button("지금 실행")?.disabled).toBe(true));
    for (const label of ["지금 실행", "보관", "변경 저장"]) expect(button(label)?.disabled).toBe(true);
  });

  it("shows a loading status until the first list request succeeds, and keeps the list on refresh", async () => {
    let resolveList!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { resolveList = resolve; })));
    await renderTab();
    expect(document.body.querySelector('[role="status"]')?.textContent).toContain("불러오는 중");
    expect(document.body.textContent).not.toContain("활성");
    expect(document.body.textContent).not.toContain("없음");
    resolveList(json({ jobs: [recurringJob()] }));
    await waitFor(() => expect(buttonContaining("음악 추천")).toBeDefined());
    clickButton("새로고침");
    expect(buttonContaining("음악 추천")).toBeDefined();
    expect(document.body.querySelector('[role="status"]')).toBeNull();
    resolveList(json({ jobs: [recurringJob()] }));
    await settle();
  });

  it("places save and preview failures below their buttons, while run failures stay at the top", async () => {
    vi.stubGlobal("crypto", { randomUUID: () => "test-id" });
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.endsWith("/runs?limit=50")) return json({ runs: [] });
      if (path.endsWith("/run")) return json({ detail: "실행 실패" }, 500);
      if (path.endsWith("/preview")) return json({ detail: "미리보기 실패" }, 500);
      if (init?.method === "PATCH") return json({ detail: "저장 실패" }, 500);
      return json({ jobs: [recurringJob()] });
    }));
    await renderTab();
    await waitFor(() => expect(buttonContaining("음악 추천")).toBeDefined());
    flushSync(() => buttonContaining("음악 추천")?.click());
    setInput("오프라인 허용 초", "0");
    clickButton("변경 저장");
    await waitFor(() => expect(document.body.textContent).toContain("오프라인 허용 초는 1 이상의 정수여야 합니다."));
    expect(document.body.querySelector('[role="alert"]')?.previousElementSibling?.contains(button("변경 저장")!)).toBe(true);
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
    setInput("오프라인 허용 초", "1800");
    clickButton("변경 저장");
    await waitFor(() => expect(document.body.textContent).toContain("저장 실패"));
    const saveAlert = document.body.querySelector('[role="alert"]')!;
    expect(button("변경 저장")!.compareDocumentPosition(saveAlert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(saveAlert.previousElementSibling?.contains(button("변경 저장")!)).toBe(true);
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(2));
    clickButton("변경 저장");
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(3));
    clickButton("다음 5회 보기");
    await waitFor(() => expect(document.body.textContent).toContain("미리보기 실패"));
    expect(document.body.querySelector('[role="alert"]')?.previousElementSibling?.contains(button("변경 저장")!)).toBe(true);
    clickButton("새 작업");
    expect(document.body.querySelector('[role="alert"]')).toBeNull();
    flushSync(() => buttonContaining("음악 추천")?.click());
    clickButton("지금 실행");
    await waitFor(() => expect(document.body.textContent).toContain("실행 실패"));
    const runAlert = document.body.querySelector('[role="alert"]')!;
    expect(runAlert.previousElementSibling?.tagName).toBe("HEADER");
    expect(document.body.querySelectorAll('[role="alert"]')).toHaveLength(1);
  });

  it("clears a failed list load on refresh and shows a new failure", async () => {
    let fail = true;
    vi.stubGlobal("fetch", vi.fn(async () => fail ? json({ detail: "목록 실패" }, 500) : json({ jobs: [] })));
    await renderTab();
    await waitFor(() => expect(document.body.querySelector('[role="alert"]')).not.toBeNull());
    expect(document.body.textContent).not.toContain("활성");
    expect(document.body.textContent).not.toContain("없음");
    fail = false;
    clickButton("새로고침");
    await waitFor(() => {
      expect(document.body.querySelector('[role="alert"]')).toBeNull();
      expect(document.body.textContent).toContain("활성");
      expect(document.body.textContent).toContain("없음");
    });
    fail = true;
    clickButton("새로고침");
    await waitFor(() => expect(document.body.querySelector('[role="alert"]')).not.toBeNull());
    expect(document.body.textContent).not.toContain("활성");
    expect(document.body.textContent).not.toContain("없음");
  });

  it("keeps the empty list visible when saving fails", async () => {
    vi.stubGlobal("crypto", { randomUUID: () => "save-failure" });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST" && String(input) === "/api/recurring-jobs") return json({ detail: "저장 실패" }, 500);
      return json({ jobs: [] });
    }));
    await renderTab();
    await waitFor(() => expect(document.body.textContent).toContain("활성"));
    setInput("작업 이름", "작업");
    setInput("작업 내용", "실행 내용");
    setInput("노드", "node-a");
    setInput("에이전트", "agent-a");
    setSelect("결과 폴더", "folder-a");
    clickButton("반복 작업 생성");
    await waitFor(() => expect(document.body.querySelector('[role="alert"]')).not.toBeNull());
    expect(document.body.textContent).toContain("활성");
    expect(document.body.textContent).toContain("없음");
  });

  it("toggles monthly dates in sorted order and saves their cron expression", async () => {
    let saved: Record<string, unknown> | undefined;
    vi.stubGlobal("crypto", { randomUUID: () => "monthly-id" });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/recurring-jobs?include_archived=true") return json({ jobs: [] });
      if (path === "/api/recurring-jobs" && init?.method === "POST") {
        saved = JSON.parse(String(init.body));
        return json({ job: recurringJob() });
      }
      if (path.endsWith("/runs?limit=50")) return json({ runs: [] });
      throw new Error(`unexpected request ${path}`);
    }));
    await renderTab();
    setInput("작업 이름", "월간 보고");
    setInput("작업 내용", "보고서를 작성한다.");
    setInput("노드", "node-a");
    setInput("에이전트", "agent-a");
    setSelect("결과 폴더", "folder-a");
    setSelect("반복 주기", "monthly");
    const group = document.body.querySelector('[role="group"][aria-label="매월 날짜"]')!;
    expect(group).not.toBeNull();
    const day = (number: number) => [...group.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent === String(number))!;
    expect(day(1).getAttribute("aria-pressed")).toBe("true");
    flushSync(() => day(15).click());
    flushSync(() => day(5).click());
    flushSync(() => day(1).click());
    expect(day(1).getAttribute("aria-pressed")).toBe("false");
    expect(day(5).getAttribute("aria-pressed")).toBe("true");
    clickButton("반복 작업 생성");
    await waitFor(() => expect(saved?.schedule_expressions).toEqual(["0 9 5,15 * *"]));
  });

  it("emits monthly dates in ascending order when a date is toggled", () => {
    const onChange = vi.fn();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    flushSync(() => root?.render(createElement(RecurringScheduleEditor, {
      value: { ...defaultRecurringSchedule(), mode: "monthly", monthDays: [15, 1] }, onChange,
    })));
    const group = container.querySelector('[role="group"][aria-label="매월 날짜"]')!;
    const day = [...group.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent === "5")!;
    flushSync(() => day.click());
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ monthDays: [1, 5, 15] }));
    flushSync(() => root?.render(createElement(RecurringScheduleEditor, {
      value: { ...defaultRecurringSchedule(), mode: "weekly" }, onChange,
    })));
    const monday = [...container.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent === "월")!;
    expect(monday.getAttribute("aria-pressed")).toBe("true");
  });

  it("registers, edits, pauses, resumes, refreshes, and opens the durable run session", async () => {
    let job: Record<string, any> | null = null;
    const requests: Array<{ path: string; method: string; body?: Record<string, unknown> }> = [];
    const run = {
      run_id: "run-1", job_id: "job-1", trigger: "scheduled", scheduled_for: "2026-09-22T00:00:00.000Z",
      session_id: "session-1", state: "completed", reason_code: null, reason_message: null, job_snapshot: {},
      created_at: "2026-09-22T00:00:00.000Z", started_at: null, finished_at: null, updated_at: "2026-09-22T00:00:00.000Z",
    };
    const skippedRun = {
      ...run,
      run_id: "run-skipped",
      session_id: "reserved-but-not-created",
      state: "skipped_late",
      reason_code: "LATE_RUN_WINDOW_EXPIRED",
      reason_message: "The occurrence exceeded its execution eligibility window before any session was sent.",
    };
    const beforeSendFailure = {
      ...run,
      run_id: "run-before-send",
      session_id: "never-created",
      state: "error",
      reason_code: "CREATE_SESSION_BEFORE_SEND_FAILED",
      reason_message: "The node was unavailable before the create_session command was sent.",
    };
    const afterSendFailure = {
      ...run,
      run_id: "run-after-send",
      session_id: "possibly-created",
      state: "error",
      reason_code: "CREATE_SESSION_REJECTED",
      reason_message: "The node returned an error after the request was sent; check the fixed session ID.",
    };
    vi.stubGlobal("crypto", { randomUUID: () => "test-id" });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined;
      requests.push({ path, method, body });
      if (path.endsWith("/runs?limit=50")) return json({ runs: job ? [run, skippedRun, beforeSendFailure, afterSendFailure] : [] });
      if (path === "/api/recurring-jobs?include_archived=true") return json({ jobs: job ? [job] : [] });
      if (path === "/api/recurring-jobs" && method === "POST") {
        job = {
          ...body, job_id: "job-1", version: 1, archived_at: null, next_run_at: "2026-09-22T00:00:00.000Z",
          created_at: "2026-09-21T00:00:00.000Z", updated_at: "2026-09-21T00:00:00.000Z",
        };
        return json({ job });
      }
      if (path === "/api/recurring-jobs/job-1" && method === "PATCH") {
        job = { ...job, ...body, version: Number(job?.version ?? 0) + 1 };
        return json({ job });
      }
      if (path === "/api/recurring-jobs/job-1/archive" && method === "POST") {
        job = {
          ...job,
          enabled: false,
          archived_at: "2026-09-22T00:01:00.000Z",
          version: Number(job?.version ?? 0) + 1,
        };
        return json({ job });
      }
      throw new Error(`unexpected request ${method} ${path}`);
    }));

    await renderTab();
    setInput("작업 이름", "음악 추천");
    setInput("작업 내용", "기존 음악 추천 지시문을 실행한다.");
    setInput("노드", "node-m");
    setInput("에이전트", "agent-s");
    setSelect("결과 폴더", "folder-a");
    clickButton("반복 작업 생성");
    await waitFor(() => {
      if (!requests.some((request) => request.method === "POST" && request.path === "/api/recurring-jobs")) {
        throw new Error(document.body.textContent ?? "POST 요청이 시작되지 않았습니다.");
      }
    });

    const create = requests.find((request) => request.method === "POST" && request.path === "/api/recurring-jobs");
    expect(create?.body).toMatchObject({
      schedule_expressions: ["0 9 * * 1-5"],
      folderId: "folder-a",
    });
    expect(document.body.textContent).not.toContain("결과 폴더 ID");
    expect(document.body.textContent).not.toContain("결과 컨테이너 ID");

    await waitFor(() => expect(document.body.textContent).toContain("변경 저장"));
    setInput("작업 이름", "음악 추천 수정");
    clickButton("변경 저장");
    await waitFor(() => expect(requests.some((request) => request.method === "PATCH" && request.body?.name === "음악 추천 수정")).toBe(true));
    await waitFor(() => expect(button("일시정지")?.getAttribute("aria-disabled")).toBe("false"));
    clickButton("일시정지");
    await waitFor(() => expect(document.body.textContent).toContain("재개"));
    await waitFor(() => expect(button("재개")?.getAttribute("aria-disabled")).toBe("false"));
    clickButton("재개");
    await waitFor(() => expect(document.body.textContent).toContain("일시정지"));
    clickButton("새로고침");
    await waitFor(() => expect(requests.filter((request) => request.path.endsWith("/runs?limit=50")).length).toBeGreaterThan(1));
    clickButton("세션 열기");
    expect(shared.openSession).toHaveBeenCalledWith("session-1");
    clickButton("고정 세션 열기");
    expect(shared.openSession).toHaveBeenCalledWith("possibly-created");
    const unavailable = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button"))
      .filter((candidate) => candidate.textContent === "세션 없음");
    expect(unavailable).toHaveLength(2);
    expect(unavailable.every((candidate) => candidate.disabled)).toBe(true);
    expect(document.body.textContent).toContain("before any session was sent");
    expect(document.body.textContent).toContain("before the create_session command was sent");
    expect(document.body.textContent).toContain("check the fixed session ID");
    await waitFor(() => expect(button("보관")?.getAttribute("aria-disabled")).toBe("false"));
    clickButton("보관");
    expect(window.confirm).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(requests.some((request) => request.method === "POST" && request.path === "/api/recurring-jobs/job-1/archive")).toBe(true));
    await waitFor(() => expect(document.body.textContent).toContain("보관됨"));
  });

  it("creates and displays a once job from a local date-time without recurring controls", async () => {
    let job: Record<string, any> | null = null;
    const requests: Array<{ path: string; method: string; body?: Record<string, unknown> }> = [];
    vi.stubGlobal("crypto", { randomUUID: () => "once-id" });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined;
      requests.push({ path, method, body });
      if (path === "/api/recurring-jobs/preview" && method === "POST") {
        return json({ nextRuns: ["2026-10-02T00:00:00.000Z"] });
      }
      if (path === "/api/recurring-jobs?include_archived=true") return json({ jobs: job ? [job] : [] });
      if (path.endsWith("/runs?limit=50")) return json({ runs: [] });
      if (path === "/api/recurring-jobs" && method === "POST") {
        job = {
          ...body,
          schedule_kind: "once",
          schedule_expressions: [],
          run_at: body?.run_at,
          job_id: "job-once",
          version: 1,
          archived_at: null,
          next_run_at: body?.run_at,
          created_at: "2026-09-28T00:00:00.000Z",
          updated_at: "2026-09-28T00:00:00.000Z",
        };
        return json({ job });
      }
      throw new Error(`unexpected request ${method} ${path}`);
    }));

    await renderTab();
    clickButton("다음 5회 보기");
    await waitFor(() => expect(document.body.textContent).toContain("다음 5회"));
    await waitFor(() => expect(button("다음 5회 보기")?.getAttribute("aria-disabled")).toBe("false"));
    setSelect("반복 주기", "once");
    expect(document.body.querySelector('[aria-label="실행 일시"]')).not.toBeNull();
    expect(document.body.querySelector('[aria-label="시간대"]')).toBeNull();
    expect(button("다음 5회 보기")).toBeUndefined();
    expect(document.body.textContent).not.toContain("다음 5회");
    setInput("작업 이름", "한 번만 알림");
    setInput("작업 내용", "내일 일정 확인");
    setInput("노드", "node-m");
    setInput("에이전트", "agent-s");
    setInput("실행 일시", "2026-10-01T09:00");
    setSelect("결과 폴더", "folder-a");
    clickButton("1회 예약 생성");

    const expectedRunAt = new Date("2026-10-01T09:00").toISOString();
    await waitFor(() => expect(requests.some((request) => request.method === "POST" && request.path === "/api/recurring-jobs")).toBe(true));
    const create = requests.find((request) => request.method === "POST" && request.path === "/api/recurring-jobs");
    expect(create?.body).toMatchObject({
      run_at: expectedRunAt,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      folderId: "folder-a",
    });
    expect(create?.body).not.toHaveProperty("schedule_expressions");
    await waitFor(() => expect(document.body.textContent).toContain("1회 ·"));
  });

  it("clears a selected once draft after a manual run deletes the job", async () => {
    let job: Record<string, any> | null = recurringJob({
      schedule_kind: "once",
      schedule_expressions: [],
      run_at: "2099-09-22T00:00:00.000Z",
      next_run_at: "2099-09-22T00:00:00.000Z",
    });
    let listCount = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/recurring-jobs?include_archived=true") {
        listCount += 1;
        return json({ jobs: listCount === 1 && job ? [job] : [] });
      }
      if (path.endsWith("/runs?limit=50")) return json({ runs: [] });
      if (path === "/api/recurring-jobs/job-1/run" && init?.method === "POST") {
        job = null;
        return json({ run: { run_id: "manual-run", job_id: "job-1", state: "running" } });
      }
      throw new Error(`unexpected request ${init?.method ?? "GET"} ${path}`);
    }));

    await renderTab();
    await waitFor(() => expect(buttonContaining("음악 추천")).toBeDefined());
    flushSync(() => buttonContaining("음악 추천")?.click());
    await waitFor(() => expect(button("지금 실행")?.getAttribute("aria-disabled")).toBe("false"));
    clickButton("지금 실행");

    await waitFor(() => expect(button("반복 작업 생성")).toBeDefined());
    expect((document.body.querySelector('[aria-label="작업 이름"]') as HTMLInputElement).value).toBe("");
    expect(listCount).toBeGreaterThanOrEqual(2);
  });

  it("shows a node-connected condition, hides the schedule editor, and omits schedule fields on save", async () => {
    let job: Record<string, any> | null = recurringJob({
      schedule_kind: "event",
      schedule_expressions: [],
      event_trigger: {
        type: "node_connected",
        node_id: "node-b",
        settle_seconds: 180,
        cooldown_seconds: 3600,
        repeat: false,
      },
      event_last_fired_at: null,
      next_run_at: null,
    });
    let listCount = 0;
    const requests: Array<{ path: string; method: string; body?: Record<string, unknown> }> = [];
    vi.stubGlobal("crypto", { randomUUID: () => "event-id" });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined;
      requests.push({ path, method, body });
      if (path === "/api/recurring-jobs?include_archived=true") {
        listCount += 1;
        return json({ jobs: job ? [job] : [] });
      }
      if (path.endsWith("/runs?limit=50")) return json({ runs: [] });
      if (path === "/api/recurring-jobs/job-1" && method === "PATCH") {
        job = { ...job, ...body, version: Number(job?.version ?? 0) + 1 };
        return json({ job });
      }
      if (path === "/api/recurring-jobs/job-1/run" && method === "POST") {
        return json({ run: { run_id: "event-run", job_id: "job-1", trigger: "event", state: "running" } });
      }
      throw new Error(`unexpected request ${method} ${path}`);
    }));

    await renderTab();
    await waitFor(() => expect(buttonContaining("음악 추천")).toBeDefined());
    expect(document.body.textContent).toContain("node-b가 붙으면 · 1회");
    flushSync(() => buttonContaining("음악 추천")?.click());
    await waitFor(() => expect(button("변경 저장")).toBeDefined());
    expect(document.body.querySelector('[data-testid="recurring-event-condition"]')?.textContent)
      .toContain("node-b가 붙으면 · 1회");
    expect(document.body.querySelector('[data-testid="recurring-schedule-editor"]')).toBeNull();
    expect(button("다음 5회 보기")).toBeUndefined();

    setInput("작업 이름", "이벤트 작업 수정");
    clickButton("변경 저장");
    await waitFor(() => expect(requests.some((request) =>
      request.method === "PATCH" && request.body?.name === "이벤트 작업 수정")).toBe(true));
    const patch = requests.find((request) => request.method === "PATCH");
    expect(patch?.body).not.toHaveProperty("schedule_expressions");
    expect(patch?.body).not.toHaveProperty("run_at");

    const listsBeforeRun = listCount;
    clickButton("지금 실행");
    await waitFor(() => expect(listCount).toBeGreaterThan(listsBeforeRun));
  });

  it("reloads the durable version after a save conflict without discarding the draft", async () => {
    const initial = recurringJob({ version: 4, name: "음악 추천" });
    const latest = recurringJob({ version: 5, name: "다른 사용자의 변경" });
    let listCount = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/recurring-jobs?include_archived=true") {
        listCount += 1;
        return json({ jobs: [listCount === 1 ? initial : latest] });
      }
      if (path.endsWith("/runs?limit=50")) return json({ runs: [] });
      if (path === "/api/recurring-jobs/job-1" && init?.method === "PATCH") {
        return json({ detail: "version conflict" }, 409);
      }
      throw new Error(`unexpected request ${init?.method ?? "GET"} ${path}`);
    }));

    await renderTab();
    await waitFor(() => expect(buttonContaining("음악 추천")).toBeDefined());
    flushSync(() => buttonContaining("음악 추천")?.click());
    await waitFor(() => expect(document.body.textContent).toContain("변경 저장"));
    setInput("작업 이름", "보존할 초안");
    clickButton("변경 저장");

    await waitFor(() => expect(document.body.textContent).toContain("다른 변경을 반영했습니다. 입력은 보존했습니다. 최신 버전으로 다시 저장하세요."));
    expect(document.body.querySelector('[role="alert"]')?.previousElementSibling?.contains(button("변경 저장")!)).toBe(true);
    expect((document.body.querySelector('[aria-label="작업 이름"]') as HTMLInputElement).value).toBe("보존할 초안");
    expect(listCount).toBeGreaterThanOrEqual(2);
  });

  async function renderTab() {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    flushSync(() => root?.render(createElement(RecurringJobsTab)));
    await settle();
  }
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function recurringJob(patch: Partial<Record<string, unknown>> = {}) {
  return {
    job_id: "job-1", name: "음악 추천", prompt: "기존 지시문", timezone: "Asia/Seoul",
    schedule_kind: "recurring", run_at: null,
    schedule_expressions: ["0 9 * * 1-5"], node_id: "node-a", agent_id: "agent-a", model_preset: null,
    folderId: "folder-a", late_run_window_seconds: 1_800,
    enabled: true, archived_at: null, next_run_at: "2026-09-22T00:00:00.000Z", version: 1,
    created_at: "2026-09-21T00:00:00.000Z", updated_at: "2026-09-21T00:00:00.000Z",
    ...patch,
  };
}

function setInput(label: string, value: string) {
  const input = document.body.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`);
  expect(input).not.toBeNull();
  flushSync(() => {
    const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(input, value);
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function setSelect(label: string, value: string) {
  const select = document.body.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
  expect(select).not.toBeNull();
  flushSync(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(select, value);
    select?.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function clickButton(label: string) {
  const target = button(label);
  expect(target).not.toBeUndefined();
  flushSync(() => target?.click());
}

function button(label: string): HTMLButtonElement | undefined {
  return Array.from(document.body.querySelectorAll<HTMLButtonElement>("button"))
    .find((candidate) => candidate.textContent === label);
}

function buttonContaining(label: string): HTMLButtonElement | undefined {
  return Array.from(document.body.querySelectorAll<HTMLButtonElement>("button"))
    .find((candidate) => candidate.textContent?.includes(label));
}

async function waitFor(assertion: () => void) {
  let lastError: unknown;
  for (let index = 0; index < 40; index += 1) {
    try {
      assertion();
      return;
    } catch (error) {
      lastError = error;
      await settle();
    }
  }
  throw lastError;
}

async function settle() {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
}
