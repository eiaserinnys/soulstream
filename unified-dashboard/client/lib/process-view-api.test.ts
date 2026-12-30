import { describe, expect, it, vi } from "vitest";
import { ProcessViewApiError, createProcessViewApi } from "./process-view-api";

type Call = { url: string; method: string; body: unknown; credentials: RequestCredentials | undefined };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function fakeRequest(handler: (url: string, method: string, body: unknown) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body, credentials: init?.credentials });
    return handler(url, method, body);
  });
  return { request, calls };
}

describe("process view api", () => {
  it("loads the process view for the whole system or one folder", async () => {
    const view = { folderId: null, generatedAt: "2026-12-30T00:00:00Z", stages: [] };
    const { request, calls } = fakeRequest(() => jsonResponse(view));
    const api = createProcessViewApi(request);

    await expect(api.getProcessView()).resolves.toEqual(view);
    await expect(api.getProcessView("folder a")).resolves.toEqual(view);

    expect(calls.map(call => call.url)).toEqual([
      "/api/settings/automation/process-view",
      "/api/settings/automation/process-view?folderId=folder%20a",
    ]);
    expect(calls[0]).toMatchObject({ method: "GET", credentials: "same-origin" });
  });

  it("reads the rule version before resetting its health with the strict state body", async () => {
    const { request, calls } = fakeRequest((url, method) => {
      if (method === "GET" && url === "/api/settings/automation/rules/rule%2Fone") {
        return jsonResponse({ rule: { id: "rule/one", version: 7 } });
      }
      if (method === "POST" && url === "/api/settings/automation/rules/rule%2Fone/state") {
        return jsonResponse({ rule: { id: "rule/one", version: 8, healthState: "healthy" } });
      }
      return jsonResponse({ detail: "unexpected" }, 500);
    });
    const api = createProcessViewApi(request);

    const result = await api.resetRuleHealth("rule/one");

    expect(result).toMatchObject({ rule: { version: 8, healthState: "healthy" } });
    expect(calls).toEqual([
      { url: "/api/settings/automation/rules/rule%2Fone", method: "GET", body: undefined, credentials: "same-origin" },
      {
        url: "/api/settings/automation/rules/rule%2Fone/state",
        method: "POST",
        body: { expectedVersion: 7, resetHealth: true },
        credentials: "same-origin",
      },
    ]);
  });

  it("replays the last failed run with an empty object body", async () => {
    const { request, calls } = fakeRequest(() => jsonResponse({ runId: "run-new", replayOfRunId: "run-old" }));
    const api = createProcessViewApi(request);

    await expect(api.replayRun("run-old")).resolves.toEqual({ runId: "run-new", replayOfRunId: "run-old" });
    expect(calls).toEqual([{
      url: "/api/settings/automation/runs/run-old/replay",
      method: "POST",
      body: {},
      credentials: "same-origin",
    }]);
  });

  it("reads the recurring facade and toggles a job with its expected version", async () => {
    const item = {
      jobId: "job-1", title: "아침 정리", folderId: "folder-a", scheduleKind: "cron", scheduleSummary: "0 9 * * * (Asia/Seoul)",
      enabled: true, healthState: "healthy", lastRunAt: null, lastError: null, ownerEmail: "qa@example.test",
      version: 4, pausedByKillSwitch: false, source: "recurring_jobs",
    };
    const { request, calls } = fakeRequest((url, method) => {
      if (method === "GET" && url.startsWith("/api/settings/automation/recurring-facade")) {
        return jsonResponse({ items: [item] });
      }
      if (method === "PUT" && url === "/api/settings/automation/recurring-facade/job-1/enabled") {
        return jsonResponse({ item: { ...item, enabled: false, version: 5 } });
      }
      return jsonResponse({ detail: "unexpected" }, 500);
    });
    const api = createProcessViewApi(request);

    await expect(api.getRecurringFacade()).resolves.toEqual({ items: [item] });
    await expect(api.getRecurringFacade("folder a")).resolves.toEqual({ items: [item] });
    await expect(api.setRecurringEnabled("job-1", { expectedVersion: 4, enabled: false, ownerEmail: "qa@example.test" }))
      .resolves.toEqual({ item: { ...item, enabled: false, version: 5 } });

    expect(calls).toEqual([
      { url: "/api/settings/automation/recurring-facade", method: "GET", body: undefined, credentials: "same-origin" },
      { url: "/api/settings/automation/recurring-facade?folderId=folder%20a", method: "GET", body: undefined, credentials: "same-origin" },
      {
        url: "/api/settings/automation/recurring-facade/job-1/enabled",
        method: "PUT",
        body: { expectedVersion: 4, enabled: false, ownerEmail: "qa@example.test" },
        credentials: "same-origin",
      },
    ]);
  });

  it("lists folders for the scope selector without sessions", async () => {
    const payload = {
      folders: [{ id: "folder-a", name: "프로젝트 A" }],
      homeFolderId: "home",
      folderLevels: { "folder-a": "edit" },
      folderRootLevel: "edit",
    };
    const { request, calls } = fakeRequest(() => jsonResponse(payload));
    const api = createProcessViewApi(request);

    await expect(api.listFolders()).resolves.toEqual(payload);
    expect(calls).toEqual([{
      url: "/api/folders?sessions=false",
      method: "GET",
      body: undefined,
      credentials: "same-origin",
    }]);
  });

  it("reads a card summary from the existing card endpoint and keeps a missing number null", async () => {
    const { request, calls } = fakeRequest((url) => {
      if (url === "/api/cards/card%2Fone") return jsonResponse({ card: { id: "card/one", number: 3465, title: " 카드 제목 " } });
      if (url === "/api/cards/card-two") return jsonResponse({ card: { id: "card-two", number: null, title: "보관된 카드" } });
      return jsonResponse({ detail: "unexpected" }, 500);
    });
    const api = createProcessViewApi(request);

    await expect(api.getCardSummary("card/one")).resolves.toEqual({ number: 3465, title: "카드 제목" });
    await expect(api.getCardSummary("card-two")).resolves.toEqual({ number: null, title: "보관된 카드" });
    expect(calls.map(call => call.url)).toEqual(["/api/cards/card%2Fone", "/api/cards/card-two"]);
    expect(calls[0]).toMatchObject({ method: "GET", credentials: "same-origin" });
  });

  it("maps recurring job event repeat flags by job id", async () => {
    const { request, calls } = fakeRequest((url, method) => {
      if (method === "GET" && url === "/api/recurring-jobs") {
        return jsonResponse({
          jobs: [
            { job_id: "job-a", event_trigger: { repeat: true } },
            { job_id: "job-b", event_trigger: { repeat: false } },
            { job_id: "job-c", event_trigger: {} },
            { job_id: "job-d" },
          ],
        });
      }
      return jsonResponse({ detail: "unexpected" }, 500);
    });
    const api = createProcessViewApi(request);

    await expect(api.getRecurringJobRepeats()).resolves.toEqual({ "job-a": true, "job-b": false });
    expect(calls).toEqual([{ url: "/api/recurring-jobs", method: "GET", body: undefined, credentials: "same-origin" }]);
  });

  it("keeps the status and server detail on a refused request", async () => {
    const { request } = fakeRequest(() => jsonResponse({ detail: "관리자만 볼 수 있습니다" }, 403));
    const api = createProcessViewApi(request);

    const error = await api.getProcessView().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProcessViewApiError);
    expect(error).toMatchObject({ status: 403, detail: "관리자만 볼 수 있습니다" });
  });

  it("falls back to the HTTP status when the error body is not JSON and marks network failures as status 0", async () => {
    const { request } = fakeRequest(() => new Response("boom", { status: 500 }));
    const api = createProcessViewApi(request);
    await expect(api.getProcessView()).rejects.toMatchObject({ status: 500, detail: "HTTP 500" });

    const offline = createProcessViewApi(vi.fn(async () => { throw new Error("offline"); }));
    await expect(offline.getProcessView()).rejects.toMatchObject({ status: 0, detail: "offline" });
  });
});
