import type { Sql, RuleRow, RevisionRow, EventRow, RunRow, StateRow, AutomationContext, ActiveGuardRule, RuleDefinition } from "./types.js";
import { validateRuleDefinition } from "./catalog.js";
import { HttpError } from "./service.js";
export type { ActiveGuardRule } from "./types.js";
export async function lockRule(sql: Sql, ruleId: string): Promise<RuleRow> {
  const [rule] = await sql<RuleRow[]>`SELECT * FROM automation_rules WHERE rule_id = ${ruleId} FOR UPDATE`;
  if (!rule) throw new HttpError(404, { detail: "Rule not found" });
  return rule;
}
export async function loadRevision(sql: Sql, revisionId: string | null): Promise<RevisionRow | null> {
  if (!revisionId) return null;
  const [revision] = await sql<RevisionRow[]>`
    SELECT * FROM automation_revisions WHERE revision_id = ${revisionId}
  `;
  return revision ?? null;
}
type RuleInput = {
  ruleId: string;
  name: string;
  description?: string;
  scopeKind: RuleRow["scope_kind"];
  scopeTargetId?: string;
  inheritToChildren?: boolean;
  ownerKind: RuleRow["owner_kind"];
  ownerId?: string;
  presetId?: string;
  presetVersion?: number;
  presetMode?: "managed" | "customized" | "forked";
  createdByUserId?: string;
  plane?: RuleRow["plane"];
  definition?: Pick<RuleDefinition, "plane">;
};
export async function createRule(sql: Sql, r: RuleInput) {
  const plane = r.plane ?? r.definition?.plane ?? "automation";
  const [row] = await sql<RuleRow[]>`INSERT INTO automation_rules
(rule_id,name,description,plane,scope_kind,scope_target_id,folder_id,inherit_to_children,owner_kind,owner_id,preset_id,preset_version,preset_mode,created_by_user_id)
VALUES (${r.ruleId},${r.name},${r.description ?? ""},${plane},${r.scopeKind},${r.scopeTargetId ?? null},${r.scopeKind === "folder" ? (r.scopeTargetId ?? null) : null},${r.inheritToChildren ?? false},${r.ownerKind},${r.ownerId ?? null},${r.presetId ?? null},${r.presetVersion ?? null},${r.presetMode ?? null},${r.createdByUserId ?? null}) RETURNING *`;
  return row!;
}
type RevisionInput = {
  ruleId: string;
  revisionId: string;
  revisionNo: number;
  baseRevisionId?: string;
  status: RevisionRow["status"];
  definition: RevisionRow["definition"];
  authoredByKind: "user" | "agent" | "system";
  authoredByUserId?: string;
  authoredBySessionId?: string;
  approvedByUserId?: string;
  reason?: string;
  executionBinding?: Record<string, string>;
};
export async function createRevision(sql: Sql, r: RevisionInput) {
  const def = validateRuleDefinition(r.definition);
  if (!def.success) throw def.error;
  const [row] = await sql<RevisionRow[]>`INSERT INTO automation_revisions
(rule_id,revision_id,revision_no,base_revision_id,status,definition,execution_binding,authored_by_kind,authored_by_user_id,authored_by_session_id,approved_by_user_id,approved_at,reason)
VALUES (${r.ruleId},${r.revisionId},${r.revisionNo},${r.baseRevisionId ?? null},${r.status},${sql.json(def.data)},${sql.json(r.executionBinding ?? {})},${r.authoredByKind},${r.authoredByUserId ?? null},${r.authoredBySessionId ?? null},${r.approvedByUserId ?? null},${r.status === "approved" ? new Date() : null},${r.reason ?? null}) RETURNING *`;
  if (r.status === "approved") {
    await sql`UPDATE automation_rules SET plane=${def.data.plane} WHERE rule_id=${r.ruleId}`;
  }
  return row!;
}
type RulePatch = {
  healthState?: RuleRow["health_state"];
  consecutiveFailures?: number;
  lastError?: string | null;
  trippedAt?: Date | null;
  name?: string;
  description?: string;
  enabled?: boolean;
  activeRevisionId?: string;
  archived?: boolean;
  inheritToChildren?: boolean;
  plane?: RuleRow["plane"];
};
export async function updateRule(sql: Sql, id: string, version: number, p: RulePatch) {
  const [row] = await sql<RuleRow[]>`UPDATE automation_rules SET
health_state=COALESCE(${p.healthState ?? null},health_state),
consecutive_failures=COALESCE(${p.consecutiveFailures ?? null},consecutive_failures),
last_error=CASE WHEN ${p.lastError !== undefined} THEN ${p.lastError ?? null} ELSE last_error END,
tripped_at=CASE WHEN ${p.trippedAt !== undefined} THEN ${p.trippedAt ?? null} ELSE tripped_at END,
name=COALESCE(${p.name ?? null},name), description=COALESCE(${p.description ?? null},description),
enabled=COALESCE(${p.archived ? false : (p.enabled ?? null)},enabled),
inherit_to_children=COALESCE(${p.inheritToChildren ?? null},inherit_to_children),
plane=COALESCE(${p.plane ?? null},plane),
active_revision_id=COALESCE(${p.activeRevisionId ?? null},active_revision_id),
archived_at=CASE ${p.archived ?? null}::boolean WHEN true THEN now() WHEN false THEN NULL ELSE archived_at END,
version=version+1,updated_at=now()
WHERE rule_id=${id} AND version=${version}
AND (${p.activeRevisionId ?? null}::text IS NULL OR EXISTS (SELECT 1 FROM automation_revisions WHERE rule_id=${id} AND revision_id=${p.activeRevisionId ?? null} AND status='approved'))
RETURNING *`;
  if (!row) throw Error("rule version conflict or invalid revision");
  return row;
}
export async function countActiveRulesByPlane(sql: Sql, folderId: string | null): Promise<{ guard: number; automation: number }> {
  const rows = folderId === null
    ? await sql<{ plane: RuleRow["plane"]; count: number }[]>`
        SELECT plane, COUNT(*)::int AS count FROM automation_rules
        WHERE enabled = TRUE AND archived_at IS NULL AND active_revision_id IS NOT NULL
        GROUP BY plane
      `
    : await sql<{ plane: RuleRow["plane"]; count: number }[]>`
        SELECT plane, COUNT(*)::int AS count FROM automation_rules
        WHERE enabled = TRUE AND archived_at IS NULL AND active_revision_id IS NOT NULL
          AND (scope_kind = 'system' OR folder_id = ${folderId})
        GROUP BY plane
      `;
  const counts = { guard: 0, automation: 0 };
  for (const row of rows) {
    if (row.plane === "guard") counts.guard = Number(row.count);
    else if (row.plane === "automation") counts.automation = Number(row.count);
  }
  return counts;
}
export function activeGuardRulesQuery(sql: Sql, folderId: string) {
  return sql<ActiveGuardRule[]>`
    SELECT r.*, rev.definition AS definition
    FROM automation_rules r
    JOIN automation_revisions rev ON rev.revision_id = r.active_revision_id
    WHERE r.plane = 'guard' AND r.enabled = TRUE AND r.archived_at IS NULL
      AND r.active_revision_id IS NOT NULL
      AND (r.folder_id = ${folderId} OR r.folder_id IS NULL)
    ORDER BY r.created_at, r.rule_id`;
}
export async function guardTablesAvailable(sql: Sql): Promise<boolean> {
  try {
    const [row] = await sql<{ ok: boolean }[]>`
      SELECT to_regclass('automation_rules') IS NOT NULL
        AND to_regclass('automation_revisions') IS NOT NULL
        AND to_regclass('card_heads') IS NOT NULL
        AND to_regclass('card_review_verdicts') IS NOT NULL AS ok`;
    return row?.ok !== false;
  } catch {
    return true;
  }
}

export async function listActiveGuardRules(sql: Sql, folderId: string): Promise<ActiveGuardRule[]> {
  if (!(await guardTablesAvailable(sql))) return [];
  return activeGuardRulesQuery(sql, folderId);
}
export function lockEvents(sql: Sql, limit: number) {
  return sql<
    EventRow[]
  >`SELECT * FROM automation_events WHERE processed_at IS NULL ORDER BY event_id LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
}
export function lockRuns(sql: Sql, limit: number) {
  return sql<
    RunRow[]
  >`SELECT * FROM automation_runs WHERE state IN ('queued','unknown') AND execute_after<=now() ORDER BY execute_after,run_id LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
}
type RunInput = {
  runId: string;
  ruleId: string;
  revisionId: string;
  triggerId: string;
  eventId?: string;
  dedupeKey: string;
  folderId?: string;
  cardId?: string;
  unitKey?: string;
  subjectKind: string;
  subjectId: string;
  subjectKey: string;
  generation?: number;
  state: RunRow["state"];
  suppressReason?: string;
  replayOfRunId?: string;
  executionPrincipal?: Record<string, string>;
  inputSnapshot?: Record<string, unknown>;
  rootEventId: string;
  hop?: number;
  ruleLineage?: AutomationContext["ruleLineage"];
};
export async function createRun(sql: Sql, r: RunInput) {
  const [row] = await sql<RunRow[]>`INSERT INTO automation_runs
(run_id,rule_id,revision_id,trigger_id,event_id,dedupe_key,folder_id,card_id,unit_key,subject_kind,subject_id,subject_key,generation,state,suppress_reason,replay_of_run_id,execution_principal,input_snapshot,root_event_id,hop,rule_lineage)
VALUES (${r.runId},${r.ruleId},${r.revisionId},${r.triggerId},${r.eventId ?? null},${r.dedupeKey},${r.folderId ?? null},${r.cardId ?? null},${r.unitKey ?? null},${r.subjectKind},${r.subjectId},${r.subjectKey},${r.generation ?? 1},${r.state},${r.suppressReason ?? null},${r.replayOfRunId ?? null},${sql.json(r.executionPrincipal ?? {})},${JSON.stringify(r.inputSnapshot ?? {})}::text::jsonb,${r.rootEventId},${r.hop ?? 0},${sql.json(r.ruleLineage ?? [])}) RETURNING *`;
  return row!;
}
export async function lockState(sql: Sql, ruleId: string, triggerId: string, subjectKey: string) {
  await sql`INSERT INTO automation_state(rule_id,trigger_id,subject_key) VALUES (${ruleId},${triggerId},${subjectKey}) ON CONFLICT DO NOTHING`;
  const [row] = await sql<
    StateRow[]
  >`SELECT * FROM automation_state WHERE rule_id=${ruleId} AND trigger_id=${triggerId} AND subject_key=${subjectKey} FOR UPDATE`;
  return row!;
}
export async function updateState(sql: Sql, s: StateRow) {
  const [row] = await sql<
    StateRow[]
  >`UPDATE automation_state SET generation=${s.generation},attempts=${sql.json(s.attempts)},data=${JSON.stringify(s.data)}::text::jsonb,
next_run_at=${s.next_run_at},pending_since=${s.pending_since},coalesced_fire_at=${s.coalesced_fire_at},timer_due_at=${s.timer_due_at},last_event_id=${s.last_event_id},last_fired_at=${s.last_fired_at},version=version+1,updated_at=now()
WHERE rule_id=${s.rule_id} AND trigger_id=${s.trigger_id} AND subject_key=${s.subject_key} AND version=${s.version} RETURNING *`;
  if (!row) throw Error("state version conflict");
  return row;
}
export function runHistory(sql: Sql, ruleId: string, limit: number, beforeRunId?: string) {
  return sql<RunRow[]>`SELECT * FROM automation_runs WHERE rule_id=${ruleId} AND
(${beforeRunId ?? null}::text IS NULL OR (created_at,run_id)<(SELECT created_at,run_id FROM automation_runs WHERE run_id=${beforeRunId ?? null}))
ORDER BY created_at DESC,run_id DESC LIMIT ${limit}`;
}
export async function cleanupHistory(sql: Sql) {
  await sql`DELETE FROM automation_events WHERE processed_at<now()-interval '7 days'`;
  await sql`DELETE FROM automation_runs WHERE finished_at<now()-interval '90 days'`;
}
