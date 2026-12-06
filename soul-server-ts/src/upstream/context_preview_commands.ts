import {
  buildContextPreview,
  ContextPreviewError,
  type ContextPreviewConfig,
} from "../context/context_preview.js";
import { CommandDispatchError, type CommandLike } from "./command_family.js";

export class ContextPreviewCommands {
  constructor(private readonly config: ContextPreviewConfig | undefined) {}

  async preview(cmd: CommandLike) {
    if (!this.config) throw new CommandDispatchError("Context preview unavailable", "CONTEXT_PREVIEW_UNAVAILABLE");
    const { type: _type, requestId, request_id: _legacyRequestId, ...body } = cmd;
    try {
      const data = await buildContextPreview(this.config, body);
      return { type: "preview_agent_context", requestId, success: true, data };
    } catch (error) {
      if (error instanceof ContextPreviewError) throw new CommandDispatchError(error.message, error.code);
      throw error;
    }
  }
}
