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
} as const;
export const facts = [
  "card.linkedAs",
  "card.status",
  "card.folderId",
  "card.archived",
  "actor.kind",
] as const;
const scalar = z.union([z.string(), z.boolean(), z.number(), z.null()]);
const fact = z.enum(facts);
const leaf = z.union([
  z.strictObject({ fact, op: z.enum(["eq", "neq"]), value: scalar }),
  z.strictObject({ fact, op: z.enum(["in", "not_in"]), value: z.array(scalar) }),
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
  z.strictObject({ ...base, type: z.literal("event") }),
  z.strictObject({
    ...base,
    type: z.literal("threshold"),
    threshold: positive,
    windowDays: positive,
    distinctBy: z.string().min(1),
  }),
]);
export type Trigger = z.infer<typeof triggerSchema>;
export const actions = { create_linked_card: { terminal: false } } as const;
export const roles = ["triage"] as const;
export const actionSchema = z.strictObject({
  type: z.literal("create_linked_card"),
  terminal: z.boolean().optional(),
  linkType: z.literal("escalation"),
  returnOn: z.array(z.enum(["done", "cancelled"])),
  assigneeBinding: z.enum(roles),
  folder: z.literal("source"),
});
export type Action = z.infer<typeof actionSchema>;
export const ruleDefinitionSchema = z.strictObject({
  plane: z.literal("automation"),
  trigger: triggerSchema,
  when: predicateSchema,
  onUnknown: z.enum(["deny", "allow"]).optional(),
  then: z.tuple([actionSchema]),
  cooldownSeconds: z.int().nonnegative(),
  maxPerDay: positive,
});
export type RuleDefinition = z.infer<typeof ruleDefinitionSchema>;
export const automationContextSchema = z.strictObject({
  rootEventId: z.string(),
  hop: z.int().nonnegative(),
  terminalReached: z.boolean().optional(),
  causationRunId: z.string().optional(),
  ruleLineage: z.array(z.strictObject({ ruleId: z.string(), subjectKey: z.string(), generation: positive })),
});
export type AutomationContext = z.infer<typeof automationContextSchema>;
export const automationSettingsSchema = z.strictObject({
  killSwitch: z.strictObject({ global: z.boolean(), folders: z.array(z.string()) }),
  maxHop: z.int().nonnegative(),
  globalMaxPerDay: positive,
});
export type AutomationSettings = z.infer<typeof automationSettingsSchema>;
export const folderAutomationBindingsSchema = z.strictObject({ triage: z.string().min(1).optional() });
export type FolderAutomationBindings = z.infer<typeof folderAutomationBindingsSchema>;
export type Sql = import("postgres").ISql<{}>;
export type RuleRow = {
  rule_id: string;
  name: string;
  description: string;
  version: number;
  enabled: boolean;
  scope_kind: "system" | "folder" | "personal";
  scope_target_id: string | null;
  folder_id: string | null;
  owner_kind: "system" | "user" | "group";
  active_revision_id: string | null;
  archived_at: Date | null;
};
export type RevisionRow = {
  revision_id: string;
  rule_id: string;
  revision_no: number;
  definition: RuleDefinition;
  status: "draft" | "proposed" | "approved" | "rejected" | "superseded";
};
export type EventRow = {
  event_id: string;
  event_uuid: string;
  event_type: keyof typeof events;
  subject_kind: string;
  subject_id: string;
  root_event_id: string;
  hop: number;
  rule_lineage: AutomationContext["ruleLineage"];
  payload: Record<string, unknown>;
  occurred_at: Date;
  processed_at: Date | null;
};
export type RunRow = {
  run_id: string;
  rule_id: string;
  revision_id: string;
  trigger_id: string;
  subject_key: string;
  root_event_id: string;
  created_at: Date;
  state:
    | "queued"
    | "running"
    | "accepted"
    | "completed"
    | "failed"
    | "unknown"
    | "suppressed"
    | "permission_revoked"
    | "superseded";
};
export type StateRow = {
  rule_id: string;
  trigger_id: string;
  subject_key: string;
  generation: string;
  attempts: import("./threshold.js").WindowState["attempts"];
  data: Record<string, unknown>;
  version: number;
  next_run_at: Date | null;
  coalesced_fire_at: Date | null;
  timer_due_at: Date | null;
  pending_since: Date | null;
  last_event_id: string | null;
  last_fired_at: Date | null;
};
