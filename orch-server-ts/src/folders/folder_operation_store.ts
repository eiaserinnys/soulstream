import type { RepositorySql, FolderOperationRow } from "../cards/control_plane/card_types.js";
import { type AppendFolderOperationTxParams, normalizeOperation, requireOne } from "../cards/control_plane/card_models.js";
import { asPostgresJsonValue } from "../cards/control_plane/repository_helpers.js";
import { recordChange } from "../audit/audit_writer.js";
import { boardAuditActor } from "../audit/board_audit_actor.js";
import { captureSteeringLaunchInvokers } from "../session/steering_delivery_invoker.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";

export async function appendFolderOperation(sql: RepositorySql, params: AppendFolderOperationTxParams): Promise<FolderOperationRow> {
    const rows = await sql<FolderOperationRow[]>`
      INSERT INTO folder_operations (
        id, folder_id, target_kind, target_id, operation_type,
        actor_kind, actor_session_id, actor_event_id, actor_user_id,
        idempotency_key, payload_json, reason
      )
      VALUES (
        ${params.id}, ${params.folderId}, ${params.targetKind}, ${params.targetId},
        ${params.operationType}, ${params.actorKind}, ${params.actorSessionId ?? null},
        ${params.actorEventId}, ${params.actorUserId ?? null}, ${params.idempotencyKey ?? null},
        ${sql.json(asPostgresJsonValue(params.payload))}::jsonb, ${params.reason ?? null}
      )
      RETURNING *
    `;
    const operation = normalizeOperation(requireOne(rows, "appendOperationTx"));
    if (params.actorKind === "agent" && params.actorSessionId && params.targetKind === "card" &&
        (params.operationType === "execute_card" ||
          params.operationType === "create_card" && operation.payload_json.queue === true ||
          params.operationType === "set_card_status" && operation.payload_json.status === "queued")) {
      await captureSteeringLaunchInvokers(sql as unknown as SqlClient, "card_operation", operation.id, params.actorSessionId);
    }
    const kind = params.targetKind;
    const [item] = kind === "card"
      ? await sql`SELECT title, folder_id, version FROM cards WHERE id = ${params.targetId}`
      : kind === "folder"
        ? await sql`SELECT name AS title, parent_folder_id AS folder_id, version FROM folders WHERE id = ${params.targetId}`
        : [];
    const action = params.operationType.split("_").filter(part => part !== kind).join("_");
    await recordChange(sql, {
      ...(await boardAuditActor(sql, { ...params, actorSessionId: params.actorSessionId ?? null })),
      action: `${kind}.${action}`,
      reason: params.auditReason,
      itemKind: kind,
      itemId: params.targetId,
      itemTitle: !params.omitAuditTitle && typeof item?.title === "string" ? item.title : undefined,
      itemCategory: typeof item?.folder_id === "string" ? item.folder_id : params.folderId ?? undefined,
      itemVersion: typeof item?.version === "number" ? item.version : undefined,
    });
    return operation;
}
