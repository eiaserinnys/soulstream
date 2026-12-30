import { isRecord } from "@soulstream/wire-schema/json-record";
import { evaluateWithOnUnknown } from "./ast.js";
import { guardTablesAvailable, listActiveGuardRules } from "./repository.js";
import {
  listCardHeads,
  listReviewVerdicts,
  readCardAutomationExtras,
  type CardAutomationExtras,
} from "./verdicts.js";
import {
  listDefinitionTriggers,
  type ActiveGuardRule,
  type CardHeadRow,
  type CardReviewVerdictRow,
  type OwnerOverride,
  type ReviewVerdictValue,
  type RuleDefinition,
  type Sql,
  type Trigger,
} from "./types.js";
import { normalizeUnitKey } from "./subject.js";

export type { ActiveGuardRule } from "./types.js";
export type GuardActor = {
  actorKind?: string | null;
  kind?: string | null;
  actorSessionId?: string | null;
  actorUserId?: string | null;
};
export type GuardCard = {
  id: string;
  folder_id: string;
  status: string;
  archived?: boolean;
  assignee_agent_id?: string | null;
  assignee_session_id?: string | null;
  automation_context?: unknown;
};
export type GuardDenyResult = {
  allowed: false;
  ruleId: string;
  ruleName: string;
  guidance: string;
};
export type GuardDecision = { allowed: true } | GuardDenyResult;
export type GuardTransitionContext = {
  rules: ActiveGuardRule[];
  facts: Record<string, unknown>;
};
export type PublishPolicy = {
  mode: string | null;
  standingApproval: boolean;
  ownerReviewRequired: boolean;
  requirePublishReview: boolean | null;
  requireApproval: boolean | null;
  open: boolean;
};
export type PublishGateResult = {
  allowed: boolean;
  reason: string;
  guidance: string | null;
  headSha: string | null;
  publishVerdict: ReviewVerdictValue | null;
  ownerOverride: OwnerOverride | null;
  standingApproval: boolean;
  matchedGuards: string[];
};

function optionalBoolean(record: Record<string, unknown>, ...keys: string[]): boolean | null {
  for (const key of keys) {
    if (typeof record[key] === "boolean") return record[key] as boolean;
  }
  return null;
}
export function parsePublishPolicy(value: unknown): PublishPolicy {
  if (typeof value === "string") {
    return {
      mode: value,
      standingApproval: value === "standing" || value === "standing_approval",
      ownerReviewRequired: value === "owner_review_required",
      requirePublishReview: null,
      requireApproval: null,
      open: value === "open" || value === "none",
    };
  }
  const record = isRecord(value) ? value : {};
  const mode = typeof record.mode === "string" ? record.mode : null;
  const requirePublishReview = optionalBoolean(record, "requirePublishReview", "require_publish_review");
  const requireApproval = optionalBoolean(record, "requireApproval", "require_approval");
  const standingApproval = record.standingApproval === true ||
    record.standing_approval === true || mode === "standing" || mode === "standing_approval";
  const ownerReviewRequired = record.ownerReviewRequired === true || record.owner_review_required === true;
  const open = mode === "open" || mode === "none" ||
    (requirePublishReview === false && requireApproval !== true) ||
    (requireApproval === false && requirePublishReview !== true);
  return {
    mode,
    standingApproval,
    ownerReviewRequired,
    requirePublishReview,
    requireApproval,
    open,
  };
}
export function publishPolicyFromSettings(settings: unknown): PublishPolicy {
  const record = isRecord(settings) ? settings : {};
  const hasTopLevel = record.standingApproval !== undefined || record.standing_approval !== undefined ||
    record.ownerReviewRequired !== undefined || record.owner_review_required !== undefined ||
    record.requirePublishReview !== undefined || record.require_publish_review !== undefined ||
    record.requireApproval !== undefined || record.require_approval !== undefined;
  return parsePublishPolicy(record.publishPolicy ?? record.publish_policy ?? (hasTopLevel ? record : null));
}
export function standingPublishApprovalFromSettings(settings: unknown): boolean {
  return publishPolicyFromSettings(settings).standingApproval;
}
export function guardActorKind(actor: GuardActor | string | null | undefined): string | null {
  if (typeof actor === "string") return actor;
  return actor?.actorKind ?? actor?.kind ?? null;
}
export function guardRulesForEvent(
  rules: readonly ActiveGuardRule[],
  eventType: string,
): { rule: ActiveGuardRule; trigger: Trigger }[] {
  const result: { rule: ActiveGuardRule; trigger: Trigger }[] = [];
  for (const rule of rules) {
    for (const trigger of listDefinitionTriggers(rule.definition)) {
      if (trigger.type === "event" && trigger.event === eventType) result.push({ rule, trigger });
    }
  }
  return result;
}
function hasTransitionTrigger(rule: ActiveGuardRule): boolean {
  return listDefinitionTriggers(rule.definition).some(
    (trigger) => trigger.type === "event" && trigger.event === "card.transition_attempted",
  );
}
export function selectGuardHead(
  heads: readonly CardHeadRow[],
  unitKey?: string | null,
): CardHeadRow | null {
  const normalized = normalizeUnitKey(unitKey);
  if (normalized) return heads.find((head) => normalizeUnitKey(head.unit_key) === normalized) ?? null;
  return heads.find((head) => normalizeUnitKey(head.unit_key) === "") ?? (heads.length === 1 ? heads[0]! : null);
}
function matchingOverrides(
  extras: CardAutomationExtras,
  headSha: string | null,
): OwnerOverride[] {
  if (!headSha) return [];
  return extras.ownerOverrides.filter((override) => override.headSha === headSha);
}
function latestMatchingOverride(
  extras: CardAutomationExtras,
  kind: OwnerOverride["kind"],
  headSha: string | null,
): OwnerOverride | null {
  const matches = matchingOverrides(extras, headSha).filter((override) => override.kind === kind);
  return matches.at(-1) ?? null;
}

export function buildGuardFacts(input: {
  card: GuardCard;
  actorKind?: string | null;
  targetStatus?: string | null;
  unitKey?: string | null;
  extras?: CardAutomationExtras;
  head?: CardHeadRow | null;
  verdicts?: readonly CardReviewVerdictRow[];
  linkType?: string | null;
  folderSettings?: unknown;
  extraFacts?: Record<string, unknown>;
}): Record<string, unknown> {
  const unitKey = normalizeUnitKey(input.unitKey ?? input.head?.unit_key ?? "");
  const head = input.head ?? null;
  const verdicts = input.verdicts ?? [];
  const extras = input.extras ?? readCardAutomationExtras(input.card.automation_context);
  const policy = publishPolicyFromSettings(input.folderSettings);
  const headSha = head?.head_sha ?? null;
  const codeVerdict = headSha
    ? verdicts.find((verdict) => verdict.kind === "code" && verdict.head_sha === headSha)
    : undefined;
  const publishVerdict = headSha
    ? verdicts.find((verdict) => verdict.kind === "publish" && verdict.head_sha === headSha)
    : undefined;
  const overrides = matchingOverrides(extras, headSha);
  const acceptOverride = overrides.filter((override) => override.kind === "accept_as_is").at(-1);
  const publishOverride = overrides.filter((override) => override.kind === "publish_approval").at(-1);
  const latestOverride = overrides.at(-1);
  const overrideKind = publishOverride?.kind ?? latestOverride?.kind ?? null;
  let consecutiveFails = 0;
  for (const verdict of verdicts) {
    if (verdict.verdict === "pass") break;
    if (verdict.verdict === "fail") consecutiveFails += 1;
  }
  const facts: Record<string, unknown> = {
    "actor.independentOfSource": false,
    "card.linkedAs": input.linkType ?? null,
    "actor.kind": input.actorKind ?? null,
    "card.status": input.card.status,
    "card.folderId": input.card.folder_id,
    "card.archived": Boolean(input.card.archived),
    "card.assigneeAgentId": input.card.assignee_agent_id ?? null,
    "card.unitKey": unitKey,
    "card.ownerAcceptedAsIs": Boolean(acceptOverride),
    "card.ownerReviewRequired": extras.ownerReviewRequired || policy.ownerReviewRequired,
    "card.hasStandingPublishApproval": policy.standingApproval,
    "card.hasUnpassedCommits": head ? codeVerdict?.verdict !== "pass" : false,
    "card.publishReviewVerdict": publishVerdict?.verdict ?? null,
    "card.hasUnpushedCommits": head ? (head.pushed_sha ?? null) !== head.head_sha : false,
    "review.consecutiveFailsSincePass": consecutiveFails,
    "event.fromStatus": input.card.status,
    "event.toStatus": input.targetStatus ?? null,
    "event.overrideKind": overrideKind,
  };
  return { ...facts, ...(input.extraFacts ?? {}) };
}

export function buildGuardContext(input: {
  rules: readonly ActiveGuardRule[];
  card: GuardCard;
  actorKind?: string | null;
  unitKey?: string | null;
  heads?: readonly CardHeadRow[];
  head?: CardHeadRow | null;
  verdicts?: readonly CardReviewVerdictRow[];
  linkType?: string | null;
  folderSettings?: unknown;
  automationContext?: unknown;
  extras?: CardAutomationExtras;
  extraFacts?: Record<string, unknown>;
}): GuardTransitionContext {
  const rules = input.rules.filter(hasTransitionTrigger);
  const unitKey = normalizeUnitKey(
    input.unitKey ?? input.head?.unit_key ?? (input.heads ? selectGuardHead(input.heads, input.unitKey)?.unit_key : ""),
  );
  const head = input.head === undefined
    ? selectGuardHead(input.heads ?? [], unitKey)
    : input.head;
  const extras = input.extras ?? readCardAutomationExtras(input.automationContext ?? input.card.automation_context);
  return {
    rules,
    facts: buildGuardFacts({
      card: input.card,
      actorKind: input.actorKind,
      unitKey,
      extras,
      head,
      verdicts: input.verdicts,
      linkType: input.linkType,
      folderSettings: input.folderSettings,
      extraFacts: input.extraFacts,
    }),
  };
}

export function evaluateTransitionGuard(
  context: GuardTransitionContext,
  fromStatus: string,
  toStatus: string,
  actorKind?: string | null,
): GuardDecision {
  if (actorKind === "user") return { allowed: true };
  const matches = guardRulesForEvent(context.rules, "card.transition_attempted");
  for (const { rule, trigger } of matches) {
    const facts = {
      ...context.facts,
      "event.fromStatus": fromStatus,
      "event.toStatus": toStatus,
      "actor.kind": actorKind ?? context.facts["actor.kind"],
      "trigger.id": trigger.id,
    };
    if (!evaluateWithOnUnknown(rule.definition.when, facts, rule.definition.onUnknown)) continue;
    const action = rule.definition.then[0];
    if (action.type !== "deny") continue;
    return {
      allowed: false,
      ruleId: rule.rule_id,
      ruleName: rule.name,
      guidance: action.guidance,
    };
  }
  return { allowed: true };
}

async function optionalRows<T>(read: () => Promise<T[]>): Promise<T[]> {
  try {
    return await read();
  } catch (error) {
    if (typeof error === "object" && error !== null && (error as { code?: unknown }).code === "42P01") return [];
    throw error;
  }
}

export async function loadGuardTransitionContext(
  sql: Sql,
  card: GuardCard,
  actorKind?: string | null,
  extraFacts: Record<string, unknown> = {},
  rules?: readonly ActiveGuardRule[],
): Promise<GuardTransitionContext> {
  const activeRules = rules ?? await listActiveGuardRules(sql, card.folder_id);
  const transitionRules = activeRules.filter(hasTransitionTrigger);
  if (transitionRules.length === 0) return { rules: [], facts: {} };
  const requestedUnit = typeof extraFacts["card.unitKey"] === "string"
    ? extraFacts["card.unitKey"] as string
    : "";
  const heads = await optionalRows(() => listCardHeads(sql, card.id));
  const head = selectGuardHead(heads, requestedUnit);
  const unitKey = head?.unit_key ?? requestedUnit;
  const verdicts = await optionalRows(() => listReviewVerdicts(sql, card.id, unitKey));
  const [link] = await sql<{ link_type: string }[]>`
    SELECT link_type FROM card_links WHERE from_card_id=${card.id} AND link_type IS NOT NULL LIMIT 1`;
  const [folder] = await sql<{ settings: unknown }[]>`
    SELECT settings FROM folders WHERE id=${card.folder_id}`;
  return buildGuardContext({
    rules: transitionRules,
    card,
    actorKind,
    unitKey,
    head,
    verdicts,
    linkType: link?.link_type ?? null,
    folderSettings: folder?.settings,
    automationContext: card.automation_context,
    extraFacts,
  });
}

export async function evaluateCardTransitionGuards(
  sql: Sql,
  card: GuardCard,
  actor: GuardActor | string | null | undefined,
  targetStatus: string,
  extraFacts: Record<string, unknown> = {},
): Promise<GuardDecision> {
  const actorKind = guardActorKind(actor);
  if (actorKind === "user") return { allowed: true };
  const rules = await listActiveGuardRules(sql, card.folder_id);
  const context = await loadGuardTransitionContext(
    sql,
    card,
    actorKind,
    { ...extraFacts, "event.fromStatus": card.status, "event.toStatus": targetStatus },
    rules,
  );
  return evaluateTransitionGuard(context, card.status, targetStatus, actorKind);
}

export async function evaluatePublishGate(
  sql: Sql,
  cardId: string,
  options: {
    unitKey?: string | null;
    headSha?: string | null;
    actorKind?: string | null;
  } = {},
): Promise<PublishGateResult> {
  const [card] = await sql<GuardCard[]>`
    SELECT id,folder_id,status,archived,assignee_agent_id,assignee_session_id,
      to_jsonb(cards)->'automation_context' AS automation_context
    FROM cards WHERE id=${cardId}`;
  if (!card) {
    return {
      allowed: false,
      reason: "card_not_found",
      guidance: "카드를 찾을 수 없습니다.",
      headSha: null,
      publishVerdict: null,
      ownerOverride: null,
      standingApproval: false,
      matchedGuards: [],
    };
  }
  const guardTables = await guardTablesAvailable(sql);
  const heads = guardTables ? await optionalRows(() => listCardHeads(sql, cardId)) : [];
  const requestedUnit = normalizeUnitKey(options.unitKey);
  const head = selectGuardHead(heads, requestedUnit);
  const unitKey = requestedUnit || normalizeUnitKey(head?.unit_key ?? "");
  const headSha = options.headSha ?? head?.head_sha ?? null;
  const verdicts = guardTables ? await optionalRows(() => listReviewVerdicts(sql, cardId, unitKey)) : [];
  const [folder] = await sql<{ settings: unknown }[]>`
    SELECT settings FROM folders WHERE id=${card.folder_id}`;
  const extras = readCardAutomationExtras(card.automation_context);
  const policy = publishPolicyFromSettings(folder?.settings);
  const publishVerdict = headSha
    ? verdicts.find((verdict) => verdict.kind === "publish" && verdict.head_sha === headSha)?.verdict ?? null
    : null;
  const ownerOverride = latestMatchingOverride(extras, "publish_approval", headSha);
  const standingApproval = policy.standingApproval;
  const ownerReviewRequired = extras.ownerReviewRequired || policy.ownerReviewRequired;
  const rules = await listActiveGuardRules(sql, card.folder_id);
  const facts = buildGuardFacts({
    card,
    actorKind: options.actorKind ?? null,
    unitKey,
    head,
    verdicts,
    linkType: null,
    folderSettings: folder?.settings,
    extras,
  });
  facts["card.publishReviewVerdict"] = publishVerdict;
  facts["card.hasStandingPublishApproval"] = standingApproval;
  facts["card.ownerReviewRequired"] = ownerReviewRequired;
  facts["event.overrideKind"] = ownerOverride?.kind ??
    matchingOverrides(extras, headSha).at(-1)?.kind ?? null;
  const matchedGuards: string[] = [];
  let guardDenied: GuardDenyResult | null = null;
  const publishRules = rules.filter((rule) =>
    guardRulesForEvent([rule], "publish.gate_evaluated").length > 0 ||
    rule.definition.processStage === "publish");
  for (const rule of publishRules) {
    const trigger = guardRulesForEvent([rule], "publish.gate_evaluated")[0]?.trigger
      ?? listDefinitionTriggers(rule.definition)[0];
    const ruleFacts = { ...facts, "trigger.id": trigger?.id ?? null };
    if (!evaluateWithOnUnknown(rule.definition.when, ruleFacts, rule.definition.onUnknown)) continue;
    matchedGuards.push(rule.rule_id);
    const action = rule.definition.then[0];
    if (!guardDenied && action.type === "deny") {
      guardDenied = { allowed: false, ruleId: rule.rule_id, ruleName: rule.name, guidance: action.guidance };
    }
  }
  const base = { headSha, publishVerdict, ownerOverride, standingApproval, matchedGuards };
  if (guardDenied) {
    return { allowed: false, reason: "guard_denied", guidance: guardDenied.guidance, ...base };
  }
  if (ownerOverride) return { allowed: true, reason: "owner_override", guidance: null, ...base };
  if (standingApproval) return { allowed: true, reason: "standing_approval", guidance: null, ...base };
  if (ownerReviewRequired) {
    return { allowed: false, reason: "owner_review_required", guidance: "담당자 검토가 필요합니다.", ...base };
  }
  if (publishVerdict === "pass") {
    return { allowed: true, reason: "publish_verdict_pass", guidance: null, ...base };
  }
  if (publishVerdict === "fail") {
    return { allowed: false, reason: "publish_verdict_fail", guidance: "게시 검수 판정이 fail입니다.", ...base };
  }
  if (policy.open) return { allowed: true, reason: "policy_open", guidance: null, ...base };
  return { allowed: false, reason: "publish_verdict_missing", guidance: "게시 검수 판정이 없습니다.", ...base };
}

export type { RuleDefinition };
