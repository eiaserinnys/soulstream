import { z } from "zod";
export const events = {
  "card.status_entered": { lineage: "inherit" },
  "card.work_failed": { lineage: "inherit" },
  "card.attempt_succeeded": { lineage: "inherit" },
  "card.completed": { lineage: "inherit" },
  "card.cancelled": { lineage: "inherit" },
  "card.reopened": { lineage: "root" },
  "card.manual_reset": { lineage: "root" },
  "automation.run_suppressed": { lineage: "inherit" },
  "card.review_requested": { lineage: "inherit" },
  "card.review_passed": { lineage: "inherit" },
  "card.review_rejected": { lineage: "inherit" },
  "card.advice_recorded": { lineage: "inherit" },
  "librarian.reply_recorded": { lineage: "inherit" },
  "card.transition_attempted": { lineage: "inherit" },
  "card.owner_override_recorded": { lineage: "root" },
  "publish.gate_evaluated": { lineage: "inherit" },
} as const;
export const facts = [
  "card.linkedAs",
  "card.status",
  "card.folderId",
  "card.archived",
  "actor.kind",
  "actor.independentOfSource",
  "card.assigneeAgentId",
  "card.unitKey",
  "card.ownerAcceptedAsIs",
  "card.ownerReviewRequired",
  "card.hasStandingPublishApproval",
  "card.hasUnpassedCommits",
  "card.publishReviewVerdict",
  "card.hasUnpushedCommits",
  "review.consecutiveFailsSincePass",
  "event.headShaMatchesCardHead",
  "event.adviceVerdict",
  "event.overrideKind",
  "event.toStatus",
  "event.fromStatus",
  "capability.librarian.eligible",
  "librarian.has_pending_reply",
  "trigger.id",
] as const;
const scalar = z.union([z.string(), z.boolean(), z.number(), z.null()]);
const fact = z.enum(facts);
const leaf = z.union([
  z.strictObject({ fact, op: z.enum(["eq", "neq"]), value: scalar }),
  z.strictObject({ fact, op: z.enum(["in", "not_in"]), value: z.array(scalar) }),
  z.strictObject({ fact, op: z.enum(["gte", "lte"]), value: z.number() }),
  z.strictObject({ fact, op: z.literal("exists"), value: z.boolean() }),
]);
export type Predicate =
  z.infer<typeof leaf> | { and: Predicate[] } | { or: Predicate[] } | { not: Predicate };
export const predicateSchema: z.ZodType<Predicate> = z.lazy(() =>
  z.union([
    leaf,
    z.strictObject({ and: z.array(predicateSchema).min(1) }),
    z.strictObject({ or: z.array(predicateSchema).min(1) }),
    z.strictObject({ not: predicateSchema }),
  ]),
);
const positive = z.int().positive();
const base = { id: z.string().min(1), event: z.enum(Object.keys(events) as (keyof typeof events)[]) };
export const triggerSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...base,
    type: z.literal("event"),
    cooldownSeconds: z.int().nonnegative().optional(),
    onSuppressed: z.enum(["drop", "coalesce"]).optional(),
  }),
  z.strictObject({
    ...base,
    type: z.literal("threshold"),
    threshold: positive,
    windowDays: positive,
    distinctBy: z.string().min(1),
  }),
  z.strictObject({
    id: z.string().min(1),
    type: z.literal("interval"),
    everyDays: positive.optional(),
    everySeconds: positive.optional(),
    first: z.enum(["immediate", "after_interval"]).optional(),
    anchor: z.enum(["last_regular_claim", "last_fired"]).optional(),
    misfire: z.literal("coalesce").optional(),
  }),
]);
export type Trigger = z.infer<typeof triggerSchema>;
export const actions = {
  create_linked_card: { terminal: false },
  intervene_session: { terminal: false },
  deny: { terminal: true },
  reassign_card: { terminal: false },
  ask_question: { terminal: true },
} as const;
export const roles = ["triage", "advisor", "implementer", "repoPusher"] as const;
const askQuestionOptionSchema = z.strictObject({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().min(1).optional(),
  effect: z.enum(["cancel_card", "accept_as_is", "replay_run"]).optional(),
});
export const actionSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("create_linked_card"),
    terminal: z.boolean().optional(),
    linkType: z.enum(["escalation", "advise"]),
    returnOn: z.array(z.enum(["done", "cancelled"])),
    assigneeBinding: z.enum(roles),
    folder: z.literal("source"),
  }),
  z.strictObject({
    type: z.literal("intervene_session"),
    terminal: z.boolean().optional(),
    targetBinding: z.enum(["card.assignee_session", "folder.advisor", "librarian.team"]),
    messageTemplate: z.string().min(1),
    deliveryIntent: z.literal("durable_next_turn").optional(),
    cardLimit: positive.optional(),
  }),
  z.strictObject({
    type: z.literal("deny"),
    guidance: z.string().min(1),
  }),
  z.strictObject({
    type: z.literal("reassign_card"),
    terminal: z.boolean().optional(),
    assigneeBinding: z.enum(roles),
    keepWorktree: z.boolean().optional(),
    keepReviewCount: z.boolean().optional(),
    handoffTemplate: z.string().optional(),
  }),
  z.strictObject({
    type: z.literal("ask_question"),
    terminal: z.boolean().optional(),
    to: z.literal("folder.owner"),
    deliverTo: z.literal("card.assignee_session").optional(),
    questionTitleTemplate: z.string().min(1),
    questionTextTemplate: z.string().min(1),
    options: z.array(askQuestionOptionSchema).min(1).max(3),
  }),
]);
export type Action = z.infer<typeof actionSchema> & { terminal?: boolean };
export const ruleDefinitionSchema = z.strictObject({
  plane: z.enum(["guard", "automation"]),
  trigger: triggerSchema,
  additionalTriggers: z.array(triggerSchema).min(1).max(4).optional(),
  mode: z.enum(["live", "shadow"]).optional(),
  when: predicateSchema,
  onUnknown: z.enum(["deny", "allow"]).optional(),
  requireApproval: z.boolean().optional(),
  processStage: z.string().min(1).max(64).optional(),
  then: z.tuple([actionSchema]),
  cooldownSeconds: z.int().nonnegative(),
  maxPerDay: positive,
});
export type RuleDefinition = z.infer<typeof ruleDefinitionSchema>;
export function listDefinitionTriggers(def: RuleDefinition): Trigger[] {
  return [def.trigger, ...(def.additionalTriggers ?? [])];
}
export const ownerOverrideSchema = z.strictObject({
  kind: z.enum(["accept_as_is", "cancel_card", "replay_run", "publish_approval"]),
  headSha: z.string(),
  recordedAt: z.string(),
  recordedByUserId: z.string().nullable().optional(),
  recordedBySessionId: z.string().nullable().optional(),
  questionId: z.string().nullable().optional(),
});
export type OwnerOverride = z.infer<typeof ownerOverrideSchema>;
export const automationContextSchema = z.strictObject({
  rootEventId: z.string(),
  hop: z.int().nonnegative(),
  terminalReached: z.boolean().optional(),
  causationRunId: z.string().optional(),
  ruleLineage: z.array(z.strictObject({ ruleId: z.string(), subjectKey: z.string(), generation: positive })),
  ownerOverrides: z.array(ownerOverrideSchema).optional(),
  ownerReviewRequired: z.boolean().optional(),
});
export type AutomationContext = z.infer<typeof automationContextSchema>;
export const automationSettingsSchema = z.strictObject({
  killSwitch: z.strictObject({
    global: z.boolean(),
    folders: z.array(z.string()),
    folderEntries: z
      .record(
        z.string(),
        z.strictObject({
          stopped: z.boolean(),
          updatedBy: z.string().optional(),
          updatedAt: z.string().optional(),
          reason: z.string().optional(),
        }),
      )
      .optional(),
  }),
  maxHop: z.int().nonnegative(),
  globalMaxPerDay: positive,
});
export type AutomationSettings = z.infer<typeof automationSettingsSchema>;
export const folderAutomationBindingsSchema = z.strictObject({
  triage: z.string().min(1).optional(),
  advisor: z.string().min(1).optional(),
  implementer: z.string().min(1).optional(),
  repoPusher: z.string().min(1).optional(),
});
export type FolderAutomationBindings = z.infer<typeof folderAutomationBindingsSchema>;
export type ReviewVerdictKind = "code" | "publish";
export type ReviewVerdictValue = "pass" | "fail";
export type AutomationExecutionMode = "live" | "shadow";
export type CardHeadRow = {
  card_id: string;
  unit_key: string;
  head_sha: string;
  pushed_sha: string | null;
  worktree_id: string | null;
  observed_at: Date;
  updated_at: Date;
};
export type CardReviewVerdictRow = {
  verdict_id: string;
  card_id: string;
  unit_key: string;
  head_sha: string;
  kind: ReviewVerdictKind;
  verdict: ReviewVerdictValue;
  reviewer_card_id: string | null;
  reviewer_session_id: string | null;
  backend: string | null;
  findings: import("postgres").JSONValue;
  recorded_at: Date;
};
export type Sql = import("postgres").ISql<{}>;
export type AutomationRuleHealthState = "healthy" | "tripped" | "setup_required" | "needs_review";
export type AutomationRevisionStatus = "draft" | "proposed" | "approved" | "rejected" | "superseded";
export type AutomationRunState =
  | "queued"
  | "running"
  | "accepted"
  | "completed"
  | "failed"
  | "unknown"
  | "suppressed"
  | "permission_revoked"
  | "superseded";
export type RuleRow = {
  rule_id: string;
  name: string;
  description: string;
  plane: "guard" | "automation";
  scope_kind: "system" | "folder" | "personal";
  scope_target_id: string | null;
  folder_id: string | null;
  inherit_to_children: boolean;
  owner_kind: "system" | "user" | "group";
  owner_id: string | null;
  active_revision_id: string | null;
  preset_id: string | null;
  preset_version: number | null;
  preset_mode: "managed" | "customized" | "forked" | null;
  enabled: boolean;
  health_state: AutomationRuleHealthState;
  consecutive_failures: number;
  last_error: string | null;
  tripped_at: Date | null;
  archived_at: Date | null;
  version: number;
  created_by_user_id: string | null;
  created_at: Date;
  updated_at: Date;
};
export type ActiveGuardRule = RuleRow & { definition: RuleDefinition };
export type RevisionRow = {
  revision_id: string;
  rule_id: string;
  revision_no: number;
  base_revision_id: string | null;
  schema_version: number;
  status: AutomationRevisionStatus;
  definition: RuleDefinition;
  execution_binding: Record<string, unknown>;
  authored_by_kind: "user" | "agent" | "system";
  authored_by_user_id: string | null;
  authored_by_session_id: string | null;
  approved_by_user_id: string | null;
  approved_at: Date | null;
  reason: string | null;
  created_at: Date;
};
export type EventRow = {
  event_id: string;
  event_uuid: string;
  source_dedupe_key: string;
  event_type: keyof typeof events;
  source: "core" | "engine" | "external";
  payload_version: number;
  folder_id: string | null;
  subject_kind: string;
  subject_id: string;
  card_id: string | null;
  session_id: string | null;
  unit_key: string | null;
  actor_kind: "user" | "agent" | "system" | "llm" | "rule";
  actor_id: string | null;
  actor_user_id: string | null;
  actor_session_id: string | null;
  root_event_id: string;
  causation_run_id: string | null;
  hop: number;
  terminal_reached: boolean;
  rule_lineage: AutomationContext["ruleLineage"];
  payload: Record<string, unknown>;
  occurred_at: Date;
  processed_at: Date | null;
  attempts: number;
  last_error: string | null;
};
export type RunRow = {
  run_id: string;
  rule_id: string;
  revision_id: string;
  trigger_id: string;
  event_id: string | null;
  dedupe_key: string;
  folder_id: string | null;
  subject_kind: string;
  subject_id: string;
  subject_key: string;
  card_id: string | null;
  unit_key: string | null;
  execution_principal: Record<string, unknown>;
  root_event_id: string;
  hop: number;
  rule_lineage: AutomationContext["ruleLineage"];
  generation: string;
  state: AutomationRunState;
  suppress_reason: string | null;
  error: string | null;
  attempts: number;
  execute_after: Date;
  completed_step_index: number;
  input_snapshot: Record<string, unknown>;
  result_ref: import("postgres").JSONValue | null;
  replay_of_run_id: string | null;
  superseded_by_run_id: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  updated_at: Date;
};
export type StateRow = {
  rule_id: string;
  trigger_id: string;
  subject_key: string;
  generation: string;
  attempts: import("./threshold.js").WindowState["attempts"];
  data: Record<string, unknown>;
  next_run_at: Date | null;
  pending_since: Date | null;
  coalesced_fire_at: Date | null;
  timer_due_at: Date | null;
  last_event_id: string | null;
  last_fired_at: Date | null;
  version: number;
  updated_at: Date;
};
