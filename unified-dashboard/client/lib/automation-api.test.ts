import { describe, expect, it, vi } from "vitest";
import { dictionaries } from "@soulstream/i18n";
import { AutomationApiError, createAutomationApi, type RuleDefinition, type ShadowComparison } from "./automation-api";

const base = "/api/settings/automation";

function makeRequest(body: unknown = {}, status = 200) {
  return vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json(body, { status }));
}

function callAt(request: ReturnType<typeof makeRequest>, index: number) {
  const [input, init] = request.mock.calls[index]!;
  const url = new URL(String(input), "http://test.local");
  return {
    path: url.pathname,
    params: Object.fromEntries(url.searchParams.entries()),
    method: init?.method ?? "GET",
    body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    headers: new Headers(init?.headers),
    init,
  };
}

describe("automation API client", () => {
  it("covers the catalog, rules, validation, state, revisions, runs, kill switch, bindings and cards", async () => {
    const request = makeRequest({});
    const api = createAutomationApi(request);
    const definition = { plane: "automation" } as RuleDefinition;
    await api.getCatalog();
    await api.listRules();
    await api.listRules({ folderId: "folder-a", includeArchived: true });
    await api.createRule({ name: "rule", preset: "three-failures@1", scopeKind: "folder", folderId: "folder-a" });
    await api.validateRule(definition);
    await api.getRule("rule-1");
    await api.updateRule("rule-1", { expectedVersion: 3, name: "next", definition });
    await api.deleteRule("rule-1", 4);
    await api.setRuleState("rule-1", { expectedVersion: 5, enabled: true });
    await api.setRuleState("rule-1", { expectedVersion: 6, resetHealth: true });
    await api.listRevisions("rule-1");
    await api.activateRevision("rule-1", "rev-9", 7);
    await api.listRuns();
    await api.listRuns({ ruleId: "rule-1", state: "suppressed", limit: 50 });
    await api.listRuns({ ruleId: "rule-1", cursor: "abc", limit: 50 });
    await api.getRun("run-1");
    await api.replayRun("run-1");
    await api.getKillSwitch();
    await api.getKillSwitch("folder-a");
    await api.putKillSwitch({ expectedVersion: 2, stopped: true, folderId: "folder-a", reason: "maintenance" });
    await api.getBindings("folder-a");
    await api.putBindings("folder-a", { expectedVersion: 1, bindings: { triage: "agent-q" } });
    await api.putBindings("folder-a", { expectedVersion: 2, bindings: { triage: null } });
    await api.getCardState("card-1");
    await api.resetCard("card-1");

    const calls = request.mock.calls.map((_, index) => callAt(request, index));
    expect(calls.map(call => `${call.method} ${call.path}`)).toEqual([
      `GET ${base}/catalog`,
      `GET ${base}/rules`,
      `GET ${base}/rules`,
      `POST ${base}/rules`,
      `POST ${base}/rules/validate`,
      `GET ${base}/rules/rule-1`,
      `PUT ${base}/rules/rule-1`,
      `DELETE ${base}/rules/rule-1`,
      `POST ${base}/rules/rule-1/state`,
      `POST ${base}/rules/rule-1/state`,
      `GET ${base}/rules/rule-1/revisions`,
      `POST ${base}/rules/rule-1/revisions/rev-9/activate`,
      `GET ${base}/runs`,
      `GET ${base}/runs`,
      `GET ${base}/runs`,
      `GET ${base}/runs/run-1`,
      `POST ${base}/runs/run-1/replay`,
      `GET ${base}/kill-switch`,
      `GET ${base}/kill-switch`,
      `PUT ${base}/kill-switch`,
      `GET ${base}/folders/folder-a/bindings`,
      `PUT ${base}/folders/folder-a/bindings`,
      `PUT ${base}/folders/folder-a/bindings`,
      `GET ${base}/cards/card-1/state`,
      `POST ${base}/cards/card-1/reset`,
    ]);
    expect(calls[1]!.params).toEqual({});
    expect(calls[2]!.params).toEqual({ folderId: "folder-a", includeArchived: "true" });
    expect(calls[3]!.body).toEqual({ name: "rule", preset: "three-failures@1", scopeKind: "folder", folderId: "folder-a" });
    expect(calls[3]!.headers.get("content-type")).toBe("application/json");
    expect(calls[4]!.body).toEqual({ definition });
    expect(calls[6]!.body).toEqual({ expectedVersion: 3, name: "next", definition });
    expect(calls[7]!.body).toEqual({ expectedVersion: 4 });
    expect(calls[8]!.body).toEqual({ expectedVersion: 5, enabled: true });
    expect(calls[9]!.body).toEqual({ expectedVersion: 6, resetHealth: true });
    expect(calls[11]!.body).toEqual({ expectedVersion: 7 });
    expect(calls[12]!.params).toEqual({});
    expect(calls[13]!.params).toEqual({ ruleId: "rule-1", state: "suppressed", limit: "50" });
    expect(calls[14]!.params).toEqual({ ruleId: "rule-1", cursor: "abc", limit: "50" });
    expect(calls[16]!.body).toBeUndefined();
    expect(calls[18]!.params).toEqual({ folderId: "folder-a" });
    expect(calls[19]!.body).toEqual({ expectedVersion: 2, stopped: true, folderId: "folder-a", reason: "maintenance" });
    expect(calls[21]!.body).toEqual({ expectedVersion: 1, bindings: { triage: "agent-q" } });
    expect(calls[22]!.body).toEqual({ expectedVersion: 2, bindings: { triage: null } });
    expect(calls[24]!.body).toBeUndefined();
    expect(calls.every(call => call.init?.credentials === "same-origin")).toBe(true);
  });

  it("covers shadow comparisons, proposals, revision diff/approve/reject and simulation", async () => {
    const nullableSideEffects: ShadowComparison = {
      runId: "run-null", ruleId: "rule-1", matched: null, mismatchFields: [],
      sideEffectsExecuted: null, automationDecision: null, legacyDecision: null,
      createdAt: "2026-12-30T00:00:00Z", finishedAt: null,
    };
    expect(nullableSideEffects.sideEffectsExecuted).toBeNull();
    const request = makeRequest({});
    const api = createAutomationApi(request);
    const definition = { plane: "automation" } as RuleDefinition;
    await api.getShadowComparisons();
    await api.getShadowComparisons({ ruleId: "rule-1", matched: false, cursor: "c1", limit: 20 });
    await api.createProposal("rule-1", { expectedVersion: 3, baseRevisionId: "rev-1", definition, reason: "tune" });
    await api.getRevisionDiff("rule-1", "rev-3");
    await api.approveRevision("rule-1", "rev-3", { expectedBaseRevisionId: "rev-2", acknowledgeBaseConflict: true, reason: "ok" });
    await api.rejectRevision("rule-1", "rev-3", { reason: "no" });
    await api.simulate({
      ruleId: "rule-1", eventType: "card.work_failed", facts: { "card.status": "done" },
      hop: 1, killSwitchActive: false, includeFolderRules: true, scenarioId: "current",
    });

    const calls = request.mock.calls.map((_, index) => callAt(request, index));
    expect(calls.map(call => `${call.method} ${call.path}`)).toEqual([
      `GET ${base}/shadow/comparisons`,
      `GET ${base}/shadow/comparisons`,
      `POST ${base}/rules/rule-1/proposals`,
      `GET ${base}/rules/rule-1/revisions/rev-3/diff`,
      `POST ${base}/rules/rule-1/revisions/rev-3/approve`,
      `POST ${base}/rules/rule-1/revisions/rev-3/reject`,
      `POST ${base}/simulate`,
    ]);
    expect(calls[0]!.params).toEqual({});
    expect(calls[1]!.params).toEqual({ ruleId: "rule-1", matched: "false", cursor: "c1", limit: "20" });
    expect(calls[2]!.body).toEqual({ expectedVersion: 3, baseRevisionId: "rev-1", definition, reason: "tune" });
    expect(calls[4]!.body).toEqual({ expectedBaseRevisionId: "rev-2", acknowledgeBaseConflict: true, reason: "ok" });
    expect(calls[5]!.body).toEqual({ reason: "no" });
    expect(calls[6]!.body).toEqual({
      ruleId: "rule-1", eventType: "card.work_failed", facts: { "card.status": "done" },
      hop: 1, killSwitchActive: false, includeFolderRules: true, scenarioId: "current",
    });
    expect(calls.every(call => call.init?.credentials === "same-origin")).toBe(true);
  });

  it("surfaces a base revision conflict on approval", async () => {
    const api = createAutomationApi(makeRequest({
      error: "BASE_REVISION_CONFLICT", detail: "Base revision changed",
      baseRevisionId: "rev-2", currentActiveRevisionId: "rev-5",
    }, 409));
    await expect(api.approveRevision("rule-1", "rev-3", { expectedBaseRevisionId: "rev-2" })).rejects.toMatchObject({
      name: "AutomationApiError", status: 409, detail: "Base revision changed",
      code: "BASE_REVISION_CONFLICT", baseRevisionId: "rev-2", currentActiveRevisionId: "rev-5",
    });
  });

  it("turns validation, conflict, auth and network failures into AutomationApiError", async () => {
    const cases: Array<[number, object, string, Array<{ path: string; message: string }>]> = [
      [422, { detail: "Invalid rule definition", errors: [{ path: "name", message: "Required" }] }, "Invalid rule definition", [{ path: "name", message: "Required" }]],
      [409, { detail: "Rule version conflict" }, "Rule version conflict", []],
      [403, { detail: "Admin access required" }, "Admin access required", []],
      [422, { detail: { error: { message: "nested detail" } } }, "nested detail", []],
    ];
    for (const [status, body, detail, errors] of cases) {
      const api = createAutomationApi(makeRequest(body, status));
      await expect(api.getRule("rule-1")).rejects.toMatchObject({ name: "AutomationApiError", status, detail, errors });
      try {
        await api.getRule("rule-1");
      } catch (error) {
        expect(error).toBeInstanceOf(AutomationApiError);
      }
    }
    const network = createAutomationApi(vi.fn(async () => {
      throw new Error("offline");
    }));
    await expect(network.getCatalog()).rejects.toMatchObject({ status: 0, detail: "offline" });
  });

  it("keeps automation locale keys aligned across all four languages", () => {
    const flattenKeys = (value: unknown, prefix = ""): string[] => {
      if (!value || typeof value !== "object") return [prefix];
      return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => {
        const path = prefix ? `${prefix}.${key}` : key;
        return child && typeof child === "object" ? flattenKeys(child, path) : [path];
      });
    };
    const korean = flattenKeys(dictionaries.ko.automation).sort();
    for (const language of ["en", "ja", "zh-Hans"] as const) {
      expect(flattenKeys(dictionaries[language].automation).sort()).toEqual(korean);
    }
    for (const key of [
      "simulation.decisionMatch", "simulation.decisionTripped", "simulation.decisionSuppressedKillSwitch",
      "simulation.decisionSuppressedHopLimit", "simulation.guardProtectedActive", "simulation.guardProtectedIdle",
      "revisions.fieldAdditionalTriggers", "revisions.fieldOnUnknown", "revisions.fieldCooldownSeconds",
      "revisions.fieldMaxPerDay", "revisions.compareAgainstCurrent", "revisions.beforeCurrent",
      "revisions.onUnknownDefaultAllow", "revisions.noneValue",
      "runs.shadowFieldTriggerId", "runs.shadowFieldWouldFire", "runs.shadowFieldReason",
      "runs.shadowFieldTargetSessionId", "runs.shadowFieldNextRunAt",
      "editor.actionGuidanceRequired", "editor.messageTemplate", "editor.questionTitleTemplate",
      "editor.questionTextTemplate", "editor.optionsRequired", "editor.optionLabelRequired", "editor.optionIdRequired", "editor.options", "editor.optionEffect",
      "catalog.roles.advisor", "catalog.roles.implementer", "catalog.roles.repoPusher",
    ]) {
      expect(korean).toContain(key);
    }
    for (const removed of [
      "simulation.decisionExecute", "simulation.decisionPaused", "simulation.guardProtected",
      "editor.guidance",
    ]) {
      expect(korean).not.toContain(removed);
    }
  });

});
