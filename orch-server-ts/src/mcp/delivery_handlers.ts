import { SERVICE_CALLER } from "../auth/service_caller.js";
import { ProfileUseDenied } from "../session/profile_use_access.js";
import { requireTurn } from "../session/turn_access.js";
import { randomUUID } from "node:crypto";
import { buildCanonicalDeliveryPayload } from "@soulstream/wire-schema/delivery";
import { executeInterveneCommand } from "../session/session_action_command_errors.js";
import { sessionDeliveryInterventionPayload } from "../session/session_delivery_intervention_payload.js";
import { errorResult, jsonResult } from "@soulstream/mcp-contract";
import { isDeliveryVisibleStatus } from "../control_plane/delivery_visible_status.js";
import type { SessionDeliveryLookupRepository } from "../control_plane/repositories/session_delivery_lookup_repository.js";
import type { McpHostOptions, McpToolHandler } from "./types.js";

/** Host option the delivery tools read; app.ts adds it next to the delivery HTTP routes. */
export type DeliveryLookupHostOptions = {
  deliveries?: Pick<SessionDeliveryLookupRepository, "get" | "list">
    & Partial<Pick<SessionDeliveryLookupRepository, "coordinatorSessionId" | "listOpenRequests" | "closeRequest">>;
};

function deliveryLookup(options: McpHostOptions) {
  return (options as McpHostOptions & DeliveryLookupHostOptions).deliveries;
}

export const deliveryHandlers = {
  send_message_to_coordinator: async (options, args, context) => {
    if (!context.callerSessionId) return errorResult("authenticated_sender_session_required");
    const lookup = deliveryLookup(options);
    const target = await lookup?.coordinatorSessionId?.();
    if (!target) return errorResult("coordinator_setting_missing: 조율 영구 세션이 설정되어 있지 않습니다");
    if (options.resolveOwnerAccess) {
      const access = await options.cards.resolveAccess();
      if (access.restricted) {
        if (!options.sessions) return errorResult("Folder access denied");
        await requireTurn(access, (await options.sessions.repositoryProvider()).sessionReads, target, context.callerSessionId);
      }
    }
    const dispatch = options.sessionMessages;
    if (!dispatch?.deliveryRepositoryProvider) return errorResult("delivery_registration_unavailable");

    try {
      await dispatch.requireResumeProfile?.(SERVICE_CALLER, target, context.callerSessionId);
    } catch (error) {
      if (error instanceof ProfileUseDenied) return errorResult(error.message, { code: error.code });
      throw error;
    }
    await dispatch.moveToPersistentRunNode?.(target);
    const deliveryId = randomUUID();
    const source = "coordinator_request";
    const callerInfo = { ...context.callerInfo, source: "agent", session_id: context.callerSessionId };
    const canonical = buildCanonicalDeliveryPayload({
      text: String(args.text), user: "agent", source,
      completionId: deliveryId, relationKey: deliveryId,
      callerInfo,
      context: [{
        key: "coordinator_request",
        content: { delivery_id: deliveryId, card_id: args.card_id ?? null, sender: callerInfo.session_id },
      }],
    });
    const repository = await dispatch.deliveryRepositoryProvider();
    const { row, conflict } = await repository.register({
      deliveryId, targetSessionId: target, sourceSessionId: context.callerSessionId,
      intent: "durable_next_turn", source, relationKey: deliveryId, completionId: deliveryId,
      producerId: args.card_id as string | undefined, ...canonical,
    });
    if (conflict) return errorResult("delivery_identity_conflict");
    const payload = sessionDeliveryInterventionPayload(row);
    if (!payload.ok) return jsonResult({ ok: true, delivery_id: deliveryId });
    const delivery = await executeInterveneCommand(dispatch, payload.value, deliveryId);
    return jsonResult({ ok: true, delivery_id: deliveryId, delivery: delivery.body });
  },
  close_request: async (options, args, context) => {
    const lookup = deliveryLookup(options);
    const target = await lookup?.coordinatorSessionId?.();
    if (!target || target !== context.callerSessionId) return errorResult("coordinator_session_required");
    if (!lookup?.closeRequest) return errorResult("delivery_lookup_unavailable");
    const deliveryId = String(args.delivery_id);
    const closed = await lookup.closeRequest(target, deliveryId, args.outcome as string | undefined);
    return closed ? jsonResult({ ok: true, delivery_id: deliveryId })
      : errorResult("request_not_closable: 처리 완료로 표시할 수 있는 요청이 아닙니다");
  },
  get_delivery: async (options, args, context) => {
    const lookup = deliveryLookup(options);
    if (!lookup) return errorResult("delivery_lookup_unavailable");
    const deliveryId = String(args.delivery_id);
    const record = await lookup.get(deliveryId);
    if (options.resolveOwnerAccess && (await options.cards.resolveAccess()).restricted &&
        (!context.callerSessionId || !record || (record.source_session_id !== context.callerSessionId && record.target_session_id !== context.callerSessionId)))
      return errorResult("Folder access denied");
    if (record === null) return jsonResult({ ok: false, error: `전달을 찾을 수 없습니다: ${deliveryId}` });
    return jsonResult(record);
  },
  list_deliveries: async (options, args, context) => {
    const lookup = deliveryLookup(options);
    if (!lookup) return errorResult("delivery_lookup_unavailable");
    if (args.open_requests === true) {
      const target = await lookup.coordinatorSessionId?.();
      if (!target || target !== context.callerSessionId) return errorResult("coordinator_session_required");
      if (!lookup.listOpenRequests) return errorResult("delivery_lookup_unavailable");
      if ((args.target_session_id !== undefined && args.target_session_id !== target)
        || args.source_session_id !== undefined || args.status !== undefined || args.limit !== undefined) {
        return errorResult("open_requests는 조율 세션의 열린 요청 전체를 반환합니다");
      }
      return jsonResult({ deliveries: await lookup.listOpenRequests(target) });
    }
    const target = args.target_session_id as string | undefined;
    const source = args.source_session_id as string | undefined;
    if ((target === undefined) === (source === undefined)) {
      return errorResult("target_session_id와 source_session_id 중 정확히 하나를 줍니다");
    }
    const status = args.status as string | undefined;
    if (status !== undefined && !isDeliveryVisibleStatus(status)) {
      return errorResult("status는 pending, queued, consumed, closed, failed, superseded 중 하나입니다");
    }
    const deliveries = await lookup.list({
      session: target !== undefined ? { target_session_id: target } : { source_session_id: source! },
      ...(status !== undefined ? { status } : {}),
      limit: (args.limit as number | undefined) ?? 50,
    });
    return jsonResult({ deliveries });
  },
} satisfies Record<"send_message_to_coordinator" | "close_request" | "get_delivery" | "list_deliveries", McpToolHandler>;
