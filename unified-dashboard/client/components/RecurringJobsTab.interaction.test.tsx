/**
 * @vitest-environment happy-dom
 */

import { createElement } from "react";
import { flushSync } from "react-dom";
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
import {
  clickButtonSync, createDomView, findButton, findButtonContaining, jsonResponse as json, macrotasks, selectOptionSync, typeIntoSync, waitFor,
  type DomView,
} from "../tests/dom_test_helpers";

describe("RecurringJobsTab lifecycle", () => {
  let view: DomView | undefined;

  afterEach(() => {
    view?.disposeSync();
    document.body.innerHTML = "";
    view = undefined;
    shared.openSession.mockReset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it("keeps busy actions focusable and rejects repeated saves, while archived actions remain disabled", async () => {
    let finishSave!: (response: Response) => void;
    let archived = false;
    const { fetchMock } = stubJobsFetch(({ path, method }) => {
      if (method === "PATCH") return new Promise<Response>((resolve) => { finishSave = resolve; });
      if (!path.endsWith(RUNS_SUFFIX)) return json({ jobs: [recurringJob(archived ? { archived_at: "2026-09-22T00:00:00Z" } : {})] });
    });
    await renderTab();
    await openListedJob();
    clickButtonSync("변경 저장");
    for (const label of ["지금 실행", "일시정지", "보관", "다음 5회 보기", "저장 중..."]) {
      expect(findButton(label)?.getAttribute("aria-disabled")).toBe("true");
      expect(findButton(label)?.disabled).toBe(false);
    }
    clickButtonSync("저장 중...");
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(1);
    finishSave(json({ job: recurringJob() }));
    await waitFor(() => expect(findButton("변경 저장")?.getAttribute("aria-disabled")).toBe("false"));
    archived = true;
    clickButtonSync("새로고침");
    await waitFor(() => expect(findButton("지금 실행")?.disabled).toBe(true));
    for (const label of ["지금 실행", "보관", "변경 저장"]) expect(findButton(label)?.disabled).toBe(true);
  });

  it("shows a loading status until the first list request succeeds, and keeps the list on refresh", async () => {
    let resolveList!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { resolveList = resolve; })));
    await renderTab();
    expect(document.body.querySelector('[role="status"]')?.textContent).toContain("불러오는 중");
    expect(document.body.textContent).not.toContain("활성");
    expect(document.body.textContent).not.toContain("없음");
    resolveList(json({ jobs: [recurringJob()] }));
    await waitFor(() => expect(findButtonContaining("음악 추천")).toBeDefined());
    clickButtonSync("새로고침");
    expect(findButtonContaining("음악 추천")).toBeDefined();
    expect(document.body.querySelector('[role="status"]')).toBeNull();
    resolveList(json({ jobs: [recurringJob()] }));
    await macrotasks(1);
  });

  it("places save and preview failures below their buttons, while run failures stay at the top", async () => {
    vi.stubGlobal("crypto", { randomUUID: () => "test-id" });
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    stubJobsFetch(({ path, method }) => {
      if (path.endsWith("/run")) return json({ detail: "실행 실패" }, 500);
      if (path.endsWith("/preview")) return json({ detail: "미리보기 실패" }, 500);
      if (method === "PATCH") return json({ detail: "저장 실패" }, 500);
      if (!path.endsWith(RUNS_SUFFIX)) return json({ jobs: [recurringJob()] });
    });
    await renderTab();
    await openListedJob();
    setInput("오프라인 허용 초", "0");
    clickButtonSync("변경 저장");
    await waitFor(() => expect(document.body.textContent).toContain("오프라인 허용 초는 1 이상의 정수여야 합니다."));
    expect(alertBox()?.previousElementSibling?.contains(findButton("변경 저장")!)).toBe(true);
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
    setInput("오프라인 허용 초", "1800");
    clickButtonSync("변경 저장");
    await waitFor(() => expect(document.body.textContent).toContain("저장 실패"));
    const saveAlert = alertBox()!;
    expect(findButton("변경 저장")!.compareDocumentPosition(saveAlert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(saveAlert.previousElementSibling?.contains(findButton("변경 저장")!)).toBe(true);
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(2));
    clickButtonSync("변경 저장");
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(3));
    clickButtonSync("다음 5회 보기");
    await waitFor(() => expect(document.body.textContent).toContain("미리보기 실패"));
    expect(alertBox()?.previousElementSibling?.contains(findButton("변경 저장")!)).toBe(true);
    clickButtonSync("새 작업");
    expect(alertBox()).toBeNull();
    flushSync(() => findButtonContaining("음악 추천")?.click());
    clickButtonSync("지금 실행");
    await waitFor(() => expect(document.body.textContent).toContain("실행 실패"));
    const runAlert = alertBox()!;
    expect(runAlert.previousElementSibling?.tagName).toBe("HEADER");
    expect(document.body.querySelectorAll('[role="alert"]')).toHaveLength(1);
  });

  it("clears a failed list load on refresh and shows a new failure", async () => {
    let fail = true;
    vi.stubGlobal("fetch", vi.fn(async () => fail ? json({ detail: "목록 실패" }, 500) : json({ jobs: [] })));
    await renderTab();
    await waitFor(() => expect(alertBox()).not.toBeNull());
    expect(document.body.textContent).not.toContain("활성");
    expect(document.body.textContent).not.toContain("없음");
    fail = false;
    clickButtonSync("새로고침");
    await waitFor(() => {
      expect(alertBox()).toBeNull();
      expect(document.body.textContent).toContain("활성");
      expect(document.body.textContent).toContain("없음");
    });
    fail = true;
    clickButtonSync("새로고침");
    await waitFor(() => expect(alertBox()).not.toBeNull());
    expect(document.body.textContent).not.toContain("활성");
    expect(document.body.textContent).not.toContain("없음");
  });

  it("keeps the empty list visible when saving fails", async () => {
    vi.stubGlobal("crypto", { randomUUID: () => "save-failure" });
    stubJobsFetch(({ path, method }) => method === "POST" && path === "/api/recurring-jobs"
      ? json({ detail: "저장 실패" }, 500)
      : json({ jobs: [] }));
    await renderTab();
    await waitFor(() => expect(document.body.textContent).toContain("활성"));
    fillNewJob("작업", "실행 내용");
    clickButtonSync("반복 작업 생성");
    await waitFor(() => expect(alertBox()).not.toBeNull());
    expect(document.body.textContent).toContain("활성");
    expect(document.body.textContent).toContain("없음");
  });

  it("toggles monthly dates in sorted order and saves their cron expression", async () => {
    let saved: Record<string, unknown> | undefined;
    vi.stubGlobal("crypto", { randomUUID: () => "monthly-id" });
    stubJobsFetch(({ path, method, body }) => {
      if (path === LIST_PATH) return json({ jobs: [] });
      if (path === "/api/recurring-jobs" && method === "POST") {
        saved = body;
        return json({ job: recurringJob() });
      }
    });
    await renderTab();
    fillNewJob("월간 보고", "보고서를 작성한다.");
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
    clickButtonSync("반복 작업 생성");
    await waitFor(() => expect(saved?.schedule_expressions).toEqual(["0 9 5,15 * *"]));
  });

  it("emits monthly dates in ascending order when a date is toggled", () => {
    const onChange = vi.fn();
    view = createDomView();
    const { container } = view;
    view.renderSync(createElement(RecurringScheduleEditor, {
      value: { ...defaultRecurringSchedule(), mode: "monthly", monthDays: [15, 1] }, onChange,
    }));
    const group = container.querySelector('[role="group"][aria-label="매월 날짜"]')!;
    const day = [...group.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent === "5")!;
    flushSync(() => day.click());
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ monthDays: [1, 5, 15] }));
    view.renderSync(createElement(RecurringScheduleEditor, {
      value: { ...defaultRecurringSchedule(), mode: "weekly" }, onChange,
    }));
    const monday = [...container.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent === "월")!;
    expect(monday.getAttribute("aria-pressed")).toBe("true");
  });

  it("registers, edits, pauses, resumes, refreshes, and opens the durable run session", async () => {
    let job: Record<string, any> | null = null;
        const run = {
      run_id: "run-1", job_id: "job-1", trigger: "scheduled", scheduled_for: "2026-09-22T00:00:00.000Z",
      session_id: "session-1", state: "completed", reason_code: null, reason_message: null, job_snapshot: {},
      created_at: "2026-09-22T00:00:00.000Z", started_at: null, finished_at: null, updated_at: "2026-09-22T00:00:00.000Z",
    };
    const failedRun = (run_id: string, session_id: string, state: string, reason_code: string, reason_message: string) =>
      ({ ...run, run_id, session_id, state, reason_code, reason_message });
    const skippedRun = failedRun("run-skipped", "reserved-but-not-created", "skipped_late", "LATE_RUN_WINDOW_EXPIRED",
      "The occurrence exceeded its execution eligibility window before any session was sent.");
    const beforeSendFailure = failedRun("run-before-send", "never-created", "error", "CREATE_SESSION_BEFORE_SEND_FAILED",
      "The node was unavailable before the create_session command was sent.");
    const afterSendFailure = failedRun("run-after-send", "possibly-created", "error", "CREATE_SESSION_REJECTED",
      "The node returned an error after the request was sent; check the fixed session ID.");
    vi.stubGlobal("crypto", { randomUUID: () => "test-id" });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const { requests } = stubJobsFetch(({ path, method, body }) => {
      if (path.endsWith(RUNS_SUFFIX)) return json({ runs: job ? [run, skippedRun, beforeSendFailure, afterSendFailure] : [] });
      if (path === LIST_PATH) return json({ jobs: job ? [job] : [] });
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
    });

    await renderTab();
    fillNewJob("음악 추천", "기존 음악 추천 지시문을 실행한다.", "node-m", "agent-s");
    clickButtonSync("반복 작업 생성");
    await waitFor(() => {
      if (!requests.some(isCreate)) {
        throw new Error(document.body.textContent ?? "POST 요청이 시작되지 않았습니다.");
      }
    });

    const create = requests.find(isCreate);
    expect(create?.body).toMatchObject({
      schedule_expressions: ["0 9 * * 1-5"],
      folderId: "folder-a",
    });
    expect(document.body.textContent).not.toContain("결과 폴더 ID");
    expect(document.body.textContent).not.toContain("결과 컨테이너 ID");

    await waitFor(() => expect(document.body.textContent).toContain("변경 저장"));
    setInput("작업 이름", "음악 추천 수정");
    clickButtonSync("변경 저장");
    await waitFor(() => expect(requests.some((request) => request.method === "PATCH" && request.body?.name === "음악 추천 수정")).toBe(true));
    await waitFor(() => expect(findButton("일시정지")?.getAttribute("aria-disabled")).toBe("false"));
    clickButtonSync("일시정지");
    await waitFor(() => expect(document.body.textContent).toContain("재개"));
    await waitFor(() => expect(findButton("재개")?.getAttribute("aria-disabled")).toBe("false"));
    clickButtonSync("재개");
    await waitFor(() => expect(document.body.textContent).toContain("일시정지"));
    clickButtonSync("새로고침");
    await waitFor(() => expect(requests.filter((request) => request.path.endsWith(RUNS_SUFFIX)).length).toBeGreaterThan(1));
    clickButtonSync("세션 열기");
    expect(shared.openSession).toHaveBeenCalledWith("session-1");
    clickButtonSync("고정 세션 열기");
    expect(shared.openSession).toHaveBeenCalledWith("possibly-created");
    const unavailable = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button"))
      .filter((candidate) => candidate.textContent === "세션 없음");
    expect(unavailable).toHaveLength(2);
    expect(unavailable.every((candidate) => candidate.disabled)).toBe(true);
    expect(document.body.textContent).toContain("before any session was sent");
    expect(document.body.textContent).toContain("before the create_session command was sent");
    expect(document.body.textContent).toContain("check the fixed session ID");
    await waitFor(() => expect(findButton("보관")?.getAttribute("aria-disabled")).toBe("false"));
    clickButtonSync("보관");
    expect(window.confirm).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(requests.some((request) => request.method === "POST" && request.path === "/api/recurring-jobs/job-1/archive")).toBe(true));
    await waitFor(() => expect(document.body.textContent).toContain("보관됨"));
  });

  it("creates and displays a once job from a local date-time without recurring controls", async () => {
    let job: Record<string, any> | null = null;
        vi.stubGlobal("crypto", { randomUUID: () => "once-id" });
    const { requests } = stubJobsFetch(({ path, method, body }) => {
      if (path === "/api/recurring-jobs/preview" && method === "POST") {
        return json({ nextRuns: ["2026-10-02T00:00:00.000Z"] });
      }
      if (path === LIST_PATH) return json({ jobs: job ? [job] : [] });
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
    });

    await renderTab();
    clickButtonSync("다음 5회 보기");
    await waitFor(() => expect(document.body.textContent).toContain("다음 5회"));
    await waitFor(() => expect(findButton("다음 5회 보기")?.getAttribute("aria-disabled")).toBe("false"));
    setSelect("반복 주기", "once");
    expect(document.body.querySelector('[aria-label="실행 일시"]')).not.toBeNull();
    expect(document.body.querySelector('[aria-label="시간대"]')).toBeNull();
    expect(findButton("다음 5회 보기")).toBeUndefined();
    expect(document.body.textContent).not.toContain("다음 5회");
    fillNewJob("한 번만 알림", "내일 일정 확인", "node-m", "agent-s");
    setInput("실행 일시", "2026-10-01T09:00");
    clickButtonSync("1회 예약 생성");

    const expectedRunAt = new Date("2026-10-01T09:00").toISOString();
    await waitFor(() => expect(requests.some(isCreate)).toBe(true));
    const create = requests.find(isCreate);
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
    stubJobsFetch(({ path, method }) => {
      if (path === LIST_PATH) {
        listCount += 1;
        return json({ jobs: listCount === 1 && job ? [job] : [] });
      }
      if (path === "/api/recurring-jobs/job-1/run" && method === "POST") {
        job = null;
        return json({ run: { run_id: "manual-run", job_id: "job-1", state: "running" } });
      }
    });

    await renderTab();
    await openListedJob();
    await waitFor(() => expect(findButton("지금 실행")?.getAttribute("aria-disabled")).toBe("false"));
    clickButtonSync("지금 실행");

    await waitFor(() => expect(findButton("반복 작업 생성")).toBeDefined());
    expect(field("작업 이름").value).toBe("");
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
        vi.stubGlobal("crypto", { randomUUID: () => "event-id" });
    const { requests } = stubJobsFetch(({ path, method, body }) => {
      if (path === LIST_PATH) {
        listCount += 1;
        return json({ jobs: job ? [job] : [] });
      }
      if (path === "/api/recurring-jobs/job-1" && method === "PATCH") {
        job = { ...job, ...body, version: Number(job?.version ?? 0) + 1 };
        return json({ job });
      }
      if (path === "/api/recurring-jobs/job-1/run" && method === "POST") {
        return json({ run: { run_id: "event-run", job_id: "job-1", trigger: "event", state: "running" } });
      }
    });

    await renderTab();
    await waitFor(() => expect(findButtonContaining("음악 추천")).toBeDefined());
    expect(document.body.textContent).toContain("node-b가 붙으면 · 1회");
    flushSync(() => findButtonContaining("음악 추천")?.click());
    await waitFor(() => expect(findButton("변경 저장")).toBeDefined());
    expect(document.body.querySelector('[data-testid="recurring-event-condition"]')?.textContent)
      .toContain("node-b가 붙으면 · 1회");
    expect(document.body.querySelector('[data-testid="recurring-schedule-editor"]')).toBeNull();
    expect(findButton("다음 5회 보기")).toBeUndefined();

    setInput("작업 이름", "이벤트 작업 수정");
    clickButtonSync("변경 저장");
    await waitFor(() => expect(requests.some((request) =>
      request.method === "PATCH" && request.body?.name === "이벤트 작업 수정")).toBe(true));
    const patch = requests.find((request) => request.method === "PATCH");
    expect(patch?.body).not.toHaveProperty("schedule_expressions");
    expect(patch?.body).not.toHaveProperty("run_at");

    const listsBeforeRun = listCount;
    clickButtonSync("지금 실행");
    await waitFor(() => expect(listCount).toBeGreaterThan(listsBeforeRun));
  });

  it("reloads the durable version after a save conflict without discarding the draft", async () => {
    const initial = recurringJob({ version: 4, name: "음악 추천" });
    const latest = recurringJob({ version: 5, name: "다른 사용자의 변경" });
    let listCount = 0;
    stubJobsFetch(({ path, method }) => {
      if (path === LIST_PATH) {
        listCount += 1;
        return json({ jobs: [listCount === 1 ? initial : latest] });
      }
      if (path === "/api/recurring-jobs/job-1" && method === "PATCH") {
        return json({ detail: "version conflict" }, 409);
      }
    });

    await renderTab();
    await openListedJob();
    await waitFor(() => expect(document.body.textContent).toContain("변경 저장"));
    setInput("작업 이름", "보존할 초안");
    clickButtonSync("변경 저장");

    await waitFor(() => expect(document.body.textContent).toContain("다른 변경을 반영했습니다. 입력은 보존했습니다. 최신 버전으로 다시 저장하세요."));
    expect(alertBox()?.previousElementSibling?.contains(findButton("변경 저장")!)).toBe(true);
    expect(field("작업 이름").value).toBe("보존할 초안");
    expect(listCount).toBeGreaterThanOrEqual(2);
  });

  async function renderTab() {
    view = createDomView();
    view.renderSync(createElement(RecurringJobsTab));
    await macrotasks(1);
  }
});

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

const RUNS_SUFFIX = "/runs?limit=50";
const LIST_PATH = "/api/recurring-jobs?include_archived=true";

type JobCall = { path: string; method: string; body?: Record<string, any> };

function stubJobsFetch(handle: (call: JobCall) => Response | Promise<Response> | undefined) {
  const requests: JobCall[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = {
      path: String(input),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, any> : undefined,
    };
    requests.push(call);
    const handled = handle(call);
    if (handled) return handled;
    if (call.path.endsWith(RUNS_SUFFIX)) return json({ runs: [] });
    throw new Error(`unexpected request ${call.method} ${call.path}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { requests, fetchMock };
}

function isCreate(call: JobCall) {
  return call.method === "POST" && call.path === "/api/recurring-jobs";
}

function field(label: string) {
  const element = document.body.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`);
  expect(element).not.toBeNull();
  return element!;
}

function setInput(label: string, value: string) {
  typeIntoSync(field(label), value);
}

function setSelect(label: string, value: string) {
  const select = document.body.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
  expect(select).not.toBeNull();
  selectOptionSync(select!, value);
}

function fillNewJob(name: string, prompt: string, nodeId = "node-a", agentId = "agent-a") {
  setInput("작업 이름", name);
  setInput("작업 내용", prompt);
  setInput("노드", nodeId);
  setInput("에이전트", agentId);
  setSelect("결과 폴더", "folder-a");
}

async function openListedJob() {
  await waitFor(() => expect(findButtonContaining("음악 추천")).toBeDefined());
  flushSync(() => findButtonContaining("음악 추천")?.click());
}

function alertBox() {
  return document.body.querySelector('[role="alert"]');
}
