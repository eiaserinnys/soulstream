import { randomUUID } from "node:crypto";
import type { JSONValue } from "postgres";
import type {
  CardHeadRow,
  CardReviewVerdictRow,
  ReviewVerdictKind,
  ReviewVerdictValue,
  Sql,
} from "./types.js";
import { normalizeUnitKey } from "./subject.js";

export async function upsertCardHead(
  sql: Sql,
  input: {
    cardId: string;
    unitKey?: string | null;
    headSha: string;
    pushedSha?: string | null;
    worktreeId?: string | null;
    observedAt?: Date;
  },
): Promise<CardHeadRow> {
  const unitKey = normalizeUnitKey(input.unitKey);
  const observedAt = input.observedAt ?? new Date();
  const [row] = await sql<CardHeadRow[]>`
    INSERT INTO card_heads (card_id, unit_key, head_sha, pushed_sha, worktree_id, observed_at, updated_at)
    VALUES (${input.cardId}, ${unitKey}, ${input.headSha}, ${input.pushedSha ?? null},
      ${input.worktreeId ?? null}, ${observedAt}, now())
    ON CONFLICT (card_id, unit_key) DO UPDATE SET
      head_sha = EXCLUDED.head_sha,
      pushed_sha = EXCLUDED.pushed_sha,
      worktree_id = EXCLUDED.worktree_id,
      observed_at = EXCLUDED.observed_at,
      updated_at = now()
    RETURNING *`;
  return row!;
}

export async function getCardHead(
  sql: Sql,
  cardId: string,
  unitKey?: string | null,
): Promise<CardHeadRow | null> {
  const normalized = normalizeUnitKey(unitKey);
  const [row] = await sql<CardHeadRow[]>`
    SELECT * FROM card_heads WHERE card_id = ${cardId} AND unit_key = ${normalized}`;
  return row ?? null;
}

export function listCardHeads(sql: Sql, cardId: string): Promise<CardHeadRow[]> {
  return sql<CardHeadRow[]>`
    SELECT * FROM card_heads WHERE card_id = ${cardId} ORDER BY unit_key ASC`;
}

export async function recordReviewVerdict(
  sql: Sql,
  input: {
    verdictId?: string;
    cardId: string;
    unitKey?: string | null;
    headSha?: string | null;
    kind?: ReviewVerdictKind;
    verdict: ReviewVerdictValue;
    reviewerCardId?: string | null;
    reviewerSessionId?: string | null;
    backend?: string | null;
    findings?: JSONValue;
    recordedAt?: Date;
  },
): Promise<CardReviewVerdictRow> {
  const verdictId = input.verdictId ?? randomUUID();
  const unitKey = normalizeUnitKey(input.unitKey);
  const headSha = input.headSha ?? "";
  const kind = input.kind ?? "code";
  const findings = input.findings ?? [];
  const recordedAt = input.recordedAt ?? new Date();
  const [row] = await sql<CardReviewVerdictRow[]>`
    INSERT INTO card_review_verdicts
      (verdict_id, card_id, unit_key, head_sha, kind, verdict, reviewer_card_id, reviewer_session_id,
       backend, findings, recorded_at)
    VALUES
      (${verdictId}, ${input.cardId}, ${unitKey}, ${headSha}, ${kind}, ${input.verdict},
       ${input.reviewerCardId ?? null}, ${input.reviewerSessionId ?? null}, ${input.backend ?? null},
       ${sql.json(findings)}, ${recordedAt})
    ON CONFLICT (card_id, unit_key, head_sha, kind, COALESCE(reviewer_card_id, '')) DO UPDATE SET
      verdict = EXCLUDED.verdict,
      reviewer_session_id = EXCLUDED.reviewer_session_id,
      backend = EXCLUDED.backend,
      findings = EXCLUDED.findings,
      recorded_at = EXCLUDED.recorded_at
    RETURNING *`;
  return row!;
}

export function listReviewVerdicts(
  sql: Sql,
  cardId: string,
  unitKey?: string | null,
): Promise<CardReviewVerdictRow[]> {
  const normalized = normalizeUnitKey(unitKey);
  return sql<CardReviewVerdictRow[]>`
    SELECT * FROM card_review_verdicts
    WHERE card_id = ${cardId} AND unit_key = ${normalized}
    ORDER BY recorded_at DESC, verdict_id DESC`;
}

export async function countConsecutiveReviewFailsSincePass(
  sql: Sql,
  cardId: string,
  unitKey?: string | null,
  since?: Date | null,
): Promise<number> {
  const normalized = normalizeUnitKey(unitKey);
  const sinceValue = since ?? null;
  const rows = await sql<{ verdict: ReviewVerdictValue }[]>`
    SELECT verdict FROM card_review_verdicts
    WHERE card_id = ${cardId} AND unit_key = ${normalized}
      AND (${sinceValue}::timestamptz IS NULL OR recorded_at >= ${sinceValue}::timestamptz)
    ORDER BY recorded_at DESC, verdict_id DESC`;
  let count = 0;
  for (const row of rows) {
    if (row.verdict === "pass") break;
    if (row.verdict === "fail") count += 1;
  }
  return count;
}
