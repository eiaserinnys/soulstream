import { describe, expect, test, vi } from "vitest";
import { evaluateCardTransitionGuards, evaluatePublishGate, type ActiveGuardRule } from "../../src/automation/guard_engine.js";
import { buildPublishGate, buildRequireReviewPass } from "../../src/automation/presets.js";
import { executeAutomationRun } from "../../src/automation/actions/run_executor.js";
import { executeAskQuestion } from "../../src/automation/actions/ask_question.js";
import { executeReassignCard } from "../../src/automation/actions/reassign_card.js";
import { nextContext } from "../../src/automation/lineage.js";
import {
  actions,
  type Action,
  type AutomationContext,
  type CardHeadRow,
  type CardReviewVerdictRow,
  type RuleDefinition,
  type RuleRow,
  type RunRow,
  type Sql,
} from "../../src/automation/types.js";

type Query = { text: string; values: unknown[] };

function createFakeSql(handler: (text: string, values: unknown[]) => unknown) {
  const queries: Query[] = [];
  const dynamic = (value: unknown) =>
    value !== null && typeof value === "object" && "__dynamic" in value
      ? (value as { __dynamic: Record<string, unknown> }).__dynamic
      : null;
  const sql = ((strings: TemplateStringsArray | Record<string, unknown>, ...values: unknown[]) => {
    if (!Array.isArray(strings)) return { __dynamic: strings };
    let text = strings[0] ?? "";
    const flat: unknown[] = [];
    for (let i = 0; i < values.length; i += 1) {
      const fields = dynamic(values[i]);
      if (fields) {
        text += `[${Object.keys(fields).join(",")}]`;
        flat.push(...Object.values(fields));
      } else {
        text += "?";
        flat.push(values[i]);
      }
      text += strings[i + 1] ?? "";
    }
    queries.push({ text, values: flat });
    return Promise.resolve(handler(text, flat));
  }) as unknown as Sql & { begin<R>(callback: (tx: Sql) => Promise<R>): Promise<R>; json(value: unknown): unknown };
  sql.begin = async (callback) => callback(sql);
  sql.json = ((value: unknown) => value) as unknown as typeof sql.json;
  return { sql, queries };
}

function ruleRow(overrides: Partial<ActiveGuardRule> = {}): ActiveGuardRule {
  const definition = overrides.definition ?? buildRequireReviewPass();
  return {
    rule_id: "r7", name: "검수 통과 필요", description: "", plane: "guard",
    scope_kind: "folder", scope_target_id: "folder-1", folder_id: "folder-1",
    inherit_to_children: false, owner_kind: "system", owner_id: null,
    active_revision_id: "rev-1", preset_id: "require-review-pass@1", preset_version: 1,
    preset_mode: "managed", enabled: true, health_state: "healthy", consecutive_failures: 0,
    last_error: null, tripped_at: null, archived_at: null, version: 1,
    created_by_user_id: null, created_at: new Date("2026-01-01T00:00:00Z"),
    updated_at: new Date("2026-01-01T00:00:00Z"), ...overrides, definition,
  };
}

function head(overrides: Partial<CardHeadRow> = {}): CardHeadRow {
  return {
    card_id: "card-1", unit_key: "", head_sha: "sha-1", pushed_sha: "sha-1", worktree_id: "worktree-1",
    observed_at: new Date("2026-01-01T00:00:00Z"), updated_at: new Date("2026-01-01T00:00:00Z"), ...overrides,
  };
}

function verdict(overrides: Partial<CardReviewVerdictRow> = {}): CardReviewVerdictRow {
  return {
    verdict_id: overrides.verdict_id ?? "verdict-1", card_id: "card-1", unit_key: "", head_sha: "sha-1",
    kind: "code", verdict: "fail", reviewer_card_id: null, reviewer_session_id: null, backend: null,
    findings: [], recorded_at: new Date("2026-01-01T00:00:00Z"), ...overrides,
  };
}

function guardDb(options: {
  rules?: ActiveGuardRule[];
  heads?: CardHeadRow[];
  verdicts?: CardReviewVerdictRow[];
  folderSettings?: unknown;
  automationContext?: unknown;
  linkType?: string | null;
  card?: Record<string, unknown> | null;
  killSwitch?: boolean;
}) {
  return createFakeSql((text) => {
    if (text.includes("system_settings")) {
      return [{
        version: 1,
        value: { killSwitch: { global: options.killSwitch ?? false, folders: [] }, maxHop: 3, globalMaxPerDay: 100 },
      }];
    }
    if (text.includes("FROM automation_rules")) return options.rules ?? [];
    if (text.includes("FROM card_heads")) return options.heads ?? [];
    if (text.includes("FROM card_review_verdicts")) return options.verdicts ?? [];
    if (text.includes("FROM card_links")) return options.linkType ? [{ link_type: options.linkType }] : [];
    if (text.includes("FROM folders")) return [{ settings: options.folderSettings ?? {} }];
    if (text.includes("FROM cards")) {
      if (options.card === null) return [];
      return [{
        id: "card-1", folder_id: "folder-1", status: "running", archived: false,
        assignee_agent_id: "agent-1", assignee_session_id: "session-1", title: "카드 제목", number: 7,
        automation_context: options.automationContext ?? {}, ...(options.card ?? {}),
      }];
    }
    return [];
  });
}

const card = {
  id: "card-1", folder_id: "folder-1", status: "running", archived: false,
  assignee_agent_id: "agent-1", assignee_session_id: "session-1", automation_context: {},
};

const run = (overrides: Partial<RunRow> = {}): RunRow => ({
  run_id: "run-1", rule_id: "rule-1", revision_id: "rev-1", trigger_id: "review_passed",
  event_id: "event-1", dedupe_key: "dedupe-1", folder_id: "folder-1", subject_kind: "card",
  subject_id: "card-1", subject_key: "card-1", card_id: "card-1", unit_key: null,
  execution_principal: {}, root_event_id: "root-1", hop: 0, rule_lineage: [], generation: "1",
  state: "running", suppress_reason: null, error: null, attempts: 1,
  execute_after: new Date("2026-01-01T00:00:00Z"), completed_step_index: 0,
  input_snapshot: {
    context: { rootEventId: "root-1", hop: 0, ruleLineage: [] },
    event: { payload: { unitKey: "" }, folderId: "folder-1", cardId: "card-1", subjectId: "card-1" },
  },
  result_ref: null, replay_of_run_id: null, superseded_by_run_id: null,
  created_at: new Date("2026-01-01T00:00:00Z"), started_at: new Date("2026-01-01T00:00:00Z"),
  finished_at: null, updated_at: new Date("2026-01-01T00:00:00Z"), ...overrides,
});

const context: AutomationContext = { rootEventId: "root-1", hop: 0, ruleLineage: [] };
const event = { payload: { unitKey: "" }, folderId: "folder-1", cardId: "card-1", subjectId: "card-1" };

describe("synchronous guard plane", () => {
  test("blocks transition without consulting kill switch and exempts user actors", async () => {
    const db = guardDb({ rules: [ruleRow()], heads: [head()], verdicts: [verdict()], killSwitch: true });
    const denied = await evaluateCardTransitionGuards(
      db.sql,
      card,
      { actorKind: "agent", actorSessionId: "session-1" },
      "review",
    );
    expect(denied).toMatchObject({ allowed: false, ruleId: "r7" });
    expect(denied.allowed === false ? denied.guidance : "").toBeTruthy();
    expect(db.queries.some((query) => query.text.includes("system_settings"))).toBe(false);

    const userDb = guardDb({ rules: [ruleRow()], heads: [head()], verdicts: [verdict()], killSwitch: true });
    const allowedForUser = await evaluateCardTransitionGuards(
      userDb.sql,
      card,
      { actorKind: "user", actorUserId: "director" },
      "review",
    );
    expect(allowedForUser).toEqual({ allowed: true });
    expect(userDb.queries).toHaveLength(0);
  });

  test("allows when head is missing or passed, and pins owner override to exact head", async () => {
    const guard = ruleRow();
    const noHead = guardDb({ rules: [guard], heads: [], verdicts: [] });
    await expect(evaluateCardTransitionGuards(
      noHead.sql,
      card,
      { actorKind: "agent", actorSessionId: "session-1" },
      "review",
    )).resolves.toEqual({ allowed: true });

    const passed = guardDb({ rules: [guard], heads: [head()], verdicts: [verdict({ kind: "code", verdict: "pass" })] });
    await expect(evaluateCardTransitionGuards(
      passed.sql,
      card,
      { actorKind: "agent", actorSessionId: "session-1" },
      "review",
    )).resolves.toEqual({ allowed: true });

    const overrides = [{ kind: "accept_as_is", headSha: "sha-old", recordedAt: "2026-01-01T00:00:00Z" }];
    const sameHead = guardDb({
      rules: [guard],
      heads: [head({ head_sha: "sha-old" })],
      verdicts: [verdict({ head_sha: "sha-old" })],
      automationContext: { ownerOverrides: overrides },
    });
    const cardWithOverride = { ...card, automation_context: { ownerOverrides: overrides } };
    await expect(evaluateCardTransitionGuards(
      sameHead.sql,
      cardWithOverride,
      { actorKind: "agent", actorSessionId: "session-1" },
      "done",
    )).resolves.toEqual({ allowed: true });

    const newHead = guardDb({
      rules: [guard],
      heads: [head({ head_sha: "sha-new" })],
      verdicts: [verdict({ head_sha: "sha-new" })],
      automationContext: { ownerOverrides: overrides },
    });
    await expect(evaluateCardTransitionGuards(
      newHead.sql,
      cardWithOverride,
      { actorKind: "agent", actorSessionId: "session-1" },
      "done",
    )).resolves.toMatchObject({ allowed: false, ruleId: "r7" });
  });

  test("evaluates publish gate verdicts, overrides, standing approval, and guard rules", async () => {
    const pass = await evaluatePublishGate(guardDb({
      heads: [head()],
      verdicts: [verdict({ kind: "publish", verdict: "pass" })],
    }).sql, "card-1");
    expect(pass).toMatchObject({
      allowed: true,
      reason: "publish_verdict_pass",
      headSha: "sha-1",
      publishVerdict: "pass",
    });

    const fail = await evaluatePublishGate(guardDb({
      heads: [head()],
      verdicts: [verdict({ kind: "publish", verdict: "fail" })],
    }).sql, "card-1");
    expect(fail).toMatchObject({ allowed: false, reason: "publish_verdict_fail" });

    const r9 = ruleRow({ rule_id: "r9", name: "게시 게이트", definition: buildPublishGate() });
    const guardDenied = await evaluatePublishGate(guardDb({
      rules: [r9],
      heads: [head()],
      verdicts: [verdict({ kind: "publish", verdict: "fail" })],
    }).sql, "card-1");
    expect(guardDenied).toMatchObject({ allowed: false, reason: "guard_denied", matchedGuards: ["r9"] });

    const approval = await evaluatePublishGate(guardDb({
      rules: [r9],
      heads: [head({ head_sha: "sha-1" })],
      verdicts: [verdict({ kind: "publish", verdict: "fail", head_sha: "sha-1" })],
      automationContext: {
        ownerOverrides: [{ kind: "publish_approval", headSha: "sha-1", recordedAt: "2026-01-01T00:00:00Z" }],
      },
    }).sql, "card-1");
    expect(approval).toMatchObject({
      allowed: true,
      reason: "owner_override",
      headSha: "sha-1",
      ownerOverride: { kind: "publish_approval", headSha: "sha-1" },
      matchedGuards: [],
    });

    const wrongHeadApproval = await evaluatePublishGate(guardDb({
      rules: [r9],
      heads: [head({ head_sha: "sha-new" })],
      verdicts: [verdict({ kind: "publish", verdict: "fail", head_sha: "sha-new" })],
      automationContext: {
        ownerOverrides: [{ kind: "publish_approval", headSha: "sha-old", recordedAt: "2026-01-01T00:00:00Z" }],
      },
    }).sql, "card-1");
    expect(wrongHeadApproval).toMatchObject({ allowed: false, reason: "guard_denied", ownerOverride: null });

    const standing = await evaluatePublishGate(guardDb({
      rules: [r9],
      heads: [head()],
      verdicts: [verdict({ kind: "publish", verdict: "fail" })],
      folderSettings: { publishPolicy: { standingApproval: true } },
    }).sql, "card-1");
    expect(standing).toMatchObject({
      allowed: true,
      reason: "standing_approval",
      standingApproval: true,
      matchedGuards: [],
    });

    const ownerReview = await evaluatePublishGate(guardDb({
      heads: [head()],
      verdicts: [verdict({ kind: "publish", verdict: "pass" })],
      folderSettings: { publishPolicy: { ownerReviewRequired: true } },
    }).sql, "card-1");
    expect(ownerReview).toMatchObject({ allowed: false, reason: "owner_review_required" });
  });
});

describe("automation actions and execution", () => {
  test("run_executor suppresses a queued automation run when kill switch is active", async () => {
    const updates: Query[] = [];
    const events: Query[] = [];
    const cards = vi.fn(async () => {
      throw new Error("cards provider must not be loaded for suppressed run");
    });
    const automationRule: RuleRow = {
      ...ruleRow({ rule_id: "rule-1", plane: "automation", preset_id: "require-review-pass@1", definition: buildRequireReviewPass() }),
    };
    const db = createFakeSql((text, values) => {
      if (text.includes("FROM automation_rules")) return [automationRule];
      if (text.includes("system_settings")) {
        return [{ version: 1, value: { killSwitch: { global: true, folders: [] }, maxHop: 3, globalMaxPerDay: 100 } }];
      }
      if (text.includes("UPDATE automation_runs")) {
        updates.push({ text, values });
        return [];
      }
      if (text.includes("INSERT INTO automation_events")) {
        events.push({ text, values });
        return [{ event_id: 1 }];
      }
      return [];
    });
    await executeAutomationRun({
      sql: db.sql,
      run: run({ state: "running" }),
      cards,
      now: () => Date.parse("2026-01-01T00:00:00Z"),
    });
    expect(updates).toHaveLength(1);
    expect(updates[0]!.text).toMatch(/state\s*=\s*'suppressed'/);
    expect(updates[0]!.values).toContain("kill_switch");
    expect(events).toHaveLength(1);
    expect(cards).not.toHaveBeenCalled();
  });

  test("ask_question reuses an open question and otherwise inserts one; terminal bypasses hop limit", async () => {
    const action: Extract<Action, { type: "ask_question" }> = {
      type: "ask_question",
      to: "folder.owner",
      deliverTo: "card.assignee_session",
      questionTitleTemplate: "질문 {{cardTitle}}",
      questionTextTemplate: "{{cardTitle}}을 진행할까요?",
      options: [{ id: "accept", label: "수락", effect: "accept_as_is" }],
      terminal: true,
    };
    const openQueries: Query[] = [];
    const openDb = createFakeSql((text, values) => {
      if (text.includes("INSERT INTO card_questions")) {
        openQueries.push({ text, values });
        return [{ id: "new-question" }];
      }
      if (text.includes("FROM cards")) {
        return [{ id: "card-1", folder_id: "folder-1", title: "카드 제목", number: 7, assignee_session_id: "session-1" }];
      }
      if (text.includes("FROM card_questions") && text.includes("answer IS NULL")) return [{ id: "existing-question" }];
      return [];
    });
    await expect(executeAskQuestion({
      sql: openDb.sql,
      run: run(),
      action,
      context,
      event,
      nowMs: Date.parse("2026-01-01T00:00:00Z"),
    })).resolves.toEqual({
      kind: "completed",
      resultRef: { questionId: "existing-question", reused: true },
    });
    expect(openQueries).toHaveLength(0);

    const insertQueries: Query[] = [];
    const insertDb = createFakeSql((text, values) => {
      if (text.includes("INSERT INTO card_questions")) {
        insertQueries.push({ text, values });
        return [{ id: "new-question" }];
      }
      if (text.includes("FROM cards")) {
        return [{ id: "card-1", folder_id: "folder-1", title: "카드 제목", number: 7, assignee_session_id: "session-1" }];
      }
      if (text.includes("FROM card_questions") && text.includes("answer IS NULL")) return [];
      return [];
    });
    const inserted = await executeAskQuestion({
      sql: insertDb.sql,
      run: run(),
      action,
      context,
      event,
      nowMs: Date.parse("2026-01-01T00:00:00Z"),
    });
    expect(inserted).toMatchObject({ kind: "completed", resultRef: { questionId: expect.any(String), reused: false } });
    expect(insertQueries).toHaveLength(1);
    expect(insertQueries[0]!.values).toContain("session-1");
    expect(insertQueries[0]!.values).toContainEqual(action.options);

    expect(actions.ask_question.terminal).toBe(true);
    const maxHopContext = { rootEventId: "root-1", hop: 3, ruleLineage: [] };
    const entry = { ruleId: "rule-1", subjectKey: "card-1", generation: 1 };
    expect(nextContext(maxHopContext, entry, 3, false)).toBeNull();
    expect(nextContext(maxHopContext, entry, 3, actions.ask_question.terminal)).not.toBeNull();
  });

  test("reassign_card resolves folder binding and preserves worktree and review count", async () => {
    const updateQueries: Query[] = [];
    const commentQueries: Query[] = [];
    const db = createFakeSql((text, values) => {
      if (text.includes("UPDATE cards")) {
        updateQueries.push({ text, values });
        return [];
      }
      if (text.includes("FROM cards")) {
        return [{
          id: "card-1", folder_id: "folder-1", title: "카드 제목", number: 9,
          assignee_kind: "agent", assignee_agent_id: "agent-old", assignee_session_id: null,
        }];
      }
      if (text.includes("FROM folders")) {
        return [{ settings: { automationBindings: { implementer: "agent-new" } } }];
      }
      if (text.includes("card_comments")) {
        commentQueries.push({ text, values });
        return [];
      }
      return [];
    });
    const action: Extract<Action, { type: "reassign_card" }> = {
      type: "reassign_card",
      assigneeBinding: "implementer",
      keepWorktree: true,
      keepReviewCount: true,
      handoffTemplate: "새 담당: {{cardTitle}}",
    };
    await expect(executeReassignCard({
      sql: db.sql,
      run: run(),
      action,
      context,
      event,
      nowMs: Date.parse("2026-01-01T00:00:00Z"),
    })).resolves.toEqual({
      kind: "completed",
      resultRef: { cardId: "card-1", assigneeAgentId: "agent-new", previousAssigneeAgentId: "agent-old" },
    });
    expect(updateQueries).toHaveLength(1);
    expect(updateQueries[0]!.text).toContain("assignee_agent_id");
    expect(updateQueries[0]!.values).toContain("agent-new");
    expect(updateQueries[0]!.values).toContain("card-1");
    expect(updateQueries[0]!.text).not.toContain("card_heads");
    expect(updateQueries[0]!.text).not.toContain("card_review_verdicts");
    expect(commentQueries).toHaveLength(1);
    expect(commentQueries[0]!.values.some((value) => String(value).includes("새 담당:"))).toBe(true);

    const missingUpdate: Query[] = [];
    const missingDb = createFakeSql((text, values) => {
      if (text.includes("UPDATE cards")) {
        missingUpdate.push({ text, values });
        return [];
      }
      if (text.includes("FROM cards")) {
        return [{ id: "card-1", folder_id: "folder-1", title: "카드 제목", number: 9, assignee_agent_id: null }];
      }
      if (text.includes("FROM folders")) return [{ settings: { automationBindings: { triage: "agent-t" } } }];
      return [];
    });
    await expect(executeReassignCard({
      sql: missingDb.sql,
      run: run(),
      action,
      context,
      event,
      nowMs: Date.parse("2026-01-01T00:00:00Z"),
    })).resolves.toEqual({ kind: "suppressed", reason: "setup_required" });
    expect(missingUpdate).toHaveLength(0);
  });
});

const _definitionTypeCheck: RuleDefinition = buildRequireReviewPass();
void _definitionTypeCheck;
