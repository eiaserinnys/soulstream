import { admissionRunMatches, admissionCapacityResult, type EvidenceRun } from './state/card_server_evidence.js';
import { cardCapacitySessions } from "./card_capacity.js";
import { randomUUID } from "node:crypto";
import type { RepositorySql } from "./control_plane/card_types.js";

function parsePolicyVersion(value: unknown): number {
  const version =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^[1-9]\d*$/.test(value)
        ? Number(value)
        : Number.NaN;
  if (!Number.isSafeInteger(version) || version < 1)
    throw new TypeError(
      "card_orchestration version must be a positive safe integer",
    );
  return version;
}

/** Card lock, run fencing and node capacity admission are in the same mutation transaction. */
export async function readPolicyAdmission(
  sql: RepositorySql,
  input: {
    runId: string;
    leaseToken: string;
    sessionId: string;
    /** Candidate node being admitted. */
    nodeId: string;
    /** Install default for a card that names no node; never merged with the candidate. */
    defaultNodeId: string;
    cardId: string;
    cardVersion: number;
    workerInput: Record<string, unknown>;
  },
) {
  const policy = (
    await sql<
      { version: unknown; enabled: boolean }[]
    >`SELECT version,(value->>'enabled')::boolean AS enabled FROM system_settings WHERE setting_key='card_orchestration' FOR SHARE`
  )[0];
  if (!policy?.enabled) return {result:'lockedPolicyDisabled' as const};
  const policyVersion = parsePolicyVersion(policy.version);
  const run = (
    await sql<
      Pick<EvidenceRun, "policy_version" | "decision">[]
    >`SELECT * FROM card_orchestration_runs WHERE id=${input.runId} AND state='decided' AND lease_token=${input.leaseToken} AND lease_expires_at>NOW() FOR UPDATE`
  )[0];
  if (!admissionRunMatches(run,policyVersion,input.cardId,input.cardVersion))return {result:'stale' as const};
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${"card_capacity:" + input.nodeId},0))`;
  const capacity = (
    await sql<
      { limit: number }[]
    >`SELECT COALESCE((value->'nodeConcurrency'->>${input.nodeId})::int,(value->'nodeConcurrency'->>'default')::int) AS limit FROM system_settings WHERE setting_key='card_dispatch' FOR SHARE`
  )[0]?.limit;
  if (capacity === undefined) return {result:'missingCapacity' as const};
  const occupied=await cardCapacitySessions(sql);
  const capacityResult=admissionCapacityResult(capacity,occupied,input.sessionId,input.nodeId);
  if(capacityResult!=='ok')return {result:capacityResult};
  const valid =
    await sql`SELECT c.id FROM cards c JOIN folders f ON f.id=c.folder_id
      LEFT JOIN sessions owner ON owner.session_id=c.assignee_session_id
      WHERE c.id=${input.cardId} AND NOT c.archived AND NOT f.archived
      AND ((c.assignee_kind='agent' AND c.assignee_agent_id=${String(input.workerInput.agentId)} AND COALESCE(c.node_id,${input.defaultNodeId})=${input.nodeId}
        AND c.model_preset IS NOT DISTINCT FROM ${input.workerInput.configuredModelPreset ?? null})
      OR (c.assignee_kind='session' AND owner.session_id=${input.sessionId} AND owner.node_id=${input.nodeId}
        AND owner.agent_id=${String(input.workerInput.agentId)} AND owner.model_preset IS NOT DISTINCT FROM ${input.workerInput.modelPreset ?? null}))`;
  if (!valid.length) return {result:'ineligible' as const};
  return {result:'ok' as const,commit:async()=>{
  await sql`INSERT INTO card_orchestration_dispatches(run_id,card_id,session_id,node_id,input,launch_token,state) VALUES(${input.runId},${input.cardId},${input.sessionId},${input.nodeId},${sql.json({...input.workerInput,admittedCardVersion:input.cardVersion+1})},${randomUUID()},'admitted')`;
  }};
}
