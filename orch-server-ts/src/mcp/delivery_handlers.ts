import { errorResult, jsonResult } from "@soulstream/mcp-contract";
import { isDeliveryVisibleStatus } from "../control_plane/delivery_visible_status.js";
import type { SessionDeliveryLookupRepository } from "../control_plane/repositories/session_delivery_lookup_repository.js";
import type { McpHostOptions, McpToolHandler } from "./types.js";

/** Host option the delivery tools read; app.ts adds it next to the delivery HTTP routes. */
export type DeliveryLookupHostOptions = {
  deliveries?: Pick<SessionDeliveryLookupRepository, "get" | "list">;
};

function deliveryLookup(options: McpHostOptions) {
  return (options as McpHostOptions & DeliveryLookupHostOptions).deliveries;
}

export const deliveryHandlers = {
  get_delivery: async (options, args) => {
    const lookup = deliveryLookup(options);
    if (!lookup) return errorResult("delivery_lookup_unavailable");
    const deliveryId = String(args.delivery_id);
    const record = await lookup.get(deliveryId);
    if (record === null) return jsonResult({ ok: false, error: `전달을 찾을 수 없습니다: ${deliveryId}` });
    return jsonResult(record);
  },
  list_deliveries: async (options, args) => {
    const lookup = deliveryLookup(options);
    if (!lookup) return errorResult("delivery_lookup_unavailable");
    const target = args.target_session_id as string | undefined;
    const source = args.source_session_id as string | undefined;
    if ((target === undefined) === (source === undefined)) {
      return errorResult("target_session_id와 source_session_id 중 정확히 하나를 줍니다");
    }
    const status = args.status as string | undefined;
    if (status !== undefined && !isDeliveryVisibleStatus(status)) {
      return errorResult("status는 pending, queued, consumed, failed, superseded 중 하나입니다");
    }
    const deliveries = await lookup.list({
      session: target !== undefined ? { target_session_id: target } : { source_session_id: source! },
      ...(status !== undefined ? { status } : {}),
      limit: (args.limit as number | undefined) ?? 50,
    });
    return jsonResult({ deliveries });
  },
} satisfies Record<"get_delivery" | "list_deliveries", McpToolHandler>;
