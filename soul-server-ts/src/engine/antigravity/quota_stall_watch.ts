import { open, stat } from "node:fs/promises";
import type { Logger } from "pino";
import type { SSEEventPayload } from "../protocol.js";

export const ANTIGRAVITY_QUOTA_STALL_MS = 120_000;
export const ANTIGRAVITY_QUOTA_STALL_POLL_MS = 5_000;

const QUOTA_ERROR_MARKER = "agent executor error";
const SUBAGENT_TOOL_NAME = "invoke_subagent";

export interface AntigravityQuotaStallWatchOptions {
  logPath: string;
  stallMs: number;
  pollIntervalMs: number;
  logger: Pick<Logger, "warn">;
  onStall: (message: string, elapsedMs: number) => void;
}

/**
 * Watches the CLI log for a 429 executor error that is followed by silence.
 * A streamGenerateContent response line clears the 429 state.
 */
export class AntigravityQuotaStallWatch {
  private offset = 0;
  private remainder: Buffer = Buffer.alloc(0);
  private quotaMessage: string | undefined;
  private lastProgressAt = Date.now();
  private readonly openTools = new Map<string, string>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private pending: Promise<void> | undefined;
  private stopped = false;
  private fired = false;

  constructor(private readonly options: AntigravityQuotaStallWatchOptions) {}

  start(): void {
    if (this.timer !== undefined || this.stopped) return;
    this.timer = setInterval(() => {
      if (this.pending !== undefined) return;
      this.pending = this.poll()
        .catch((error: unknown) => {
          this.options.logger.warn({ err: error }, "Antigravity quota stall watch failed");
        })
        .finally(() => { this.pending = undefined; });
    }, this.options.pollIntervalMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    await this.pending;
  }

  recordStdoutEvent(): void {
    this.lastProgressAt = Date.now();
  }

  recordEvent(event: SSEEventPayload): void {
    if (event.type === "tool_start" && event.tool_use_id !== undefined) {
      this.openTools.set(event.tool_use_id, event.tool_name);
    } else if (event.type === "tool_result" && event.tool_use_id !== undefined) {
      this.openTools.delete(event.tool_use_id);
    }
  }

  private async poll(): Promise<void> {
    if (this.stopped || this.fired) return;
    await this.readNewLines();
    if (this.stopped || this.fired || this.quotaMessage === undefined) return;
    if (this.hasBlockingTool()) return;
    const elapsedMs = Date.now() - this.lastProgressAt;
    if (elapsedMs < this.options.stallMs) return;
    this.fired = true;
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    this.options.onStall(this.quotaMessage, elapsedMs);
  }

  private hasBlockingTool(): boolean {
    for (const toolName of this.openTools.values()) {
      if (toolName !== SUBAGENT_TOOL_NAME) return true;
    }
    return false;
  }

  private async readNewLines(): Promise<void> {
    let size: number;
    try {
      size = (await stat(this.options.logPath)).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    if (size < this.offset) {
      this.offset = 0;
      this.remainder = Buffer.alloc(0);
    }
    if (size === this.offset) return;
    const length = size - this.offset;
    const chunk = Buffer.alloc(length);
    let bytesRead = 0;
    try {
      const handle = await open(this.options.logPath, "r");
      try {
        while (bytesRead < length) {
          const result = await handle.read(chunk, bytesRead, length - bytesRead, this.offset + bytesRead);
          if (result.bytesRead === 0) break;
          bytesRead += result.bytesRead;
        }
      } finally {
        await handle.close();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    this.offset += bytesRead;
    const data = chunk.subarray(0, bytesRead);
    const pending = this.remainder.length > 0 ? Buffer.concat([this.remainder, data]) : data;
    let lineStart = 0;
    for (let index = 0; index < pending.length; index += 1) {
      if (pending[index] !== 0x0a) continue;
      this.consumeLine(pending.subarray(lineStart, index).toString("utf8"));
      lineStart = index + 1;
    }
    this.remainder = Buffer.from(pending.subarray(lineStart));
  }

  private consumeLine(line: string): void {
    if (line.includes("streamGenerateContent") && line.includes("ResponseID:")) {
      this.quotaMessage = undefined;
      return;
    }
    if (line.includes(QUOTA_ERROR_MARKER) && line.includes("429")) {
      const markerIndex = line.indexOf(QUOTA_ERROR_MARKER);
      const message = line.slice(markerIndex + QUOTA_ERROR_MARKER.length).replace(/^:\s*/, "").trim();
      this.quotaMessage = message || line.trim();
      this.lastProgressAt = Date.now();
    }
  }
}
