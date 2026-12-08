import { z } from "zod";
import type { McpToolDefinition } from "./tool_definitions.js";

export const deliveryTools = {
  send_message_to_coordinator: {
    name: "send_message_to_coordinator",
    audience: "internal",
    strictInputSchema: true,
    config: {
      description: "설정된 조율 세션의 다음 턴에 요청을 전달하고 장부의 delivery_id를 돌려준다.",
      inputSchema: { text: z.string().trim().min(1), card_id: z.string().min(1).optional() },
    },
  },
  close_request: {
    name: "close_request",
    audience: "internal",
    strictInputSchema: true,
    config: {
      description: "조율 세션이 모델에 입력됐거나 전달 결과가 불확실한 요청을 처리 완료로 표시한다.",
      inputSchema: { delivery_id: z.string().min(1), outcome: z.string().min(1).max(24).optional() },
    },
  },
  get_delivery: {
    name: "get_delivery",
    audience: "internal",
    strictInputSchema: true,
    config: {
      description:
        "send_message_to_session 결과의 delivery_id로 그 메시지의 전달 상태를 읽는다. "
        + "보이는 상태 status(pending, queued, consumed, closed, failed, superseded), 원상태 state와 aggregate_state, "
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
        + "status(pending, queued, consumed, closed, failed, superseded)를 주면 그 상태만 남긴다. "
        + "limit 기본 50, 최대 200. 항목 꼴은 get_delivery와 같다. "
        + "조율 세션은 open_requests=true만 전달해 모든 열린 요청의 본문과 카드 번호를 읽을 수 있다.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        target_session_id: z.string().min(1).optional(),
        source_session_id: z.string().min(1).optional(),
        status: z.string().min(1).optional(),
        open_requests: z.boolean().optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
    },
  },
} as const satisfies Record<string, McpToolDefinition>;
