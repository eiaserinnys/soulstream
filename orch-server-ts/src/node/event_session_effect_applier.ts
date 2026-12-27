import type { EventCanonicalSessionProjection } from "@soulstream/wire-schema";
import { isRecord } from "@soulstream/wire-schema/json-record";
import type {
  EventIngressQuerySql,
  EventSessionEffectApplier,
} from "./event_ingress_repository.js";
import type {
  EventSessionEffect,
  EventSessionEffectResult,
} from "./event_ingress_types.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { discardTerminalResumeNotificationProjections } from
  "../control_plane/repositories/session_delivery_notification_projection_repository.js";
import { normalizeLastChatMessage } from
  "../session/session_feed_projection.js";
import { lastChatMessageFromEnvelope } from
  "./last_chat_message_projection.js";

export const applyEventSessionEffect: EventSessionEffectApplier = async (
  sql,
  input,
) => {
  const { effect, envelope, eventId } = input;
  if (effect.kind === "last_message") {
    const canonical = lastChatMessageFromEnvelope(envelope, eventId);
    if (canonical === null) {
      return {
        applied: false,
        canonicalSession: null,
        canonicalLastMessage: null,
      };
    }
    const rows = await sql<Array<{ applied: boolean; last_message: unknown }>>`
      SELECT * FROM session_apply_last_chat_message(
        ${envelope.session_id},
        ${eventId},
        ${sql.json(canonical)},
        ${new Date(envelope.created_at)}
      )
    `;
    const row = rows[0];
    if (!row || rows.length !== 1 || typeof row.applied !== "boolean") {
      throw new Error("last chat message projection did not return one application row");
    }
    const stored = normalizeLastChatMessage(row.last_message);
    if (stored === null) {
      throw new Error("last chat message projection returned an invalid materialization");
    }
    return {
      applied: row.applied,
      canonicalSession: null,
      canonicalLastMessage: stored,
    };
  }
  if (effect.kind === "set_backend_session_id") {
    if (await hasConflictingBackendSessionId(sql, input)) {
      return { applied: false, canonicalSession: null };
    }
    await sql`SELECT session_set_claude_id(${envelope.session_id}, ${effect.backend_session_id})`;
    return appliedWithoutCanonicalProjection();
  }
  if (effect.kind === "rotate_backend_session_id") {
    await sql`
      SELECT session_rotate_claude_id(
        ${envelope.session_id},
        ${effect.expected_backend_session_id},
        ${effect.backend_session_id}
      )
    `;
    return appliedWithoutCanonicalProjection();
  }
  if (effect.kind === "running_transition") {
    // 잇기 되살림(R1)은 기대 종료 번호 없이 종료 재개로 부른다.
    const terminalResume = input.terminalResume === true;
    const expectedTerminalEventId = terminalResume
      ? null
      : effect.expected_terminal_event_id ?? null;
    const rows = await sql<CanonicalTransitionRow[]>`SELECT * FROM session_apply_running_transition(
      ${envelope.session_id},
      ${effect.review_state},
      ${expectedTerminalEventId},
      ${terminalResume || effect.expected_terminal_event_id !== undefined},
      ${new Date(effect.updated_at)}
    )`;
    const application = canonicalTransitionApplication(rows, "running");
    await discardTerminalResumeProjectionIfApplied(
      sql,
      envelope.session_id,
      expectedTerminalEventId,
      application.applied,
    );
    return application;
  }
  if (effect.kind === "execution_registration") {
    return await applyExecutionRegistration(
      sql,
      envelope.session_id,
      effect,
    );
  }
  if (effect.kind === "execution_acquire") {
    const application = await applyExecutionRegistration(
      sql,
      envelope.session_id,
      effect,
    );
    return {
      ...application,
      canonicalExecutionOwnership: application.canonicalExecutionRegistration
        ? {
            ownership_generation: 1,
            owner_kind: effect.owner_kind,
            manifest_id: effect.manifest_id,
            runtime_env_identity: effect.runtime_env_identity,
            registration_id:
              application.canonicalExecutionRegistration.registration_id,
            pid: effect.pid,
            start_identity: effect.start_identity,
            execution_command_id:
              application.canonicalExecutionRegistration.execution_command_id,
            phase: "active",
            failure_reason: null,
          }
        : null,
    };
  }
  if (effect.kind === "terminal_transition") {
    return await applyTerminalTransition(sql, envelope.session_id, input.eventId, effect);
  }
  const { entry } = effect;
  const persistent = entry.type === "persistent_session";
  if (persistent && isRecord(entry.value) && entry.value.enabled === true) {
    // Ingress already locks the session. Commit the owner and marker together.
    // A promotion can supply its caller. Service and legacy commands use the registered creator.
    const [owned] = await sql`
      UPDATE sessions AS s SET agent_owner_user_id = u.id
      FROM users AS u WHERE s.session_id = ${envelope.session_id}
        AND s.pas_kind IS DISTINCT FROM 'team'
        AND u.id = COALESCE(s.agent_owner_user_id, ${effect.owner_user_id ?? null}::uuid, s.created_by_user_id)
        AND NOT u.disabled
      RETURNING s.session_id
    `;
    if (!owned) {
      const [team] = await sql`SELECT 1 FROM sessions WHERE session_id=${envelope.session_id} AND pas_kind='team'`;
      if (!team) return await persistentMetadataApplication(sql, envelope.session_id, false);
    }
  }
  await sql`
    SELECT session_apply_metadata_entry(
      ${envelope.session_id},
      ${JSON.stringify(effect.entry)},
      ${effect.replace_existing_type ?? null},
      ${new Date(effect.updated_at)}
    )
  `;
  return persistent
    ? await persistentMetadataApplication(sql, envelope.session_id, true)
    : appliedWithoutCanonicalProjection();
};

async function persistentMetadataApplication(sql: EventIngressQuerySql, sessionId: string, applied: boolean) {
  // Receipt replays carry the same application verdict as the first ACK.
  const rows = await sql<CanonicalTransitionRow[]>`
    SELECT ${applied}::boolean AS applied, status, termination_reason, termination_detail,
      review_state, last_assistant_text, termination_event_id, updated_at, last_event_id
    FROM sessions WHERE session_id = ${sessionId}
  `;
  return canonicalTransitionApplication(rows, "persistent session metadata");
}

/**
 * 저장된 claude_session_id가 있고 들어온 값과 다르면 true. 세션 행은 호출 앞에서
 * lockSession이 이미 잡았으므로 잠금 없이 읽는다. true이면 불변 예외로 사건 전체가
 * 버려지지 않게 호출부가 효과만 건너뛰고 사건은 그대로 커밋한다.
 */
async function hasConflictingBackendSessionId(
  sql: EventIngressQuerySql,
  input: Parameters<EventSessionEffectApplier>[1],
): Promise<boolean> {
  const { envelope, effect, eventId, warn } = input;
  if (effect.kind !== "set_backend_session_id") return false;
  const stored = await sql<Array<{ claude_session_id: string | null }>>`
    SELECT claude_session_id FROM sessions
    WHERE session_id = ${envelope.session_id}
  `;
  const storedId = stored[0]?.claude_session_id ?? null;
  if (storedId === null || storedId === "" || storedId === effect.backend_session_id) {
    return false;
  }
  warn({
    cause_code: "BACKEND_SESSION_ID_MISMATCH_SKIPPED",
    session_id: envelope.session_id,
    stored_claude_session_id: storedId,
    incoming_claude_session_id: effect.backend_session_id,
    event_id: eventId,
  }, "backend session id mismatch skipped");
  return true;
}

type CanonicalTransitionRow = {
  applied: boolean;
  status: string;
  termination_reason: string | null;
  termination_detail: string | null;
  review_state: string;
  last_assistant_text: string | null;
  termination_event_id: number | null;
  updated_at: Date | string;
  last_event_id: number | null;
};

type CanonicalRegistrationRow = CanonicalTransitionRow & {
  execution_registration_id: string | null;
  execution_command_id: string | null;
};

async function applyExecutionRegistration(
  sql: EventIngressQuerySql,
  sessionId: string,
  effect: Extract<
    EventSessionEffect,
    { kind: "execution_registration" | "execution_acquire" }
  >,
): Promise<EventSessionEffectResult> {
  const rows = await sql<CanonicalRegistrationRow[]>`
    SELECT * FROM session_record_execution_registration(
      ${sessionId},
      ${effect.registration_id},
      ${effect.execution_command_id},
      ${effect.review_state},
      ${effect.expected_terminal_event_id ?? null},
      ${effect.expected_terminal_event_id !== undefined},
      ${new Date(effect.updated_at)}
    )
  `;
  const application = canonicalTransitionApplication(rows, "execution registration");
  await discardTerminalResumeProjectionIfApplied(
    sql,
    sessionId,
    effect.expected_terminal_event_id,
    application.applied,
  );
  const row = rows[0]!;
  if (
    (row.execution_registration_id === null)
    !== (row.execution_command_id === null)
  ) {
    throw new Error(
      "execution registration transition returned a partial canonical registration",
    );
  }
  return {
    ...application,
    canonicalExecutionRegistration: row.execution_registration_id === null
      ? null
      : {
          registration_id: row.execution_registration_id,
          execution_command_id: row.execution_command_id!,
        },
  };
}

async function discardTerminalResumeProjectionIfApplied(
  sql: EventIngressQuerySql,
  sessionId: string,
  terminalRevision: number | null | undefined,
  applied: boolean,
): Promise<void> {
  if (!applied || terminalRevision == null) return;
  await discardTerminalResumeNotificationProjections(
    sql as unknown as SqlClient,
    sessionId,
    terminalRevision,
  );
}

async function applyTerminalTransition(
  sql: EventIngressQuerySql,
  sessionId: string,
  eventId: number,
  effect: Extract<EventSessionEffect, { kind: "terminal_transition" }>,
): Promise<EventSessionEffectResult> {
  const rows = await sql<CanonicalTransitionRow[]>`
    SELECT * FROM session_apply_terminal_transition(
      ${sessionId},
      ${effect.status},
      ${effect.termination_reason},
      ${effect.termination_detail},
      ${effect.review_state},
      ${effect.last_assistant_text ?? null},
      ${eventId},
      ${new Date(effect.updated_at)}
    )
  `;
  return {
    ...canonicalTransitionApplication(rows, "terminal"),
    canonicalExecutionRegistration: null,
  };
}

function canonicalTransitionApplication(
  rows: CanonicalTransitionRow[],
  transition: string,
): EventSessionEffectResult {
  const row = rows[0];
  if (!row || rows.length !== 1) {
    throw new Error(`${transition} transition did not return one canonical session row`);
  }
  if (typeof row.applied !== "boolean") {
    throw new Error(`${transition} transition returned an invalid applied result`);
  }
  return {
    applied: row.applied,
    canonicalSession: canonicalProjection(row, transition),
  };
}

function canonicalProjection(
  row: CanonicalTransitionRow,
  transition: string,
): EventCanonicalSessionProjection {
  const updatedAt = row.updated_at instanceof Date
    ? row.updated_at.toISOString()
    : row.updated_at;
  if (typeof updatedAt !== "string" || !Number.isFinite(new Date(updatedAt).getTime())) {
    throw new Error(`${transition} transition returned an invalid canonical updated_at`);
  }
  return {
    status: row.status,
    termination_reason: row.termination_reason,
    termination_detail: row.termination_detail,
    review_state: row.review_state,
    last_assistant_text: row.last_assistant_text,
    termination_event_id: row.termination_event_id,
    updated_at: updatedAt,
    last_event_id: row.last_event_id,
  };
}

function appliedWithoutCanonicalProjection(): EventSessionEffectResult {
  return { applied: true, canonicalSession: null };
}
