import { randomUUID } from "node:crypto";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { recordChange, type AuditEntry } from "../audit/audit_writer.js";
import { resolveAgentEffectivePermission } from "../session/agent_effective_permission.js";
import type { ProfileUseAccess, ProfileUseActor } from "../session/profile_use_access.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import type { PostgresQuerySql } from "../runtime/postgres_query_adapter.js";
import { multiUserState } from "../settings/multi_user.js";
import { filterSummaryResult } from "./live_summary_result.js";
import { isResultForm, type ResultForm } from "./result_form.js";

import { summaryLaunchPrefix } from "../session/steering_delivery_invoker.js";

type Launch = {
  sessionId: string;
  agentId: string;
  ownerEmail: string;
  actor: ProfileUseActor;
  prompt: string;
};

type Options = {
  sql: SqlClient;
  profileUse: Pick<ProfileUseAccess, "resolve">;
  run: (launch: Launch) => Promise<{ status: "completed" | "failed"; raw: string | null }>;
};

export function createSummaryInvocation({ sql, profileUse, run }: Options) {
  return async (agentId: string, request: string, actor: ProfileUseActor, channel: "web" | "mcp") => {
    const audit: AuditEntry = {
      action: "summary.invoke", channel, agentProfileId: agentId,
      itemKind: "agent_profile", itemId: agentId, result: "failed",
    };
    const identity = await profileUse.resolve(actor);
    audit.userId = identity.userId;
    audit.agentSessionId = identity.agentSessionId;
    const reject = async (reason: string) => {
      await recordChange(sql as unknown as PostgresQuerySql, { ...audit, reason });
      return { status: 403 as const, error: "Summary agent unavailable" };
    };
    if (!(await multiUserState(sql as unknown as LivePostgresSql)).enabled || !identity.allows(agentId)) {
      return reject("summary_use_denied");
    }
    const [profile] = await sql<{
      owner_id: string; email: string; summary_mode: boolean;
      allow_host_and_knowledge: boolean; summary_result_form: unknown;
    }[]>`
      SELECT p.owner_user_id AS owner_id, u.email, p.summary_mode,
        p.allow_host_and_knowledge, p.summary_result_form
      FROM agent_profiles p JOIN users u ON u.id = p.owner_user_id AND NOT u.disabled
      WHERE p.agent_id = ${agentId}
    `;
    if (!profile?.summary_mode || profile.allow_host_and_knowledge || !isResultForm(profile.summary_result_form)) {
      return reject("summary_profile_unavailable");
    }
    const sessionId = randomUUID();
    const form: ResultForm = profile.summary_result_form;
    audit.agentOwnerUserId = profile.owner_id;
    audit.requestId = sessionId;
    audit.itemKind = "summary_invocation";
    audit.itemId = sessionId;
    await sql`INSERT INTO steering_launch_invokers (launch_kind, launch_id, user_ids, sender_session_ids)
      VALUES ('session', ${summaryLaunchPrefix + sessionId}, ARRAY[${profile.owner_id}::uuid], '{}')`;
    let raw: string | null = null;
    let result: Awaited<ReturnType<typeof filterSummaryResult>> = null;
    let reason = "summary_execution_failed";
    try {
      const execution = await run({
        sessionId, agentId, ownerEmail: profile.email, actor,
        prompt: "Return only a JSON object matching this result form: " + JSON.stringify(form) + "\n\nRequest:\n" + request,
      });
      raw = execution.raw;
      if (execution.status === "completed") {
        reason = "summary_validation_failed";
        let output: unknown;
        try { output = JSON.parse(raw ?? ""); } catch { /* Non-JSON output fails validation. */ }
        const permission = "sessionId" in actor ? await resolveAgentEffectivePermission(sql, actor.sessionId) : null;
        if (permission) audit.invokerChain = permission.invokerChain;
        if (identity.userId || permission?.access.policy) {
          result = await filterSummaryResult(sql as unknown as PostgresQuerySql,
            identity.userId ?? permission?.access.policy, form, output);
        }
      }
    } catch {
      reason = "summary_execution_failed";
    }
    await sql.begin(async tx => {
      const key = await recordChange(tx, { ...audit, result: result === null ? "failed" : "allowed",
        ...(result === null ? { reason } : {}) });
      if (!key) throw new Error("Summary audit key unavailable");
      await tx`INSERT INTO summary_invocations (
        id, caller_user_id, agent_profile_id, agent_owner_user_id, session_id, request_text,
        validated_result, raw_result, status, audit_entry_id, audit_occurred_at
      ) VALUES (
        ${sessionId}, ${identity.userId ?? null}, ${agentId}, ${profile.owner_id}, ${sessionId}, ${request},
        ${result === null ? null : tx.json(result)}, ${raw}, ${result === null ? "failed" : "allowed"},
        ${key.id}::bigint, ${key.occurredAt}::timestamptz
      )`;
      await tx`DELETE FROM steering_launch_invokers
        WHERE launch_kind = 'session' AND launch_id = ${summaryLaunchPrefix + sessionId}
        AND EXISTS (SELECT 1 FROM sessions WHERE session_id = ${sessionId} AND summary_run)`;
    });
    return result === null
      ? { status: 422 as const, error: reason === "summary_validation_failed" ? "Summary result validation failed" : "Summary execution failed" }
      : { status: 200 as const, result };
  };
}
