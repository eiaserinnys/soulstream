import { z } from "zod";
import type { McpToolDefinition } from "./tool_definitions.js";

export const deliveryTools = {
  get_delivery: {
    name: "get_delivery",
    audience: "internal",
    strictInputSchema: true,
    config: {
      description:
        "send_message_to_session 결과의 delivery_id로 그 메시지의 전달 상태를 읽는다. "
        + "보이는 상태 status(pending, queued, consumed, failed, superseded), 원상태 state와 aggregate_state, "
        + "실패 사유 reason, 시도 횟수, 접수와 대기와 전달과 소비와 실패 시각을 돌려준다. 메시지 본문은 싣지 않는다.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        delivery_id: z.string().min(1),
      },
    },
  },
  list_deliveries: {
    name: "list_deliveries",
    audience: "internal",
    strictInputSchema: true,
    config: {
      description:
        "한 세션의 전달 기록을 최근 것부터 돌려준다. target_session_id(그 세션으로 온 메시지)나 "
        + "source_session_id(그 세션이 보낸 메시지) 중 정확히 하나를 준다. "
        + "status(pending, queued, consumed, failed, superseded)를 주면 그 상태만 남긴다. "
        + "limit 기본 50, 최대 200. 항목 꼴은 get_delivery와 같다.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        target_session_id: z.string().min(1).optional(),
        source_session_id: z.string().min(1).optional(),
        status: z.string().min(1).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
    },
  },
} as const satisfies Record<string, McpToolDefinition>;
