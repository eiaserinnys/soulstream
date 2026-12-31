import { randomUUID } from "node:crypto";
import * as repo from "./repository.js";
import type { AutomationContext, RuleRow, Sql } from "./types.js";
import type { LibrarianScheduleEvaluation } from "../librarian/librarian.js";

export type ShadowAutomationDecision = {
  triggerId: string;
  wouldFire: boolean;
  reason: string | null;
  targetSessionId?: string | null;
  nextRunAt?: string | null;
};

export type LibrarianLegacyDecision = {
  wouldFire: boolean;
  triggerKind: "regular" | "extra" | null;
  reason: string | null;
  sessionId: string | null;
  nextRunAt: string | null;
  regularAt: string | null;
  extraAt: string | null;
  hasPendingReply: boolean;
};

export type LibrarianShadowResultRef = {
  mode: "shadow";
  presetId: string;
  matched: boolean;
  mismatchFields: string[];
  sideEffectsExecuted: false;
  evaluatedAt: string;
  automationDecision: {
    triggerId: string;
    wouldFire: boolean;
    reason: string | null;
    targetSessionId: string | null;
    nextRunAt: string | null;
  };
  legacyDecision: LibrarianLegacyDecision;
};

export type NonLibrarianShadowResultRef = {
  mode: "shadow";
  presetId: string | null;
  matched: null;
  mismatchFields: string[];
  sideEffectsExecuted: false;
  evaluatedAt: string;
  automationDecision: ShadowAutomationDecision;
  legacyDecision: null;
};

export function buildLibrarianShadowResultRef(input: {
  presetId: string;
  evaluatedAt: string;
  automationDecision: {
    triggerId: string;
    wouldFire: boolean;
    reason: string | null;
    targetSessionId: string | null;
    nextRunAt: string | null;
  };
  evaluation: LibrarianScheduleEvaluation;
}): LibrarianShadowResultRef {
  const legacyDecision: LibrarianLegacyDecision = {
    wouldFire: input.evaluation.wouldFire,
    triggerKind: input.evaluation.triggerKind,
    reason: input.evaluation.reason,
    sessionId: input.evaluation.sessionId,
    nextRunAt: input.evaluation.nextRunAt,
    regularAt: input.evaluation.regularAt,
    extraAt: input.evaluation.extraAt,
    hasPendingReply: input.evaluation.hasPendingReply,
  };
  const unconfigured = !input.automationDecision.wouldFire
    && !legacyDecision.wouldFire
    && legacyDecision.sessionId === null
    && legacyDecision.reason === "not_configured"
    && input.automationDecision.targetSessionId === null;
  const pairs: [string, unknown, unknown][] = unconfigured
    ? [
      ["wouldFire", input.automationDecision.wouldFire, legacyDecision.wouldFire],
      ["targetSessionId", input.automationDecision.targetSessionId, legacyDecision.sessionId],
    ]
    : [
      ["triggerId", input.automationDecision.triggerId, legacyDecision.triggerKind],
      ["wouldFire", input.automationDecision.wouldFire, legacyDecision.wouldFire],
      ["reason", input.automationDecision.reason, legacyDecision.reason],
      ["targetSessionId", input.automationDecision.targetSessionId, legacyDecision.sessionId],
      ["nextRunAt", input.automationDecision.nextRunAt, legacyDecision.nextRunAt],
    ];
  const mismatchFields = pairs.filter(([, left, right]) => left !== right).map(([key]) => key);
  return {
    mode: "shadow",
    presetId: input.presetId,
    matched: mismatchFields.length === 0,
    mismatchFields,
    sideEffectsExecuted: false,
    evaluatedAt: input.evaluatedAt,
    automationDecision: input.automationDecision,
    legacyDecision,
  };
}

export function buildNonLibrarianShadowResultRef(input: {
  presetId: string | null;
  evaluatedAt: string;
  automationDecision: ShadowAutomationDecision;
}): NonLibrarianShadowResultRef {
  return {
    mode: "shadow",
    presetId: input.presetId,
    matched: null,
    mismatchFields: [],
    sideEffectsExecuted: false,
    evaluatedAt: input.evaluatedAt,
    automationDecision: input.automationDecision,
    legacyDecision: null,
  };
}

export async function recordShadowRun(
  sql: Sql,
  input: {
    rule: Pick<RuleRow, "rule_id" | "folder_id" | "preset_id">;
    revisionId: string;
    triggerId: string;
    eventId?: string;
    dedupeKey: string;
    folderId?: string | null;
    cardId?: string | null;
    unitKey?: string | null;
    subjectKind: string;
    subjectId: string;
    subjectKey: string;
    generation?: number;
    context: AutomationContext;
    eventSnapshot: Record<string, unknown>;
    resultRef: unknown;
  },
): Promise<string> {
  const runId = randomUUID();
  await repo.createRun(sql, {
    runId,
    ruleId: input.rule.rule_id,
    revisionId: input.revisionId,
    triggerId: input.triggerId,
    ...(input.eventId ? { eventId: input.eventId } : {}),
    dedupeKey: input.dedupeKey,
    folderId: input.folderId ?? undefined,
    cardId: input.cardId ?? undefined,
    unitKey: input.unitKey ?? undefined,
    subjectKind: input.subjectKind,
    subjectId: input.subjectId,
    subjectKey: input.subjectKey,
    generation: input.generation ?? 1,
    state: "suppressed",
    suppressReason: "shadow",
    inputSnapshot: {
      context: input.context,
      event: input.eventSnapshot,
    },
    rootEventId: input.context.rootEventId,
    hop: input.context.hop,
    ruleLineage: input.context.ruleLineage,
  });
  await sql`UPDATE automation_runs SET result_ref=${sql.json(input.resultRef as never)},
    finished_at=now(), updated_at=now() WHERE run_id=${runId}`;
  return runId;
}
