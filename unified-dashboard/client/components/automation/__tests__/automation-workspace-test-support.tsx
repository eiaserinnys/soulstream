import { act } from "react";
import { expect, vi } from "vitest";
import type {
  AutomationCatalog, AutomationRule, AutomationRun, FolderBindings, KillSwitchView, RevisionDiffChange, RuleDefinition, SerializedRevision,
} from "../../../lib/automation-api";
import { click, createDomView, enableReactAct, settleTicks, type DomView } from "../../../tests/dom_test_helpers";

import { SettingsLeaveConfirm } from "../../agent-settings/SettingsSaveBar";
import { SettingsDraftContext, useSettingsDraftHost } from "../../config/settings-draft";
import { AutomationWorkspace } from "../AutomationWorkspace";

export const catalog: AutomationCatalog = {
  schemaVersion: 1,
  events: [
    { type: "card.status_entered", lineage: "inherit" }, { type: "card.work_failed", lineage: "inherit" },
    { type: "card.attempt_succeeded", lineage: "inherit" }, { type: "card.completed", lineage: "inherit" },
    { type: "card.cancelled", lineage: "inherit" }, { type: "card.reopened", lineage: "root" },
    { type: "card.manual_reset", lineage: "root" }, { type: "automation.run_suppressed", lineage: "inherit" },
    { type: "card.review_requested", lineage: "inherit" }, { type: "card.review_passed", lineage: "inherit" },
    { type: "card.review_rejected", lineage: "inherit" }, { type: "card.advice_recorded", lineage: "inherit" },
    { type: "librarian.reply_recorded", lineage: "inherit" }, { type: "card.transition_attempted", lineage: "inherit" },
    { type: "card.owner_override_recorded", lineage: "root" }, { type: "publish.gate_evaluated", lineage: "inherit" },
  ],
  facts: [
    "card.linkedAs", "card.status", "card.folderId", "card.archived", "actor.kind",
    "actor.independentOfSource", "card.assigneeAgentId", "card.unitKey", "card.ownerAcceptedAsIs",
    "card.ownerReviewRequired", "card.hasStandingPublishApproval", "card.hasUnpassedCommits",
    "card.publishReviewVerdict", "card.hasUnpushedCommits", "review.consecutiveFailsSincePass",
    "event.headShaMatchesCardHead", "event.adviceVerdict", "event.overrideKind", "event.toStatus",
    "event.fromStatus", "capability.librarian.eligible", "librarian.has_pending_reply", "trigger.id",
  ],
  actions: [
    { type: "create_linked_card", terminal: false },
    { type: "intervene_session", terminal: false },
    { type: "deny", terminal: true },
    { type: "reassign_card", terminal: false },
    { type: "ask_question", terminal: true },
  ],
  roles: ["triage", "advisor", "implementer", "repoPusher"],
  presets: ["three-failures@1", "librarian@1", "require-review-pass@1", "publish-gate@1", "spawn-publish-card@1"],
  planes: ["guard", "automation"],
  processStages: ["failure_response", "review", "publish", "closing", "recurring_report", "session_assignment", "deploy"],
  capabilities: {
    presetParameters: true, revisions: true, replay: true, killSwitch: true, folderBindings: true,
    cardReset: true, shadowMode: true, requireApproval: true, folderMaxHop: false,
    guardPlane: true, processView: true, simulation: true, publishGate: true, recurringFacade: true,
  },
};

const DIFF_FIELDS = [
  "plane", "trigger", "additionalTriggers", "mode", "when", "onUnknown",
  "requireApproval", "processStage", "then", "cooldownSeconds", "maxPerDay",
] as const;

export function diffDefinitionChanges(before: RuleDefinition | null, after: RuleDefinition): RevisionDiffChange[] {
  const changes: RevisionDiffChange[] = [];
  const beforeRecord = (before ?? {}) as Record<string, unknown>;
  const afterRecord = after as Record<string, unknown>;
  for (const field of DIFF_FIELDS) {
    const beforeValue = beforeRecord[field] ?? null;
    const afterValue = afterRecord[field] ?? null;
    if (JSON.stringify(beforeValue) !== JSON.stringify(afterValue)) {
      changes.push({ field, before: beforeValue, after: afterValue });
    }
  }
  return changes;
}

export const definition = (): RuleDefinition => ({
  plane: "automation",
  trigger: { id: "failures", type: "threshold", event: "card.work_failed", distinctBy: "terminationKey", threshold: 3, windowDays: 30 },
  when: { fact: "card.linkedAs", op: "in", value: [null, "ci_fix"] },
  then: [{ type: "create_linked_card", terminal: false, linkType: "escalation", returnOn: ["done", "cancelled"], assigneeBinding: "triage", folder: "source" }],
  cooldownSeconds: 3600,
  maxPerDay: 10,
});

export const revision = (overrides: Partial<SerializedRevision> = {}): SerializedRevision => ({
  revisionId: "rev-2", ruleId: "rule-1", revisionNo: 2, baseRevisionId: "rev-1", schemaVersion: 1, status: "approved",
  definition: definition(), executionBinding: null, authoredByKind: "user", authoredByUserId: "admin",
  authoredBySessionId: null, approvedByUserId: "admin", approvedAt: "2026-12-29T00:00:00Z", reason: null,
  createdAt: "2026-12-29T00:00:00Z", ...overrides,
});

export const makeRule = (overrides: Partial<AutomationRule> = {}): AutomationRule => ({
  id: "rule-1", name: "기본 규칙", description: "기본 설명", plane: "automation", scopeKind: "system",
  scopeTargetId: null, folderId: null, inheritToChildren: true, ownerKind: "system", ownerId: null,
  activeRevisionId: "rev-2", presetId: "three-failures@1", presetVersion: 1, presetMode: "managed", enabled: false,
  healthState: "healthy", consecutiveFailures: 0, lastError: null, trippedAt: null, archived: false, archivedAt: null,
  version: 2, createdByUserId: "admin", createdAt: "2026-12-29T00:00:00Z", updatedAt: "2026-12-29T00:00:00Z",
  revision: revision(), lastFailedRun: null, ...overrides,
});

export const run = (overrides: Partial<AutomationRun> = {}): AutomationRun => ({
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

export class FakeAutomation {
  rules: AutomationRule[];
  revisions: SerializedRevision[];
  runs: AutomationRun[] = [];
  extraRuns: AutomationRun[] = [];
  kill: KillSwitchView;
  bindings: FolderBindings;
  calls: Array<{ method: string; path: string; params: Record<string, string>; body: Body }> = [];
  intercept?: Intercept;
  shadow: any = { summary: { total: 0, matched: 0, mismatched: 0, uncompared: 0 }, comparisons: [], nextCursor: null };
  simulation: any = { evaluatedAt: "2026-12-30T00:00:00Z", eventType: "card.work_failed", killSwitchActive: false, results: [] };
  proposalSeq = 0;
  constructor(init: { rules?: AutomationRule[]; bindings?: FolderBindings; kill?: KillSwitchView } = {}) {
    this.rules = init.rules?.map(rule => ({ ...rule })) ?? [];
    this.revisions = [revision({ revisionId: "rev-2", revisionNo: 2 }), revision({ revisionId: "rev-1", revisionNo: 1 })];
    this.bindings = init.bindings ?? { folderId: "folder-a", bindings: {}, version: 1 };
    this.kill = init.kill ?? { version: 2, global: false, folders: [], folderEntries: {} };
  }
  diffFor(rule: AutomationRule, revisionId: string) {
    const rev = this.revisions.find(item => item.revisionId === revisionId);
    if (!rev) return null;
    const base = rev.baseRevisionId ? this.revisions.find(item => item.revisionId === rev.baseRevisionId) ?? null : null;
    const current = rule.activeRevisionId ? this.revisions.find(item => item.revisionId === rule.activeRevisionId) ?? null : null;
    return {
      revision: rev, baseRevision: base, currentActiveRevision: current,
      baseConflict: Boolean(base && current && base.revisionId !== current.revisionId),
      changes: diffDefinitionChanges(base?.definition ?? null, rev.definition),
    };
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
        const activated = this.revisions.find(item => item.revisionId === activate[1]);
        if (!activated) return Response.json({ detail: "Revision not found" }, { status: 404 });
        const updated = { ...rule, activeRevisionId: activate[1]!, version: body!.expectedVersion + 1, revision: activated };
        this.rules = this.rules.map(item => item.id === id ? updated : item);
        return Response.json({ rule: updated });
      }
      const diff = rest!.match(/^\/revisions\/([^/]+)\/diff$/);
      if (diff && method === "GET") {
        const result = this.diffFor(rule, diff[1]!);
        if (!result) return Response.json({ detail: "Revision not found" }, { status: 404 });
        return Response.json(result);
      }
      const approve = rest!.match(/^\/revisions\/([^/]+)\/approve$/);
      if (approve && method === "POST") {
        const target = this.revisions.find(item => item.revisionId === approve[1]);
        if (!target) return Response.json({ detail: "Revision not found" }, { status: 404 });
        const approved = { ...target, status: "approved" as const, approvedByUserId: "admin", approvedAt: "2026-12-30T00:00:00Z" };
        this.revisions = this.revisions.map(item => item.revisionId === approved.revisionId ? approved : item);
        const updated = {
          ...rule, activeRevisionId: approved.revisionId, version: rule.version + 1, revision: approved,
          pendingProposalCount: Math.max(0, (rule.pendingProposalCount ?? 0) - 1),
        };
        this.rules = this.rules.map(item => item.id === id ? updated : item);
        return Response.json({ rule: updated, revision: approved });
      }
      const reject = rest!.match(/^\/revisions\/([^/]+)\/reject$/);
      if (reject && method === "POST") {
        const target = this.revisions.find(item => item.revisionId === reject[1]);
        if (!target) return Response.json({ detail: "Revision not found" }, { status: 404 });
        const rejected = { ...target, status: "rejected" as const, reason: body?.reason ?? null };
        this.revisions = this.revisions.map(item => item.revisionId === rejected.revisionId ? rejected : item);
        const updated = { ...rule, pendingProposalCount: Math.max(0, (rule.pendingProposalCount ?? 0) - 1) };
        this.rules = this.rules.map(item => item.id === id ? updated : item);
        return Response.json({ rule: updated, revision: rejected });
      }
      const proposals = rest === "/proposals" && method === "POST";
      if (proposals) {
        this.proposalSeq += 1;
        const proposal = revision({
          ruleId: id, revisionId: `rev-proposal-${this.proposalSeq}`, revisionNo: 10 + this.proposalSeq,
          status: "proposed", baseRevisionId: body?.baseRevisionId ?? rule.activeRevisionId,
          definition: body?.definition ?? rule.revision?.definition ?? definition(), reason: body?.reason ?? null,
        });
        this.revisions = [proposal, ...this.revisions];
        const updated = { ...rule, pendingProposalCount: (rule.pendingProposalCount ?? 0) + 1, latestProposal: proposal };
        this.rules = this.rules.map(item => item.id === id ? updated : item);
        return Response.json({ rule: updated, proposal });
      }
    }
    if (path === "/api/settings/automation/shadow/comparisons" && method === "GET") return Response.json(this.shadow);
    if (path === "/api/settings/automation/simulate" && method === "POST") return Response.json(this.simulation);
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

export let view: DomView;
export const intersectionCallbacks: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
export function setupDom(): void {
  enableReactAct();
  view = createDomView();
  intersectionCallbacks.length = 0;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) { intersectionCallbacks.push(cb); }
    observe() {}
    disconnect() {}
    unobserve() {}
  });
}
export async function disposeDom(): Promise<void> { await view.dispose(); }
export async function resetView(): Promise<void> { await view.dispose(); view = createDomView(); }
export async function emitIntersect(): Promise<void> {
  await act(async () => { for (const cb of [...intersectionCallbacks]) cb([{ isIntersecting: true }]); await Promise.resolve(); });
}

export const q = <T extends Element>(selector: string, root: ParentNode = view.container) => root.querySelector<T>(selector);
export const all = <T extends Element>(selector: string) => [...view.container.querySelectorAll<T>(selector)];
export const rowByName = (name: string) => all<HTMLButtonElement>("[data-settings-list-row]").find(row => row.textContent?.includes(name))!;
export const buttonIn = (scope: ParentNode, label: string) => [...scope.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.trim() === label);
export const tab = (label: string) => all<HTMLButtonElement>('[role="tab"]').find(button => button.textContent?.trim() === label)!;
export const dialog = () => view.container.querySelector<HTMLElement>('[data-testid="automation-kill-confirm"]');

export async function waitUntil(check: () => void, turns = 60): Promise<void> {
  let last: unknown;
  for (let i = 0; i < turns; i += 1) {
    try { check(); return; } catch (error) { last = error; await settleTicks(1); }
  }
  if (last) throw last;
  check();
}

export async function pickSelect(trigger: HTMLButtonElement, label: string): Promise<void> {
  await click(trigger);
  const item = () => [...document.querySelectorAll<HTMLElement>('[data-slot="select-item"]')].find(candidate => candidate.textContent?.trim() === label);
  await waitUntil(() => expect(item()).toBeTruthy());
  await act(async () => { item()!.dispatchEvent(new MouseEvent("mousemove", { bubbles: true })); });
  await act(async () => { item()!.click(); });
}

export const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  return { promise: new Promise<T>(done => { resolve = done; }), resolve };
};

export function DraftHarness({ request, onClose }: { request: typeof fetch; onClose(): void }) {
  const host = useSettingsDraftHost();
  return (
    <SettingsDraftContext.Provider value={host.channel}>
      <button type="button" onClick={() => host.channel.leave("닫기", onClose)}>닫기</button>
      <AutomationWorkspace mode="global" request={request} />
      {host.pending ? (
        <SettingsLeaveConfirm count={host.draft?.changeCount ?? 0} destination={host.pending.destination}
          busy={Boolean(host.draft?.busy)} saveBlocked={Boolean(host.draft?.saveBlocked)}
          onStay={host.stay} onDiscard={host.discardAndLeave} onSave={() => void host.saveAndLeave()} />
      ) : null}
    </SettingsDraftContext.Provider>
  );
}
