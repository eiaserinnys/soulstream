import type { CardRow, FolderActorParams, RepositorySql } from "./control_plane/card_types.js";
import { matches, resolveRules, statuses, type Policy } from "./state/card_rules.js";
import { decideCardTransition } from "./state/card_decision.js";
import { readCardBoardSessions } from "../session/card_board_connections.js";
import { canClaimCard, claimableCardSessions } from "./card_assignee.js";
import type { HumanCardCommand } from "./state/card_human_command.js";
import { evaluateTransitionGuard, loadGuardTransitionContext, type GuardTransitionContext } from "../automation/guard_engine.js";
import type { Sql as AutomationSql } from "../automation/types.js";

export type ValidateReviewer = (nodeId: string, agentId: string, modelPreset: string) => void;
export type Presets = (node: string) => readonly {
  id: string;
  backend: string;
  available: boolean;
  reason?: string | null;
}[] | undefined;

async function sessionInfo(sql: RepositorySql, id: string | null | undefined, presets?: Presets) {
  if (!id) return;
  const [session] = await policySessionQuery(sql, id);
  return projectSessionInfo(session, presets);
}

export function projectSessionInfo(session: { node_id: string; model_preset: string } | undefined, presets?: Presets) {
  if (!session) return;
  const models = presets?.(session.node_id) ?? [];
  return { node: session.node_id, models, backend: models.find((m) => m.id === session.model_preset)?.backend };
}

// Record the observed transition, since many commands have no status in their input.
// The operation and any review created by that transition share the transaction timestamp.
export function recordReopen(payload: Record<string, unknown>, from: CardRow["status"], to: CardRow["status"]) {
  if ((from === "done" || from === "cancelled") && to !== "done" && to !== "cancelled") {
    payload.reopened_from = from;
  }
}

export async function readPolicy(
  sql: RepositorySql,
  card: CardRow,
  actor: FolderActorParams,
  presets?: Presets,
): Promise<Policy> {
  const [folder] = card.folder_rules
    ? [{ policy: card.folder_rules }]
    : await folderRulesQuery(sql, card.folder_id);
  const rules = resolveRules(folder?.policy ?? undefined);
  if (!rules.length) return projectPolicy(actor, { rules, links: [] });
  const [source] =
    await policySourceQuery(sql, card.id);
  const info = source && await sessionInfo(sql, actor.actorSessionId, presets);
  const writer = source && await sessionInfo(sql, source.created_by_session_id, presets);
  const links = await currentReviewLinksQuery(sql, card.id);
  return projectPolicy(actor, { rules, source, info, writer, links });
}

export function currentReviewLinksQuery(sql: RepositorySql, cardId: string) {
  // Discard prior review rounds when a terminal card reopens.
  return sql<PolicyInputs["links"]>`SELECT DISTINCT ON (l.link_type) l.link_type,c.status,c.outcome FROM card_links l
    JOIN cards c ON c.id=l.from_card_id WHERE l.to_card_id=${cardId} AND l.link_type IS NOT NULL
    AND c.created_at >= COALESCE((
      SELECT max(created_at) FROM folder_operations
      WHERE target_kind='card' AND target_id=${cardId}
        AND payload_json->>'reopened_from' IN ('done','cancelled')
    ),'-infinity'::timestamptz)
    ORDER BY l.link_type,c.created_at DESC,c.number DESC`;
}

export type PolicyInputs = {
  rules: Policy["rules"];
  source?: { link_type: string; created_by_session_id: string | null };
  info?: { backend?: string };
  writer?: { backend?: string };
  /** Latest link per type since the last reopen, as selected by readPolicy. */
  links: { link_type: string; status: string; outcome: unknown }[];
};

export function projectPolicy(actor: FolderActorParams, { rules, source, info, writer, links }: PolicyInputs): Policy {
  const facts: Policy["facts"] = { "actor.kind": actor.actorKind, "actor.independentOfSource": false };
  if (!rules.length) return { rules, facts };
  if (source) {
    facts["card.linkedAs"] = source.link_type;
    facts["actor.independentOfSource"] = !!(
      info?.backend &&
      source.created_by_session_id &&
      writer?.backend &&
      source.created_by_session_id !== actor.actorSessionId &&
      writer.backend !== info.backend
    );
  }
  for (const link of links) {
    facts["linked." + link.link_type + ".status"] = link.status;
    facts["linked." + link.link_type + ".outcome"] = link.status === "done" ? link.outcome : null;
  }
  return { rules, facts };
}

export async function projectTransitions(
  sql: RepositorySql,
  card: CardRow,
  actor: FolderActorParams,
  presets?: Presets,
) {
  const policy = await readPolicy(sql, card, actor, presets);
  const board = await readCardBoardSessions(sql, card.id);
  const sessionId = actor.actorSessionId;
  const claims = actor.actorKind === "agent" && sessionId ? await claimableCardSessions(sql, card.id, sessionId) : [];
  const guard = await loadGuardTransitionContext(
    sql as unknown as AutomationSql,
    card,
    actor.actorKind ?? null,
    policy.facts,
  );
  return transitionsFromFacts(card, actor, policy, board, claims, Date.now(), guard);
}

export function transitionsFromFacts(card: CardRow, actor: FolderActorParams, policy: Policy,
  board: ReadonlySet<string>, claims: readonly { session_id: string }[], at: number,
  guard?: GuardTransitionContext) {
  const sessionId = actor.actorSessionId;
  const claim = actor.actorKind === "agent" && canClaimCard(claims, sessionId);
  function entry(command: HumanCardCommand, to: string) {
    const supervises = !!(
      sessionId &&
      actor.actorKind === "agent" &&
      sessionId !== card.assignee_session_id &&
      board.has(sessionId) &&
      ((card.status === "review" && to === "done") ||
        (card.status === "supervisor_review" && (to === "review" || to === "done")))
    );
    const decision = decideCardTransition(
      card,
      [],
      { claim, supervises },
      command,
      { kind: actor.actorKind, sessionId },
      at,
      policy,
    );
    const missing =
      to === "supervisor_review" &&
      (command.type === "REQUEST_REVIEW" || card.status !== to) &&
      ![...board].some((id) => id !== sessionId && id !== card.assignee_session_id);
    const cardRuleDenial = !missing && decision.kind === "reject" && decision.policy
      ? decision.policy
      : null;
    const baseAllowed = !missing && (decision.kind === "apply" || decision.kind === "noop");
    const guardDecision = baseAllowed && !cardRuleDenial && guard
      ? evaluateTransitionGuard(guard, card.status, to, actor.actorKind ?? null)
      : null;
    const guardDenial = guardDecision && !guardDecision.allowed ? guardDecision : null;
    const denial = cardRuleDenial
      ? { deniedBy: cardRuleDenial.ruleId, guidance: cardRuleDenial.guidance }
      : guardDenial
        ? { deniedBy: guardDenial.ruleId, guidance: guardDenial.guidance }
        : {};
    return {
      command: command.type === "SET_STATUS" ? "set_card_status" : "request_card_review",
      to,
      allowed: baseAllowed && !guardDenial,
      ...(!missing ? denial : {}),
    };
  }
  return [
    ...statuses.map((status) =>
      entry(
        { type: "SET_STATUS", status, waitingFor: "verification", wakeAt: new Date(at + 60000).toISOString() },
        status,
      ),
    ),
    entry({ type: "REQUEST_REVIEW", reviewer: "user", ask: "Review" }, "review"),
    entry({ type: "REQUEST_REVIEW", reviewer: "supervisor", ask: "Review" }, "supervisor_review"),
  ];
}

export async function entered(
  sql: RepositorySql,
  card: CardRow,
  from: string,
  actor: FolderActorParams,
  presets: Presets | undefined,
  create: (params: {
    title: string;
    request: string;
    agentId?: string;
    nodeId?: string;
    modelPreset?: string;
    queue: boolean;
  }) => Promise<string>,
) {
  if (from === card.status) return;
  const { rules, facts } = await readPolicy(sql, card, actor, presets);
  for (const rule of rules) {
    const effect = rule.effect;
    if (effect.type !== "create_linked_card" || !matches(rule, from, card.status, facts)) continue;
    const agent = effect.card.assignee?.agentId;
    if (agent && !(await sql`SELECT 1 FROM agent_profiles WHERE agent_id=${agent}`).length)
      throw Object.assign(new Error(`Reviewer agent "${agent}" is unavailable.`), { statusCode: 409 });
    const writer = await sessionInfo(sql, card.assignee_session_id, presets);
    const model = writer?.models.find(
      (m) => m.available && m.backend !== writer.backend && m.reason !== "quota_exhausted" && m.reason !== "limit_rejected",
    );
    if (effect.card.assignee && (!writer?.backend || !model))
      throw Object.assign(new Error("No different backend is available for the linked card."), { statusCode: 409 });
    const render = (v: string) =>
      v.replace(/{{card\.(number|title)}}/g, (_, key) => (key === "title" ? card.title : String(card.number)));
    const child = await create({
      title: render(effect.card.title),
      request: render(effect.card.request),
      agentId: effect.card.assignee?.agentId,
      nodeId: writer?.node,
      modelPreset: effect.card.assignee ? model?.id : undefined,
      queue: effect.card.queue,
    });
    for (const status of effect.returnLink.onStatus) {
      await sql`INSERT INTO card_links(id,from_card_id,to_card_id,on_status,on_outcome,link_type,created_by_session_id)
        VALUES(gen_random_uuid()::text,${child},${card.id},${status},${effect.returnLink.onOutcome ?? null},${effect.linkType},${card.assignee_session_id})`;
    }
  }
}

// Capture the policy alongside the locked state, including for bulk operations.
export async function lockTransitionCard(sql: RepositorySql, cardId: string) {
  const [card] = await sql<CardRow[]>`SELECT * FROM cards CROSS JOIN LATERAL
    (SELECT settings->'cardRules' AS folder_rules FROM folders WHERE folders.id=cards.folder_id) policy
    WHERE id=${cardId} FOR UPDATE OF cards`;
  return card;
}

export function policySessionQuery(sql: RepositorySql, id: string | null | undefined) {
  return sql<
    { node_id: string; model_preset: string }[]
  >`SELECT node_id,model_preset FROM sessions WHERE session_id=${id ?? null}`;
}

export function folderRulesQuery(sql: RepositorySql, folderId: string) {
  return sql`SELECT settings->'cardRules' AS policy FROM folders WHERE id=${folderId}`;
}

export function policySourceQuery(sql: RepositorySql, cardId: string) {
  return sql<{ link_type: string; created_by_session_id: string | null }[]>`SELECT link_type,created_by_session_id FROM card_links WHERE from_card_id=${cardId} AND link_type IS NOT NULL LIMIT 1`;
}
