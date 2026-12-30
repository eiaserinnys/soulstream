import type { CardRow, FolderActorParams, RepositorySql } from "./card_types.js";
import { boardCandidatesQuery, boardFactsQuery, projectCardBoardSessions } from "../../session/card_board_connections.js";
import { claimableSessionsQuery } from "../card_assignee.js";
import { currentReviewLinksQuery, folderRulesQuery, policySessionQuery, policySourceQuery, projectPolicy,
  projectSessionInfo, transitionsFromFacts, type Presets } from "../card_policy.js";
import { resolveRules } from "../state/card_rules.js";
import { cardDependenciesQuery, dependencySettingQuery, projectDependencies } from "../card_dependencies.js";
import { incomingLinksQuery, outgoingLinksQuery, projectCardLinks } from "../card_links.js";
import { answerPreviewsQuery, attachmentAssetsQuery, legacyAliasesQuery, prepareCardAttachments,
  projectAnswerPreviews, projectAttachmentAssets, projectLegacyAliases, questionsFromFacts } from "../card_attachment_projection.js";
import { attachmentRefIds, attachmentRefsOf } from "../card_attachment_refs.js";
import { automaticReservationQuery } from "../card_execution_service.js";
import { detachTargetsQuery, projectDetachSummary } from "../detach_agents.js";
import { buildGuardContext } from "../../automation/guard_engine.js";
import { activeGuardRulesQuery } from "../../automation/repository.js";
import type { ActiveGuardRule, CardHeadRow, CardReviewVerdictRow, Sql as AutomationSql } from "../../automation/types.js";

type Row = Record<string, unknown>;
type Queries = Record<string, readonly Row[] | Promise<readonly Row[]>>;
type Results<Q> = { [K in keyof Q]: Awaited<Q[K]> };

// Each ordered subquery is aggregated separately so unrelated collections never multiply.
function collections(sql: RepositorySql, queries: Queries) {
  const fields = Object.entries(queries).map(([key, query]) =>
    sql`${key}::text, COALESCE((SELECT json_agg(x) FROM (${query}) x), '[]'::json)`);
  return sql`json_build_object(${fields.reduce((a,b) => sql`${a}, ${b}`)})`;
}

// json_agg bypasses the driver's timestamp decoder. Leave nested JSON and cursor_time untouched.
function restoreDates(rows: readonly Row[]) {
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if ((key.endsWith("_at") || key === "at") && typeof row[key] === "string")
        row[key] = new Date(row[key]);
    }
  }
}

function missingGuardRelation(error: unknown) {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  const message = error instanceof Error ? error.message : String(error);
  if (code === "42703") return /automation_context/.test(message);
  return code === "42P01" && /automation_rules|automation_revisions|card_heads|card_review_verdicts/.test(message);
}

function transitionQueries(sql: RepositorySql, id: string, actor: FolderActorParams, presets: Presets | undefined, guard: boolean) {
  // These two scalar references are static postgres.js fragments in place of bound IDs.
  const folder = sql`target.folder_id` as unknown as string;
  const writer = sql`(SELECT created_by_session_id FROM policy_source)` as unknown as string;
  const none = sql<Row[]>`SELECT 1 AS x WHERE FALSE`;
  return {
    folder: folderRulesQuery(sql,folder),
    source: sql<Awaited<ReturnType<typeof policySourceQuery>>>`SELECT * FROM policy_source`,
    ...(presets && { actor: policySessionQuery(sql,actor.actorSessionId),
      writer: policySessionQuery(sql,writer) }),
    reviews: currentReviewLinksQuery(sql,id),
    claims: claimableSessionsQuery(sql,id,actor.actorSessionId),
    candidates: sql<Awaited<ReturnType<typeof boardCandidatesQuery>>>`SELECT * FROM board_candidates`,
    board: boardFactsQuery(sql,sql`SELECT agent_id,owner,team FROM board_candidates`),
    guardRules: guard ? activeGuardRulesQuery(sql as unknown as AutomationSql, folder) : none,
    guardHeads: guard ? sql<Row[]>`SELECT * FROM card_heads WHERE card_id=${id} ORDER BY unit_key ASC` : none,
    guardVerdicts: guard ? sql<Row[]>`SELECT * FROM card_review_verdicts WHERE card_id=${id} ORDER BY recorded_at DESC, verdict_id DESC` : none,
    guardLink: guard ? sql<Row[]>`SELECT link_type FROM card_links WHERE from_card_id=${id} AND link_type IS NOT NULL LIMIT 1` : none,
    guardFolder: guard ? sql<Row[]>`SELECT settings FROM folders WHERE id=${folder}` : none,
    guardCard: guard ? sql<Row[]>`SELECT to_jsonb(cards)->'automation_context' AS automation_context FROM cards WHERE id=${id}` : none,
  };
}

export async function readCardOpen<T extends Row, Q extends Queries>(
  sql: RepositorySql, id: string, allowed: readonly string[] | null, target: Promise<T[]>,
  queries: Q, actor?: FolderActorParams, presets?: Presets,
) {
  const related = {
    dependencies: cardDependenciesQuery(sql,[id],allowed), settings: dependencySettingQuery(sql),
    outgoing: outgoingLinksQuery(sql,id,allowed), incoming: incomingLinksQuery(sql,id,allowed),
  };
  const policy = actor ? sql`, policy_source AS (${policySourceQuery(sql,id)}),
    board_candidates AS (${boardCandidatesQuery(sql,id)})` : sql``;
  type Result = T & {
    open_rows: Results<Q>;
    open_related: Results<typeof related>;
    open_policy: Results<ReturnType<typeof transitionQueries>> | null;
  };
  const execute = async (guard: boolean) => {
    const transitions = actor ? collections(sql,transitionQueries(sql,id,actor,presets,guard)) : sql`NULL`;
    const [row] = await sql<Result[]>`WITH target AS MATERIALIZED (${target}) ${policy}
      SELECT target.*, ${collections(sql,queries)} AS open_rows,
        ${collections(sql,related)} AS open_related, ${transitions} AS open_policy FROM target`;
    return row;
  };
  let row: Result | undefined;
  try {
    row = await execute(true);
  } catch (error) {
    if (!actor || !missingGuardRelation(error)) throw error;
    row = await execute(false);
  }
  if (!row) return null;
  const { open_rows: rows, open_related: refs, open_policy: facts, ...card } = row;
  for (const collection of Object.values(rows)) restoreDates(collection);
  const dependencies = projectDependencies(refs.dependencies,refs.settings[0]).get(id);
  const links = projectCardLinks(refs.outgoing,refs.incoming);
  function allowedTransitions(current: CardRow) {
    if (!actor || !facts) return undefined;
    const rules = resolveRules(facts.folder[0]?.policy ?? undefined);
    const source = facts.source[0];
    const policy = projectPolicy(actor,{ rules, source, links:facts.reviews,
      info: source && rules.length ? projectSessionInfo(facts.actor?.[0],presets) : undefined,
      writer: source && rules.length ? projectSessionInfo(facts.writer?.[0],presets) : undefined });
    const board = projectCardBoardSessions(current.folder_id,facts.candidates,facts.board[0]!);
    const guard = buildGuardContext({
      rules: (facts.guardRules ?? []) as unknown as ActiveGuardRule[],
      card: current,
      actorKind: actor.actorKind ?? null,
      heads: (facts.guardHeads ?? []) as unknown as CardHeadRow[],
      verdicts: (facts.guardVerdicts ?? []) as unknown as CardReviewVerdictRow[],
      linkType: (facts.guardLink?.[0]?.link_type as string | null | undefined) ?? null,
      folderSettings: facts.guardFolder?.[0]?.settings,
      automationContext: facts.guardCard?.[0]?.automation_context ?? current.automation_context,
      extraFacts: policy.facts,
    });
    return transitionsFromFacts(current,actor,policy,board,facts.claims,Date.now(),guard);
  }
  return { card: card as unknown as T, rows, dependencies, links, allowedTransitions };
}

export async function readCardLookups(sql: RepositorySql, id: string, sources: Row[], questions: Row[],
  origins: readonly string[], detach?: CardRow) {
  const ids = new Set<string>();
  for (const row of sources)
    for (const ref of attachmentRefIds(attachmentRefsOf(row.attachment_refs))) ids.add(ref);
  const keys: string[] = [];
  for (const row of questions) {
    if (row.session_id === null && row.revision === 1 && typeof row.id === "string") keys.push("ask-preview:"+row.id);
    if (Array.isArray(row.attachments)) for (const item of row.attachments)
      if (typeof item?.attachment_id === "string") ids.add(item.attachment_id);
  }
  const locations = ids.size ? prepareCardAttachments(sources,new Map(),id,origins).locations : [];
  const queries = {
    assets: attachmentAssetsQuery(sql,[...ids]), aliases: legacyAliasesQuery(sql,locations),
    previews: answerPreviewsQuery(sql,keys),
    ...(detach && {targets: detachTargetsQuery(sql,detach,automaticReservationQuery(sql,detach))}),
  };
  const [result] = ids.size || keys.length || detach
    ? await sql<{ facts: Results<typeof queries> }[]>`SELECT ${collections(sql,queries)} AS facts` : [];
  const assets = projectAttachmentAssets(result?.facts.assets ?? []);
  const previews = projectAnswerPreviews(result?.facts.previews ?? []);
  return {
    projected: prepareCardAttachments(sources,assets,id,origins).project(projectLegacyAliases(result?.facts.aliases ?? [])),
    questions: (rows: Row[]) => questionsFromFacts(rows,assets,previews,id),
    detachAgents: detach ? projectDetachSummary(detach,result!.facts.targets!) : null,
  };
}
