import type { RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getParseErrorMessage, normalizeObjectSchema, safeParseAsync } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import type { CallToolResult } from "@soulstream/mcp-contract";
import { isRecord } from "@soulstream/wire-schema/json-record";

import { classifyCompletionDeliveryAck, classifyCompletionDeliveryResult } from "../../task/completion_delivery_verdict.js";
import type { SendMessageToSessionResult } from "../../task/session_message_sender.js";
import type { StepError, StepOutcome } from "./tool_sequence_result.js";

export type RegisteredToolTable = ReadonlyMap<string, RegisteredTool>;

export interface StepLimit {
  remainingMs: number;
  extra: { signal: AbortSignal };
}

export function acceptsArgument(tools: RegisteredToolTable, name: string, argument: string): boolean {
  const schema = tools.get(name)?.inputSchema as { shape?: Record<string, unknown> } | undefined;
  return schema?.shape !== undefined && Object.hasOwn(schema.shape, argument);
}

export async function callRegisteredTool(
  tools: RegisteredToolTable,
  name: string,
  args: Record<string, unknown>,
  limit: StepLimit,
  options: { requiresVersionCheck?: boolean } = {},
): Promise<StepOutcome> {
  const tool = tools.get(name);
  if (!tool) return rejectedLikeSdk(`Tool ${name} not found`);
  if (!tool.enabled) return rejectedLikeSdk(`Tool ${name} disabled`);
  const schema = (normalizeObjectSchema(tool.inputSchema) ?? tool.inputSchema)!;
  const parsed = await safeParseAsync(schema, args);
  if (!parsed.success) {
    return rejectedLikeSdk(`Input validation error: Invalid arguments for tool ${name}: ${getParseErrorMessage(parsed.error)}`);
  }
  if (options.requiresVersionCheck && (parsed.data as Record<string, unknown>).expected_version === undefined) {
    return failed({ code: "CARD_CAS_UNSUPPORTED", message: `${name}가 expected_version을 받지 않아 돌리지 않았습니다` });
  }
  const handler = tool.handler as (input: unknown, extra: unknown) => Promise<CallToolResult>;
  return await withinLimit(limit, async () => classifyToolResult(name, await handler(parsed.data, limit.extra)));
}

async function withinLimit(limit: StepLimit, work: () => Promise<StepOutcome>): Promise<StepOutcome> {
  const { signal } = limit.extra;
  let expired = false;
  let stop!: (outcome: StepOutcome) => void;
  const stopped = new Promise<StepOutcome>((resolve) => { stop = resolve; });
  const interrupted = (code: string, message: string) => ({ status: "unknown" as const, error: { code, message } });
  const cancel = () => stop(interrupted("SEQUENCE_CANCELLED", "단계 실행 중에 호출이 취소되었습니다"));
  const timer = setTimeout(() => {
    expired = true;
    stop(interrupted("SEQUENCE_DEADLINE", "단계가 묶음 시간 한도 안에 끝나지 않았습니다"));
  }, limit.remainingMs);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const outcome = await Promise.race([work(), stopped]);
    if (outcome.status === "failed" && (expired || signal.aborted)) return { ...outcome, status: "unknown" };
    return outcome;
  } catch (error) {
    return interrupted("SEQUENCE_STEP_THREW", error instanceof Error ? error.message : String(error));
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

function classifyToolResult(name: string, result: CallToolResult): StepOutcome {
  const output = toolOutput(result);
  if (result.isError) return failed(toolError(result, output));
  if (name === "send_message_to_session") return classifySentMessage(output as SendMessageToSessionResult);
  return { status: "ok", output };
}

function classifySentMessage(sent: SendMessageToSessionResult): StepOutcome {
  if (!sent.ok) {
    const message = [sent.error, sent.fallback_error].filter(Boolean).join(" / ");
    return { status: "failed", output: sent, error: { code: "SESSION_MESSAGE_REFUSED", message } };
  }
  const { detail } = sent;
  if ("waiting_for_server" in detail) return { status: "ok", output: sent };
  const verdict = "relayed" in detail
    ? classifyCompletionDeliveryAck({
        outcome: detail.outcome,
        delivered: detail.delivered,
        reason: detail.reason,
        queuePosition: detail.queue_position,
        consumeWhen: detail.consume_when,
      })
    : classifyCompletionDeliveryResult(detail);
  if (verdict.kind === "accepted") return { status: "ok", output: sent };
  return {
    status: verdict.kind === "unknown" ? "unknown" : "failed",
    output: sent,
    error: {
      code: verdict.kind === "unknown" ? "SESSION_MESSAGE_VERDICT_UNKNOWN" : "SESSION_MESSAGE_NOT_ACCEPTED",
      message: verdict.kind === "settled" ? verdict.disposition : verdict.reason,
    },
  };
}

function toolOutput(result: CallToolResult): unknown {
  if (result.structuredContent !== undefined) return result.structuredContent;
  const text = firstText(result);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function toolError(result: CallToolResult, output: unknown): StepError {
  const record = isRecord(output) ? output : {};
  const nested = isRecord(record.error) ? record.error : record;
  const message = typeof record.error === "string"
    ? record.error
    : typeof nested.message === "string" ? nested.message : firstText(result);
  return {
    message,
    ...(typeof nested.code === "string" ? { code: nested.code } : {}),
    ...(nested.details !== undefined ? { details: nested.details } : {}),
  };
}

function firstText(result: CallToolResult): string {
  const part = result.content.find((entry) => entry.type === "text");
  return part?.type === "text" ? part.text : "";
}

function rejectedLikeSdk(message: string): StepOutcome {
  return failed({ message: new McpError(ErrorCode.InvalidParams, message).message });
}

function failed(error: StepError): StepOutcome {
  return { status: "failed", error };
}
