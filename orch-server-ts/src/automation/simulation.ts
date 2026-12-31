import { z } from "zod";
import { killSwitchActive } from "./actions/support.js";
import { evaluate, evaluateWithOnUnknown } from "./ast.js";
import { validateRuleDefinition } from "./catalog.js";
import { buildGuardFacts, selectGuardHead } from "./guard_engine.js";
import { loadRevision } from "./repository.js";
import { defaultSettings } from "./run_service.js";
import { readSettings } from "./settings.js";
import { HttpError, parseOrThrow, zodIssues, type AutomationServiceContext } from "./service.js";
import { normalizeUnitKey } from "./subject.js";
import {
  listDefinitionTriggers,
  nodeResourceEventType,
  type Predicate,
  type RevisionRow,
  type RuleDefinition,
  type RuleRow,
  type Sql,
  type Trigger,
} from "./types.js";
import { listCardHeads, listReviewVerdicts, readCardAutomationExtras } from "./verdicts.js";

type SimulationDecision = "allow" | "deny" | "match" | "no_match" | "suppressed" | "tripped" | "disabled";
type SimulationTrace = {
  fact: string;
  op: string;
  expected: unknown;
  actual: unknown;
  result: "pass" | "fail" | "unknown";
};
type SimulationRule = {
  ruleId: string;
  ruleName: string;
  plane: RuleDefinition["plane"];
  definition: RuleDefinition;
  enabled: boolean;
  healthState: string;
};

const simulateSchema = z.strictObject({
  folderId: z.string().trim().min(1).optional(),
  ruleId: z.string().trim().min(1).optional(),
  definition: z.unknown().optional(),
  name: z.string().trim().min(1).max(200).optional(),
  eventType: z.string().trim().min(1),
  facts: z.record(z.string(), z.unknown()).optional(),
  hop: z.number().int().nonnegative().optional(),
  killSwitchActive: z.boolean().optional(),
  cardId: z.string().trim().min(1).optional(),
  actorKind: z.enum(["user", "agent", "system", "llm", "rule"]).optional(),
  includeFolderRules: z.boolean().optional(),
  scenarioId: z.string().optional(),
});

function triggerMatchesEvent(
  trigger: Trigger,
  eventType: string,
  facts: Record<string, unknown>,
): boolean {
  if (trigger.type === "interval") return false;
  if (trigger.type === "node_resource") {
    if (eventType !== nodeResourceEventType(trigger.condition)) return false;
    const metric = trigger.metric;
    if (metric !== "cpu" && metric !== "memory" && metric !== "disk") return true;
    const factMetric = facts["node.metric"];
    return factMetric === undefined || factMetric === metric;
  }
  return trigger.event === eventType;
}

function tracePredicate(node: Predicate, facts: Record<string, unknown>, trace: SimulationTrace[]): void {
  if ("not" in node) {
    tracePredicate(node.not, facts, trace);
    return;
  }
  if ("fact" in node) {
    const raw = facts[node.fact];
    const outcome = evaluate(node, facts);
    trace.push({
      fact: node.fact,
      op: node.op,
      expected: node.value,
      actual: raw === undefined ? null : raw,
      result: outcome === "unknown" ? "unknown" : outcome ? "pass" : "fail",
    });
    return;
  }
  const children = "and" in node ? node.and : node.or;
  for (const child of children) tracePredicate(child, facts, trace);
}

async function cardSimulationFacts(
  sql: Sql,
  cardId: string,
  actorKind?: string,
): Promise<Record<string, unknown>> {
  const [card] = await sql<{
    id: string;
    folder_id: string;
    status: string;
    archived: boolean;
    assignee_agent_id: string | null;
    assignee_session_id: string | null;
    automation_context: unknown;
  }[]>`
    SELECT id, folder_id, status, archived, assignee_agent_id, assignee_session_id, automation_context
    FROM cards WHERE id = ${cardId}
  `;
  if (!card) return {};
  const heads = await listCardHeads(sql, cardId);
  const head = selectGuardHead(heads, "");
  const unitKey = normalizeUnitKey(head?.unit_key ?? "");
  const verdicts = await listReviewVerdicts(sql, cardId, unitKey);
  const [link] = await sql<{ link_type: string }[]>`
    SELECT link_type FROM card_links WHERE from_card_id = ${cardId} AND link_type IS NOT NULL LIMIT 1
  `;
  const [folder] = await sql<{ settings: unknown }[]>`SELECT settings FROM folders WHERE id = ${card.folder_id}`;
  return buildGuardFacts({
    card: {
      id: card.id,
      folder_id: card.folder_id,
      status: card.status,
      archived: card.archived,
      assignee_agent_id: card.assignee_agent_id,
      assignee_session_id: card.assignee_session_id,
      automation_context: card.automation_context,
    },
    actorKind: actorKind ?? null,
    unitKey,
    head,
    verdicts,
    linkType: link?.link_type ?? null,
    folderSettings: folder?.settings,
    extras: readCardAutomationExtras(card.automation_context),
  });
}

function simulateRule(
  rule: SimulationRule,
  eventType: string,
  baseFacts: Record<string, unknown>,
  options: {
    killSwitchActive: boolean;
    hop: number;
    maxHop: number;
    requireTriggerMatch: boolean;
    actorKind?: string;
  },
) {
  const triggers = listDefinitionTriggers(rule.definition);
  const trigger = triggers.find((candidate) => triggerMatchesEvent(candidate, eventType, baseFacts)) ?? null;
  if (!trigger && options.requireTriggerMatch) return null;
  const facts: Record<string, unknown> = { ...baseFacts };
  if (trigger) facts["trigger.id"] = trigger.id;
  const matched = trigger !== null && evaluateWithOnUnknown(rule.definition.when, facts, rule.definition.onUnknown);
  const predicateTrace: SimulationTrace[] = [];
  tracePredicate(rule.definition.when, facts, predicateTrace);
  const action = rule.definition.then[0];
  const plane = rule.plane;
  const guardProtected = plane === "guard";
  const userExempt = plane === "guard"
    && eventType === "card.transition_attempted"
    && options.actorKind === "user";
  let decision: SimulationDecision;
  let suppressReason: string | null = null;
  if (!rule.enabled) {
    decision = "disabled";
  } else if (rule.healthState === "tripped") {
    decision = "tripped";
  } else if (userExempt) {
    decision = "allow";
    suppressReason = "user_exempt";
  } else if (!matched) {
    decision = "no_match";
  } else if (plane === "guard") {
    decision = action.type === "deny" ? "deny" : "allow";
  } else if (options.killSwitchActive) {
    decision = "suppressed";
    suppressReason = "kill_switch";
  } else if (options.hop > options.maxHop) {
    decision = "suppressed";
    suppressReason = "hop_limit";
  } else {
    decision = "match";
  }
  return {
    ruleId: rule.ruleId,
    ruleName: rule.ruleName,
    plane,
    enabled: rule.enabled,
    decision,
    matched,
    guardProtected,
    factsEvaluated: predicateTrace.length,
    predicateTrace,
    safety: {
      plane,
      killSwitchActive: options.killSwitchActive,
      guardProtected,
      hop: options.hop,
      maxHop: options.maxHop,
      withinHopLimit: options.hop <= options.maxHop,
      suppressReason,
    },
    plannedAction: action,
    guidance: action.type === "deny" && !userExempt ? action.guidance : null,
  };
}

export async function simulateAutomationEvent(
  ctx: AutomationServiceContext,
  rawBody: unknown,
) {
  const body = parseOrThrow(simulateSchema, rawBody ?? {});
  const sql = ctx.sql;
  const current = await readSettings(sql);
  const settings = current?.value ?? defaultSettings;
  const maxHop = settings.maxHop;
  const killActive = body.killSwitchActive ?? killSwitchActive(settings, body.folderId ?? null);
  const hop = body.hop ?? 0;
  let baseFacts: Record<string, unknown> = body.facts ? { ...body.facts } : {};
  if (body.cardId) {
    const derived = await cardSimulationFacts(sql, body.cardId, body.actorKind);
    baseFacts = { ...derived, ...baseFacts };
  }
  if (body.actorKind !== undefined && baseFacts["actor.kind"] === undefined) {
    baseFacts["actor.kind"] = body.actorKind;
  }
  const actorKind = typeof baseFacts["actor.kind"] === "string"
    ? baseFacts["actor.kind"] as string
    : body.actorKind;

  const options = { killSwitchActive: killActive, hop, maxHop, requireTriggerMatch: true, actorKind };
  let results: Array<Record<string, unknown> | null>;
  if (body.definition !== undefined) {
    const parsed = validateRuleDefinition(body.definition);
    if (!parsed.success) {
      throw new HttpError(422, { detail: "Invalid rule definition", errors: zodIssues(parsed.error, "definition") });
    }
    const definition = parsed.data;
    const inline: SimulationRule = {
      ruleId: "inline",
      ruleName: body.name ?? "Inline",
      plane: definition.plane,
      definition,
      enabled: true,
      healthState: "healthy",
    };
    results = [simulateRule(inline, body.eventType, baseFacts, { ...options, requireTriggerMatch: false })];
  } else if (body.ruleId !== undefined) {
    const [rule] = await sql<RuleRow[]>`SELECT * FROM automation_rules WHERE rule_id = ${body.ruleId}`;
    if (!rule) throw new HttpError(404, { detail: "Rule not found" });
    const revision = await loadRevision(sql, rule.active_revision_id);
    if (!revision) throw new HttpError(404, { detail: "Rule definition not found" });
    const ruleSim: SimulationRule = {
      ruleId: rule.rule_id,
      ruleName: rule.name,
      plane: rule.plane,
      definition: revision.definition,
      enabled: rule.enabled,
      healthState: rule.health_state,
    };
    results = [simulateRule(ruleSim, body.eventType, baseFacts, { ...options, requireTriggerMatch: false })];
  } else {
    const rows = await sql<RuleRow[]>`
      SELECT * FROM automation_rules WHERE archived_at IS NULL ORDER BY created_at, rule_id
    `;
    const ancestors = new Set<string>();
    if (body.folderId) {
      const ancestorRows = await sql<{ id: string }[]>`
        WITH RECURSIVE ancestors AS (
          SELECT id, parent_folder_id FROM folders WHERE id = ${body.folderId}
          UNION ALL
          SELECT f.id, f.parent_folder_id FROM folders f JOIN ancestors a ON f.id = a.parent_folder_id
        )
        SELECT id FROM ancestors
      `;
      for (const row of ancestorRows) ancestors.add(row.id);
    }
    const scoped = body.folderId
      ? rows.filter((rule) =>
          rule.scope_kind === "system" ||
          rule.folder_id === body.folderId ||
          (rule.inherit_to_children && rule.folder_id !== null && ancestors.has(rule.folder_id)))
      : rows.filter((rule) => rule.scope_kind === "system");
    const revisionIds = scoped
      .map((rule) => rule.active_revision_id)
      .filter((id): id is string => id !== null);
    const revisions = revisionIds.length === 0
      ? []
      : await sql<RevisionRow[]>`
          SELECT * FROM automation_revisions WHERE revision_id = ANY(${sql.array(revisionIds)}::text[])
        `;
    const revisionMap = new Map(revisions.map((revision) => [revision.revision_id, revision]));
    results = scoped
      .map((rule): SimulationRule | null => {
        if (!rule.active_revision_id) return null;
        const revision = revisionMap.get(rule.active_revision_id);
        if (!revision) return null;
        return {
          ruleId: rule.rule_id,
          ruleName: rule.name,
          plane: rule.plane,
          definition: revision.definition,
          enabled: rule.enabled,
          healthState: rule.health_state,
        };
      })
      .filter((rule): rule is SimulationRule => rule !== null)
      .map((rule) => simulateRule(rule, body.eventType, baseFacts, options));
  }
  return {
    evaluatedAt: new Date().toISOString(),
    eventType: body.eventType,
    killSwitchActive: killActive,
    results: results.filter((result): result is Record<string, unknown> => result !== null),
  };
}
