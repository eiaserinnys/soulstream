import type { ContextPreviewConfig } from "../../src/context/context_preview.js";
import { CommandDispatchError } from "../../src/upstream/command_family.js";
import { ContextPreviewCommands } from "../../src/upstream/context_preview_commands.js";

export type PreviewReply = { ok: boolean; data?: any; error?: { code?: string; message: string } };

/** preview_agent_context 명령을 노드 안에서 그대로 부르는 시험용 창구. */
export function previewCommandApp(config: ContextPreviewConfig) {
  const commands = new ContextPreviewCommands(config);
  async function send(payload: Record<string, unknown>): Promise<PreviewReply> {
    try {
      const reply = await commands.preview({ type: "preview_agent_context", requestId: "req-1", ...payload });
      return { ok: reply.success, data: reply.data };
    } catch (error) {
      if (error instanceof CommandDispatchError) return { ok: false, error: { code: error.code, message: error.message } };
      throw error;
    }
  }
  return {
    send,
    /** 예전 HTTP 응답 꼴(statusCode, json())로 돌려 기존 단언을 그대로 쓴다. */
    async inject(request: { payload?: Record<string, unknown> }) {
      const reply = await send(request.payload ?? {});
      const statusCode = reply.ok ? 200 : reply.error?.code === "CONTEXT_PREVIEW_AGENT_NOT_FOUND" ? 404 : 422;
      return { statusCode, json: () => (reply.ok ? reply.data : { detail: reply.error?.message }) };
    },
  };
}
