/**
 * @vitest-environment jsdom
 */

import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AutomationCatalog, AutomationRule, AutomationRun, FolderBindings, KillSwitchView, RuleDefinition, SerializedRevision,
} from "../../lib/automation-api";
import { buttonByText, click, createDomView, settleTicks, typeInto, type DomView } from "../../tests/dom_test_helpers";
import { AutomationWorkspace } from "./AutomationWorkspace";

const catalog: AutomationCatalog = {
  schemaVersion: 1,
  events: [
    { type: "card.status_entered", lineage: "inherit" }, { type: "card.work_failed", lineage: "inherit" },
    { type: "card.completed", lineage: "inherit" }, { type: "automation.run_suppressed", lineage: "root" },
  ],
  facts: ["card.linkedAs", "card.status", "card.folderId", "card.archived", "actor.kind"],
  actions: [{ type: "create_linked_card", terminal: false }],
  roles: ["triage"],
  presets: ["three-failures@1"],
  capabilities: {
    presetParameters: true, revisions: true, replay: true, killSwitch: true, folderBindings: true,
    cardReset: true, shadowMode: false, requireApproval: false, folderMaxHop: false,
  },
};

const definition = (): RuleDefinition => ({
  plane: "automation",
  trigger: { id: "failures", type: "threshold", event: "card.work_failed", distinctBy: "terminationKey", threshold: 3, windowDays: 30 },
  when: { fact: "card.linkedAs", op: "in", value: [null, "ci_fix"] },
  then: [{ type: "create_linked_card", terminal: false, linkType: "escalation", returnOn: ["done", "cancelled"], assigneeBinding: "triage", folder: "source" }],
  cooldownSeconds: 3600,
  maxPerDay: 10,
});

const revision = (overrides: Partial<SerializedRevision> = {}): SerializedRevision => ({
  revisionId: "rev-2", ruleId: "rule-1", revisionNo: 2, baseRevisionId: "rev-1", schemaVersion: 1, status: "approved",
  definition: definition(), executionBinding: null, authoredByKind: "user", authoredByUserId: "admin",
  authoredBySessionId: null, approvedByUserId: "admin", approvedAt: "2026-12-29T00:00:00Z", reason: null,
  createdAt: "2026-12-29T00:00:00Z", ...overrides,
});

const makeRule = (overrides: Partial<AutomationRule> = {}): AutomationRule => ({
  id: "rule-1", name: "기본 규칙", description: "기본 설명", plane: "automation", scopeKind: "system",
  scopeTargetId: null, folderId: null, inheritToChildren: true, ownerKind: "system", ownerId: null,
  activeRevisionId: "rev-2", presetId: "three-failures@1", presetVersion: 1, presetMode: "managed", enabled: false,
  healthState: "healthy", consecutiveFailures: 0, lastError: null, trippedAt: null, archived: false, archivedAt: null,
  version: 2, createdByUserId: "admin", createdAt: "2026-12-29T00:00:00Z", updatedAt: "2026-12-29T00:00:00Z",
  revision: revision(), lastFailedRun: null, ...overrides,
});

const run = (overrides: Partial<AutomationRun> = {}): AutomationRun => ({
  runId: "run-a", ruleId: "rule-runs", revisionId: "rev-2", triggerId: "failures", eventId: "ev-1",
  dedupeKey: "dedupe-a", folderId: "folder-src", cardId: "card-1", unitKey: null, subjectKind: "card",
  subjectId: "card-1", subjectKey: "card-1", generation: "1", state: "suppressed", suppressReason: "cooldown",
  error: null, attempts: 1, executeAfter: null, completedStepIndex: 0, inputSnapshot: null, resultRef: null,
  replayOfRunId: null, supersededByRunId: null, executionPrincipal: null, rootEventId: "ev-1", hop: 0,
  ruleLineage: "lineage-1", createdAt: "2026-12-29T00:00:00Z", startedAt: "2026-12-29T00:00:01Z",
  finishedAt: "2026-12-29T00:00:02Z", updatedAt: "2026-12-29T00:00:02Z", ...overrides,
});

type Body = Record<string, any> | undefined;
type Intercept = (method: string, path: string, params: Record<string, string>, body: Body) => Response | Promise<Response> | undefined;

class FakeAutomation {
  rules: AutomationRule[];
  revisions: SerializedRevision[];
  runs: AutomationRun[] = [];
  extraRuns: AutomationRun[] = [];
  kill: KillSwitchView;
  bindings: FolderBindings;
  calls: Array<{ method: string; path: string; params: Record<string, string>; body: Body }> = [];
  intercept?: Intercept;
  constructor(init: { rules?: AutomationRule[]; bindings?: FolderBindings; kill?: KillSwitchView } = {}) {
    this.rules = init.rules?.map(rule => ({ ...rule })) ?? [];
    this.revisions = [revision({ revisionId: "rev-2", revisionNo: 2 }), revision({ revisionId: "rev-1", revisionNo: 1 })];
    this.bindings = init.bindings ?? { folderId: "folder-a", bindings: {}, version: 1 };
    this.kill = init.kill ?? { version: 2, global: false, folders: [], folderEntries: {} };
  }
  killFor(folderId?: string): KillSwitchView {
    if (!folderId) return { ...this.kill };
    const entry = this.kill.folderEntries[folderId] ?? null;
    return { ...this.kill, folderId, folderEntry: entry, stopped: this.kill.global || this.kill.folders.includes(folderId) || entry?.stopped === true };
  }
  request = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), "http://fake.local");
    const method = init?.method ?? "GET";
    const params = Object.fromEntries(url.searchParams.entries());
    const body: Body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    this.calls.push({ method, path: url.pathname, params, body });
    const override = this.intercept?.(method, url.pathname, params, body);
    if (override) return override;
    const path = url.pathname;
    if (path === "/api/agent-profiles") return Response.json({ profiles: [{ agent_id: "agent-q", name: "분류 프로필" }] });
    if (path === "/api/settings/automation/catalog") return Response.json(catalog);
    if (path === "/api/settings/automation/rules" && method === "GET") return Response.json({ rules: this.rules });
    if (path === "/api/settings/automation/rules" && method === "POST") {
      const created = makeRule({
        id: "rule-new", name: body!.name, description: body!.description ?? "", scopeKind: body!.scopeKind ?? "system",
        folderId: body!.folderId ?? null, enabled: body!.enabled ?? false, version: 1,
        presetId: body!.preset ? "three-failures@1" : null,
        revision: revision({ revisionId: "rev-new", ruleId: "rule-new", revisionNo: 1, definition: body!.definition ?? definition() }),
        activeRevisionId: "rev-new",
      });
      this.rules = [created, ...this.rules];
      return Response.json({ rule: created }, { status: 201 });
    }
    if (path === "/api/settings/automation/rules/validate") return Response.json({ valid: true, errors: [] });
    const ruleMatch = path.match(/^\/api\/settings\/automation\/rules\/([^/]+)(.*)$/);
    if (ruleMatch) {
      const [, id, rest] = ruleMatch;
      const rule = this.rules.find(item => item.id === id);
      if (!rule) return Response.json({ detail: "Rule not found" }, { status: 404 });
      if (rest === "" && method === "GET") return Response.json({ rule });
      if (rest === "" && method === "PUT") {
        const updated = { ...rule, name: body!.name ?? rule.name, description: body!.description ?? rule.description, version: body!.expectedVersion + 1, revision: { ...rule.revision!, definition: body!.definition ?? rule.revision!.definition } };
        this.rules = this.rules.map(item => item.id === id ? updated : item);
        return Response.json({ rule: updated });
      }
      if (rest === "" && method === "DELETE") {
        this.rules = this.rules.filter(item => item.id !== id);
        return Response.json({ rule: { ...rule, archived: true } });
      }
      if (rest === "/state" && method === "POST") {
        const updated = {
          ...rule, enabled: body!.enabled ?? rule.enabled, version: body!.expectedVersion + 1,
          healthState: body!.resetHealth ? "healthy" as const : rule.healthState,
          consecutiveFailures: body!.resetHealth ? 0 : rule.consecutiveFailures,
          lastFailedRun: body!.resetHealth ? null : rule.lastFailedRun,
        };
        this.rules = this.rules.map(item => item.id === id ? updated : item);
        return Response.json({ rule: updated });
      }
      if (rest === "/revisions" && method === "GET") return Response.json({ activeRevisionId: rule.activeRevisionId, revisions: this.revisions });
      const activate = rest!.match(/^\/revisions\/([^/]+)\/activate$/);
      if (activate && method === "POST") {
        const updated = { ...rule, activeRevisionId: activate[1]!, version: body!.expectedVersion + 1 };
        this.rules = this.rules.map(item => item.id === id ? updated : item);
        return Response.json({ rule: updated });
      }
    }
    if (path === "/api/settings/automation/runs" && method === "GET") {
      if (params.cursor === "cursor-1") return Response.json({ runs: this.extraRuns, nextCursor: null });
      const source = params.state ? this.runs.filter(item => item.state === params.state) : this.runs;
      return Response.json({ runs: source, nextCursor: params.state ? null : "cursor-1" });
    }
    const replay = path.match(/^\/api\/settings\/automation\/runs\/([^/]+)\/replay$/);
    if (replay && method === "POST") return Response.json({ runId: `replay-${replay[1]}`, replayOfRunId: replay[1] }, { status: 202 });
    if (path === "/api/settings/automation/kill-switch" && method === "GET") return Response.json(this.killFor(params.folderId));
    if (path === "/api/settings/automation/kill-switch" && method === "PUT") {
      const next: KillSwitchView = { ...this.kill, version: body!.expectedVersion + 1, global: body!.folderId ? this.kill.global : body!.stopped };
      if (body!.folderId) {
        const folderId = body!.folderId as string;
        const entry = { stopped: body!.stopped as boolean, updatedBy: "admin@example.invalid", updatedAt: "2026-12-30T00:00:00Z", ...(body!.reason ? { reason: body!.reason as string } : {}) };
        next.folderEntries = { ...next.folderEntries, [folderId]: entry };
        next.folders = body!.stopped ? [...new Set([...next.folders, folderId])] : next.folders.filter(id => id !== folderId);
      }
      this.kill = next;
      return Response.json(this.killFor(body!.folderId));
    }
    const bindings = path.match(/^\/api\/settings\/automation\/folders\/([^/]+)\/bindings$/);
    if (bindings && method === "GET") return Response.json(this.bindings);
    if (bindings && method === "PUT") {
      const triage = body!.bindings?.triage as string | null | undefined;
      this.bindings = { folderId: bindings[1]!, bindings: triage ? { triage } : {}, version: body!.expectedVersion + 1 };
      return Response.json(this.bindings);
    }
    throw new Error(`unexpected request ${method} ${path}`);
  };
}

let view: DomView;
beforeEach(() => { vi.stubGlobal("PointerEvent", MouseEvent); view = createDomView(); });
afterEach(async () => { await view.dispose(); vi.unstubAllGlobals(); });

const q = <T extends Element>(selector: string, root: ParentNode = view.container) => root.querySelector<T>(selector);
const all = <T extends Element>(selector: string) => [...view.container.querySelectorAll<T>(selector)];
const rowByName = (name: string) => all<HTMLButtonElement>("[data-settings-list-row]").find(row => row.textContent?.includes(name))!;
const buttonIn = (scope: ParentNode, label: string) => [...scope.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.trim() === label);
const tab = (label: string) => all<HTMLButtonElement>('[role="tab"]').find(button => button.textContent?.trim() === label)!;
const dialog = () => view.container.querySelector<HTMLElement>('[data-testid="automation-kill-confirm"]');

async function waitUntil(check: () => void, turns = 60): Promise<void> {
  let last: unknown;
  for (let i = 0; i < turns; i += 1) {
    try { check(); return; } catch (error) { last = error; await settleTicks(1); }
  }
  if (last) throw last;
  check();
}

async function pickSelect(trigger: HTMLButtonElement, label: string): Promise<void> {
  await click(trigger);
  const item = () => [...document.querySelectorAll<HTMLElement>('[data-slot="select-item"]')].find(candidate => candidate.textContent?.trim() === label);
  await waitUntil(() => expect(item()).toBeTruthy());
  await act(async () => { item()!.dispatchEvent(new MouseEvent("mousemove", { bubbles: true })); });
  await act(async () => { item()!.click(); });
}

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  return { promise: new Promise<T>(done => { resolve = done; }), resolve };
};

describe("AutomationWorkspace", () => {
  it("shows a loading skeleton, then rules, tripped health, and resets the circuit", async () => {
    const gate = deferred<Response>();
    const server = new FakeAutomation({ rules: [
      makeRule({ id: "rule-tripped", name: "고장 규칙", healthState: "tripped", consecutiveFailures: 3, version: 4, lastFailedRun: { runId: "run-fail", finishedAt: "2026-12-29T00:00:00Z", error: "boom" } }),
      makeRule({ id: "rule-ok", name: "정상 규칙" }),
    ] });
    server.intercept = (method, path) => method === "GET" && path.endsWith("/rules") ? gate.promise : undefined;
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    expect(q('[data-testid="automation-loading"]')).toBeTruthy();
    gate.resolve(Response.json({ rules: server.rules }));
    await waitUntil(() => { expect(q('[data-testid="automation-loading"]')).toBeNull(); expect(rowByName("고장 규칙")).toBeTruthy(); });
    const detail = () => q<HTMLElement>('[data-testid="automation-detail"]')!;
    const health = () => q<HTMLElement>('[data-testid="automation-health"]')!;
    expect(detail().textContent).toContain("고장 정지");
    expect(health().textContent).toContain("연속 실패 3회");
    expect(health().textContent).toContain("boom");
    expect(health().textContent).toContain("run-fail");
    await click(rowByName("정상 규칙"));
    expect(q('[data-testid="automation-health"]')).toBeNull();
    expect(detail().textContent).not.toContain("고장 정지");
    await click(rowByName("고장 규칙"));
    await click(buttonIn(health(), "서킷 리셋")!);
    await waitUntil(() => expect(q('[data-testid="automation-health"]')).toBeNull());
    expect(server.calls.find(call => call.method === "POST" && call.path.endsWith("/rules/rule-tripped/state"))!.body).toEqual({ expectedVersion: 4, resetHealth: true });
  });

  it("toggles optimistically, serializes rapid clicks to the last value", async () => {
    const first = deferred<Response>();
    let stateCalls = 0;
    const server = new FakeAutomation({ rules: [makeRule({ id: "rule-toggle", name: "토글 규칙", enabled: false, version: 1 })] });
    server.intercept = (method, path, _params, body) => {
      if (method !== "POST" || !path.endsWith("/rules/rule-toggle/state")) return undefined;
      stateCalls += 1;
      if (stateCalls === 1) return first.promise;
      const rule = { ...server.rules[0]!, enabled: Boolean(body!.enabled), version: Number(body!.expectedVersion) + 1 };
      server.rules = [rule];
      return Response.json({ rule });
    };
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(q('[role="switch"][aria-label="규칙 활성화"]')).toBeTruthy());
    const toggle = () => q<HTMLButtonElement>('[role="switch"][aria-label="규칙 활성화"]')!;
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    await click(toggle());
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    await click(toggle());
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    const stateCallList = () => server.calls.filter(call => call.method === "POST" && call.path.endsWith("/rules/rule-toggle/state"));
    await waitUntil(() => expect(stateCallList().length).toBe(1));
    expect(stateCallList()[0]!.body).toEqual({ expectedVersion: 1, enabled: true });
    first.resolve(Response.json({ rule: { ...server.rules[0]!, enabled: true, version: 2 } }));
    await waitUntil(() => expect(stateCallList().length).toBe(2));
    expect(stateCallList()[1]!.body).toEqual({ expectedVersion: 2, enabled: false });
    await waitUntil(() => expect(toggle().getAttribute("aria-checked")).toBe("false"));
  });

  it("rolls the toggle back and announces the failure", async () => {
    const failed = deferred<Response>();
    const server = new FakeAutomation({ rules: [makeRule({ id: "rule-fail", name: "실패 규칙", enabled: true, version: 2 })] });
    server.intercept = (method, path) => method === "POST" && path.endsWith("/rules/rule-fail/state") ? failed.promise : undefined;
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(q('[role="switch"][aria-label="규칙 활성화"]')).toBeTruthy());
    const toggle = () => q<HTMLButtonElement>('[role="switch"][aria-label="규칙 활성화"]')!;
    await click(toggle());
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    failed.resolve(Response.json({ detail: "저장 실패" }, { status: 500 }));
    await waitUntil(() => {
      expect(q('[role="alert"]')!.textContent).toContain("규칙 상태를 바꾸지 못했습니다.");
      expect(toggle().getAttribute("aria-checked")).toBe("true");
    });
  });

  it("starts a preset rule from an empty folder and saves the preset reference", async () => {
    const server = new FakeAutomation({ rules: [] });
    await view.render(<AutomationWorkspace mode="folder" folderId="folder-a" folderName="앰버" request={server.request} />);
    await waitUntil(() => expect(buttonIn(view.container, "3회 실패 규칙으로 시작")).toBeTruthy());
    await click(buttonIn(view.container, "3회 실패 규칙으로 시작")!);
    expect(q<HTMLInputElement>('input[aria-label="이름"]')!.value).toBe("3회 실패 시 에스컬레이션");
    const preview = () => q('[data-testid="automation-json-preview"]')!.textContent;
    expect(preview()).toContain('"type": "threshold"');
    expect(preview()).toContain('"threshold": 3');
    const threshold = q<HTMLInputElement>('input[aria-label="임계값"]')!;
    await typeInto(threshold, "5");
    expect(preview()).toContain('"threshold": 5');
    await typeInto(threshold, "3");
    await click(buttonByText("만들기", view.container));
    await waitUntil(() => expect(server.calls.some(call => call.method === "POST" && call.path.endsWith("/rules"))).toBe(true));
    const create = server.calls.find(call => call.method === "POST" && call.path.endsWith("/rules"))!;
    expect(create.body).toMatchObject({ name: "3회 실패 시 에스컬레이션", scopeKind: "folder", folderId: "folder-a", preset: "three-failures@1", enabled: false });
    expect(create.body!.definition).toBeUndefined();
    await waitUntil(() => {
      expect(rowByName("3회 실패 시 에스컬레이션")).toBeTruthy();
      expect(q<HTMLInputElement>('input[aria-label="이름"]')!.value).toBe("3회 실패 시 에스컬레이션");
      expect(buttonIn(view.container, "만들기")).toBeUndefined();
      expect(buttonByText("저장", view.container)).toBeTruthy();
      expect(preview()).toContain('"threshold": 3');
    });
  });

  it("switches between list and detail with the folder back button", async () => {
    const server = new FakeAutomation({ rules: [makeRule({ id: "rule-one", name: "첫 규칙" })] });
    await view.render(<AutomationWorkspace mode="folder" folderId="folder-a" folderName="앰버" request={server.request} />);
    await waitUntil(() => expect(rowByName("첫 규칙")).toBeTruthy());
    const root = () => q<HTMLElement>('[data-testid="automation-workspace"]')!;
    expect(root().getAttribute("data-detail-open")).toBe("true");
    await click(q<HTMLButtonElement>('[data-testid="automation-back"]')!);
    expect(root().getAttribute("data-detail-open")).toBe("false");
    expect(q('[data-testid="automation-back"]')).toBeNull();
    await click(rowByName("첫 규칙"));
    expect(root().getAttribute("data-detail-open")).toBe("true");
    expect(q('[data-testid="automation-back"]')).toBeTruthy();
  });

  it("edits with live JSON preview, opens advanced settings and focuses the first 422 field", async () => {
    const server = new FakeAutomation({ rules: [makeRule({ id: "rule-edit", name: "편집 규칙", version: 2 })] });
    let putCount = 0;
    server.intercept = (method, path, _params, body) => {
      if (method !== "PUT" || !path.endsWith("/rules/rule-edit")) return undefined;
      putCount += 1;
      if (putCount === 1) return Response.json({ detail: "Invalid rule definition", errors: [{ path: "definition.cooldownSeconds", message: "0보다 커야 합니다" }] }, { status: 422 });
      return Response.json({ rule: { ...server.rules[0]!, version: body!.expectedVersion + 1, revision: { ...server.rules[0]!.revision!, definition: body!.definition } } });
    };
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(q('input[aria-label="임계값"]')).toBeTruthy());
    const advanced = () => q<HTMLDetailsElement>('[data-testid="automation-advanced"]')!;
    expect(advanced().open).toBe(false);
    await typeInto(q<HTMLInputElement>('input[aria-label="임계값"]')!, "5");
    expect(q('[data-testid="automation-json-preview"]')!.textContent).toContain('"threshold": 5');
    await click(buttonByText("저장", view.container));
    await waitUntil(() => {
      expect(q('[data-testid="automation-form-errors"]')!.textContent).toContain("고칠 항목이 있습니다.");
      expect(q('[data-error-path="definition.cooldownSeconds"]')!.textContent).toContain("0보다 커야 합니다");
      expect(advanced().open).toBe(true);
      expect(document.activeElement?.getAttribute("aria-label")).toBe("쿨다운(초)");
    });
    const puts = () => server.calls.filter(call => call.method === "PUT" && call.path.endsWith("/rules/rule-edit"));
    expect(puts()[0]!.body).toMatchObject({ expectedVersion: 2, name: "편집 규칙" });
    expect(puts()[0]!.body!.definition.trigger.threshold).toBe(5);
    await typeInto(q<HTMLInputElement>('input[aria-label="쿨다운(초)"]')!, "7200");
    await click(buttonByText("저장", view.container));
    await waitUntil(() => expect(puts().length).toBe(2));
    expect(puts()[1]!.body).toMatchObject({ expectedVersion: 2 });
    expect(puts()[1]!.body!.definition.cooldownSeconds).toBe(7200);
    expect(puts()[1]!.body!.definition.trigger.threshold).toBe(5);
    await waitUntil(() => {
      expect(q('[data-testid="automation-form-errors"]')).toBeNull();
      expect(q('[data-error-path="definition.cooldownSeconds"]')).toBeNull();
    });
  });

  it("restores an approved revision with one click from the revision tab", async () => {
    const server = new FakeAutomation({ rules: [makeRule({ id: "rule-rev", name: "리비전 규칙", activeRevisionId: "rev-2", version: 5 })] });
    server.revisions = [
      revision({ revisionId: "rev-2", revisionNo: 2, status: "approved" }),
      revision({ revisionId: "rev-1", revisionNo: 1, status: "approved" }),
      revision({ revisionId: "rev-3", revisionNo: 3, status: "superseded" }),
    ];
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(rowByName("리비전 규칙")).toBeTruthy());
    expect(server.calls.some(call => call.path.includes("/revisions"))).toBe(false);
    await click(tab("리비전"));
    await waitUntil(() => expect(all('[data-testid="automation-revision-row"]').length).toBe(3));
    const row = (id: string) => q<HTMLElement>(`[data-testid="automation-revision-row"][data-revision-id="${id}"]`)!;
    expect(row("rev-2").textContent).toContain("현재 활성");
    expect(buttonIn(row("rev-2"), "복원")).toBeUndefined();
    expect(row("rev-3").textContent).toContain("대체됨");
    expect(buttonIn(row("rev-3"), "복원")).toBeUndefined();
    await click(buttonIn(row("rev-1"), "복원")!);
    await waitUntil(() => expect(server.calls.some(call => call.method === "POST" && call.path.endsWith("/rules/rule-rev/revisions/rev-1/activate"))).toBe(true));
    expect(server.calls.find(call => call.path.endsWith("/revisions/rev-1/activate"))!.body).toEqual({ expectedVersion: 5 });
    await waitUntil(() => expect(row("rev-1").textContent).toContain("현재 활성"));
    expect(row("rev-2").textContent).not.toContain("현재 활성");
  });

  it("filters runs, expands suppression details, loads more, and handles replay success and refusal", async () => {
    const server = new FakeAutomation({ rules: [makeRule({ id: "rule-runs", name: "실행 규칙" })] });
    server.runs = [run({ runId: "run-a" }), run({ runId: "run-b", state: "completed", suppressReason: null })];
    server.extraRuns = [run({ runId: "run-c", state: "failed", suppressReason: null, error: "executor failed", replayOfRunId: "run-old" })];
    server.intercept = (method, path) => {
      if (method === "POST" && path.endsWith("/runs/run-a/replay")) return Response.json({ runId: "run-replay", replayOfRunId: "run-a" }, { status: 202 });
      if (method === "POST" && path.endsWith("/runs/run-c/replay")) return Response.json({ detail: "Cannot replay a run within the same lineage" }, { status: 403 });
      return undefined;
    };
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(rowByName("실행 규칙")).toBeTruthy());
    expect(server.calls.some(call => call.path.endsWith("/runs"))).toBe(false);
    await click(tab("실행 이력"));
    await waitUntil(() => expect(all('[data-testid="automation-run-row"]').length).toBe(2));
    const runsCalls = () => server.calls.filter(call => call.path.endsWith("/runs"));
    expect(runsCalls()[0]!.params).toMatchObject({ ruleId: "rule-runs", limit: "50" });
    expect(q('[data-run-id="run-a"]')!.textContent).toContain("억제됨");
    expect(q('[data-run-id="run-b"]')!.textContent).toContain("완료");
    const expand = buttonIn(q('[data-run-id="run-a"]')!, "자세히")!;
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    await click(expand);
    expect(buttonIn(q('[data-run-id="run-a"]')!, "접기")!.getAttribute("aria-expanded")).toBe("true");
    expect(q('[data-run-id="run-a"] [data-testid="automation-run-details"]')!.textContent).toContain("억제 사유: cooldown");
    await pickSelect(q<HTMLButtonElement>('[aria-label="실행 상태 필터"]')!, "억제됨");
    await waitUntil(() => {
      const filtered = runsCalls().filter(call => call.params.state === "suppressed");
      expect(filtered.length).toBe(1);
      expect(filtered[0]!.params.limit).toBe("50");
    });
    await waitUntil(() => { expect(all('[data-testid="automation-run-row"]').length).toBe(1); expect(q('[data-run-id="run-a"]')).toBeTruthy(); });
    await pickSelect(q<HTMLButtonElement>('[aria-label="실행 상태 필터"]')!, "전체 상태");
    await waitUntil(() => expect(all('[data-testid="automation-run-row"]').length).toBe(2));
    await click(buttonByText("더 불러오기", view.container));
    await waitUntil(() => expect(q('[data-run-id="run-c"]')).toBeTruthy());
    await click(buttonIn(q('[data-run-id="run-a"]')!, "리플레이")!);
    await waitUntil(() => expect(view.container.textContent).toContain("run-replay"));
    await click(buttonIn(q('[data-run-id="run-c"]')!, "리플레이")!);
    await waitUntil(() => expect(q('[role="alert"]')!.textContent).toContain("같은 계보의 실행은 다시 실행할 수 없습니다."));
  });

  it("saves folder triage bindings with expectedVersion and clears them", async () => {
    const server = new FakeAutomation({
      rules: [makeRule({ id: "rule-folder", name: "폴더 규칙", scopeKind: "folder", folderId: "folder-a" })],
      bindings: { folderId: "folder-a", bindings: {}, version: 1 },
    });
    await view.render(<AutomationWorkspace mode="folder" folderId="folder-a" folderName="앰버" request={server.request} />);
    await waitUntil(() => expect(q('[aria-label="분류 에이전트"]')).toBeTruthy());
    const card = q<HTMLElement>('[data-testid="automation-bindings"]')!;
    expect(q('[data-testid="automation-bindings-version"]')!.textContent).toContain("1");
    await pickSelect(q<HTMLButtonElement>('[aria-label="분류 에이전트"]')!, "분류 프로필");
    await click(buttonIn(card, "바인딩 저장")!);
    await waitUntil(() => expect(server.calls.some(call => call.method === "PUT" && call.path.endsWith("/folders/folder-a/bindings"))).toBe(true));
    const puts = () => server.calls.filter(call => call.method === "PUT" && call.path.endsWith("/bindings"));
    expect(puts()[0]!.body).toEqual({ expectedVersion: 1, bindings: { triage: "agent-q" } });
    await waitUntil(() => expect(q('[data-testid="automation-bindings-version"]')!.textContent).toContain("2"));
    await pickSelect(q<HTMLButtonElement>('[aria-label="분류 에이전트"]')!, "지정 안 함");
    await click(buttonIn(card, "바인딩 저장")!);
    await waitUntil(() => expect(puts().length).toBe(2));
    expect(puts()[1]!.body).toEqual({ expectedVersion: 2, bindings: { triage: null } });
  });

  it("cancels unsaved rule edits and restores the initial editor values", async () => {
    const server = new FakeAutomation({ rules: [makeRule({ id: "rule-cancel", name: "취소 규칙", version: 2 })] });
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(q<HTMLInputElement>('input[aria-label="이름"]')).toBeTruthy());
    const nameInput = () => q<HTMLInputElement>('input[aria-label="이름"]')!;
    expect(nameInput().value).toBe("취소 규칙");
    await typeInto(nameInput(), "바뀐 이름");
    await typeInto(q<HTMLInputElement>('input[aria-label="임계값"]')!, "5");
    expect(nameInput().value).toBe("바뀐 이름");
    expect(q('[data-testid="automation-json-preview"]')!.textContent).toContain('"threshold": 5');
    await click(buttonByText("취소", view.container));
    await waitUntil(() => {
      expect(nameInput().value).toBe("취소 규칙");
      expect(q('[data-testid="automation-json-preview"]')!.textContent).toContain('"threshold": 3');
    });
    expect(server.calls.some(call => call.method === "PUT")).toBe(false);
  });

  it("keeps the chosen triage selection when a bindings save conflicts", async () => {
    const server = new FakeAutomation({
      rules: [makeRule({ id: "rule-bindings", name: "바인딩 규칙", scopeKind: "folder", folderId: "folder-a" })],
      bindings: { folderId: "folder-a", bindings: {}, version: 1 },
    });
    let conflict = true;
    server.intercept = (method, path) => {
      if (method !== "PUT" || !path.endsWith("/folders/folder-a/bindings") || !conflict) return undefined;
      conflict = false;
      server.bindings = { folderId: "folder-a", bindings: { triage: "agent-server" }, version: 2 };
      return Response.json({ detail: "conflict" }, { status: 409 });
    };
    await view.render(<AutomationWorkspace mode="folder" folderId="folder-a" folderName="앰버" request={server.request} />);
    await waitUntil(() => expect(q('[aria-label="분류 에이전트"]')).toBeTruthy());
    const card = q<HTMLElement>('[data-testid="automation-bindings"]')!;
    await pickSelect(q<HTMLButtonElement>('[aria-label="분류 에이전트"]')!, "분류 프로필");
    await click(buttonIn(card, "바인딩 저장")!);
    await waitUntil(() => {
      expect(q('[data-testid="automation-bindings-version"]')!.textContent).toContain("2");
      expect(q('[aria-label="분류 에이전트"]')!.textContent).toContain("분류 프로필");
      expect(q('[role="alert"]')!.textContent).toContain("다른 곳에서 먼저 바뀌었습니다.");
    });
    const puts = () => server.calls.filter(call => call.method === "PUT" && call.path.endsWith("/bindings"));
    expect(puts()[0]!.body).toEqual({ expectedVersion: 1, bindings: { triage: "agent-q" } });
    expect(server.calls.filter(call => call.method === "GET" && call.path.endsWith("/bindings")).length).toBe(2);
    await click(buttonIn(card, "바인딩 저장")!);
    await waitUntil(() => expect(puts().length).toBe(2));
    expect(puts()[1]!.body).toEqual({ expectedVersion: 2, bindings: { triage: "agent-q" } });
  });

  it("stops and resumes with a reason and reflects global and folder kill switch states", async () => {
    const server = new FakeAutomation({ rules: [makeRule({ id: "rule-global", name: "전역 규칙" })] });
    const killerPuts = () => server.calls.filter(call => call.method === "PUT" && call.path.endsWith("/kill-switch"));
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(rowByName("전역 규칙")).toBeTruthy());
    const stopSwitch = () => q<HTMLButtonElement>('[role="switch"][aria-label="전체 자동화 중지"]')!;
    expect(stopSwitch().getAttribute("aria-checked")).toBe("false");
    await click(stopSwitch());
    await waitUntil(() => expect(dialog()).toBeTruthy());
    await typeInto(dialog()!.querySelector("textarea")!, "배포 점검");
    await click(buttonIn(dialog()!, "정지")!);
    await waitUntil(() => expect(killerPuts().length).toBe(1));
    expect(killerPuts()[0]!.body).toEqual({ expectedVersion: 2, stopped: true, reason: "배포 점검" });
    await waitUntil(() => {
      expect(stopSwitch().getAttribute("aria-checked")).toBe("true");
      expect(view.container.textContent).toContain("자동화 실행이 정지되어 있습니다.");
    });
    await click(stopSwitch());
    await waitUntil(() => expect(dialog()!.textContent).toContain("자동화를 다시 시작할까요?"));
    await click(buttonIn(dialog()!, "다시 시작")!);
    await waitUntil(() => expect(stopSwitch().getAttribute("aria-checked")).toBe("false"));

    server.kill = { version: 5, global: true, folders: [], folderEntries: {} };
    server.rules = [makeRule({ id: "rule-folder", name: "폴더 규칙", scopeKind: "folder", folderId: "folder-a" })];
    await view.dispose();
    view = createDomView();
    await view.render(<AutomationWorkspace mode="folder" folderId="folder-a" folderName="앰버" request={server.request} />);
    await waitUntil(() => expect(q('[aria-label="이 폴더 자동화 중지"]')).toBeTruthy());
    expect(q('[aria-label="이 폴더 자동화 중지"]')!.getAttribute("aria-checked")).toBe("true");
    expect(q('[aria-label="이 폴더 자동화 중지"]')!.getAttribute("aria-disabled")).toBe("true");
    expect(view.container.textContent).toContain("전체 비상 정지가 켜져 있습니다.");

    server.kill = { version: 4, global: false, folders: ["folder-a"], folderEntries: { "folder-a": { stopped: true, updatedBy: "admin@example.invalid", updatedAt: "2026-12-29T03:00:00Z", reason: "점검" } } };
    await view.dispose();
    view = createDomView();
    await view.render(<AutomationWorkspace mode="folder" folderId="folder-a" folderName="앰버" request={server.request} />);
    await waitUntil(() => expect(q('[data-testid="automation-kill-meta"]')).toBeTruthy());
    const meta = q('[data-testid="automation-kill-meta"]')!.textContent!;
    expect(meta).toContain("admin@example.invalid");
    expect(meta).toContain("점검");
    expect(meta).toContain("2026");
    const before = killerPuts().length;
    await click(q<HTMLButtonElement>('[aria-label="이 폴더 자동화 중지"]')!);
    await waitUntil(() => expect(dialog()).toBeTruthy());
    await click(buttonIn(dialog()!, "다시 시작")!);
    await waitUntil(() => expect(killerPuts().length).toBe(before + 1));
    expect(killerPuts().at(-1)!.body).toEqual({ expectedVersion: 4, stopped: false, folderId: "folder-a" });
  });

  it("shows load failure with retry and recovers", async () => {
    const server = new FakeAutomation({ rules: [makeRule({ id: "rule-retry", name: "재시도 규칙" })] });
    let failures = 1;
    server.intercept = (method, path) => {
      if (method === "GET" && path.endsWith("/catalog") && failures > 0) {
        failures -= 1;
        return Response.json({ detail: "서버 오류" }, { status: 500 });
      }
      return undefined;
    };
    await view.render(<AutomationWorkspace mode="global" request={server.request} />);
    await waitUntil(() => expect(q('[data-testid="automation-load-error"]')!.textContent).toContain("서버 오류"));
    await click(buttonIn(q('[data-testid="automation-load-error"]')!, "다시 시도")!);
    await waitUntil(() => expect(rowByName("재시도 규칙")).toBeTruthy());
  });
});
