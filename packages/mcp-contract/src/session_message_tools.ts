import { z } from "zod";

export const sessionMessageTools = {
  send_message_to_session: {
    name: "send_message_to_session",
    config: {
      description:
        "대상 세션에 메시지 전달. running이면 현재 턴 개입을 먼저 시도하고, 지금 전달할 수 없을 때만 next_turn 큐로 보낸다. 결과의 delivered·reason·consumeWhen을 확인한다. 종료된 세션은 auto-resume. local 실패 시 orch /intervene fallback. 영구 세션(PAS)에 보낼 때는 list_persistent_sessions로 고른 session_id 전체를 쓰고, ID를 짐작해 적지 않는다. 결과의 delivery_id로 get_delivery를 불러 전달 상태를 본다. waiting_for_server가 true이면 서버 복구를 기다리는 중이므로 다시 보내지 않는다.",
      inputSchema: {
        target_session_id: z.string(),
        message: z.string(),
        caller_session_id: z.string().optional(),
      },
    },
    audience: "all",
  },
} as const;
