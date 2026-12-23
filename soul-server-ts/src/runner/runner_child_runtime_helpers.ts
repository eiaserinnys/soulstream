import { writeFile } from "node:fs/promises";

import type { AttachmentDescriptor } from "@soulstream/wire-schema/attachments";

import {
  buildEventOutboxAppendInput,
} from "../db/event_persistence.js";
import type { EventArchiveContent } from "../db/event_payload_truncation.js";
import type { SSEEventPayload } from "../engine/protocol.js";
import type { EventOutboxSessionEffect } from "../upstream/event_outbox.js";
import { engineEventFrame, type RunnerEventFrame } from "./frame_protocol.js";

export function runnerLivenessIntervalMs(leaseTimeoutMs: number): number {
  if (!Number.isSafeInteger(leaseTimeoutMs) || leaseTimeoutMs <= 0) {
    throw new Error("runner lease timeout must be a positive integer");
  }
  return Math.max(1, Math.min(30_000, Math.floor(leaseTimeoutMs / 3)));
}

export function runnerToolLeaseTransition(event: SSEEventPayload):
  | { kind: "start" | "finish"; toolUseId: string }
  | null {
  const type = (event as { type?: unknown }).type;
  if (type !== "tool_start" && type !== "tool_result") return null;
  const toolUseId = (event as { tool_use_id?: unknown }).tool_use_id;
  if (typeof toolUseId !== "string" || toolUseId.length === 0) return null;
  return { kind: type === "tool_start" ? "start" : "finish", toolUseId };
}

export function takePreBootstrapErrorFrames<
  T extends { frames: RunnerEventFrame[]; bytes: number },
>(buffer: T): RunnerEventFrame[] {
  const errorFrames: RunnerEventFrame[] = [];
  const remaining: RunnerEventFrame[] = [];
  for (const frame of buffer.frames) {
    if (frame.kind === "engine_event" && frame.payload.type === "error") {
      errorFrames.push({
        ...frame,
        metadata: { ...(frame.metadata ?? {}), unpersistedPreBootstrap: true },
      });
    } else {
      remaining.push(frame);
    }
  }
  if (errorFrames.length > 0) {
    buffer.frames = remaining;
    buffer.bytes = remaining.reduce(
      (total, frame) => total + Buffer.byteLength(JSON.stringify(frame), "utf8"),
      0,
    );
  }
  return errorFrames;
}

export interface RunnerEventArchiveInput {
  eventType: string;
  content: EventArchiveContent;
}

export type RunnerEventArchive = (
  input: RunnerEventArchiveInput,
) => Promise<AttachmentDescriptor | null>;

export async function buildDurableRunnerEvent(
  sessionId: string,
  event: SSEEventPayload,
  effect?: EventOutboxSessionEffect,
  metadata?: unknown,
  archiveEvent?: RunnerEventArchive,
): Promise<{
  appendInput: ReturnType<typeof buildEventOutboxAppendInput>["appendInput"];
  frame: ReturnType<typeof engineEventFrame>;
}> {
  const { appendInput, archive } = buildEventOutboxAppendInput(
    sessionId,
    event,
    effect,
  );
  if (archive && archiveEvent) {
    let descriptor: AttachmentDescriptor | null = null;
    try {
      descriptor = await archiveEvent({
        eventType: (event as { type: string }).type,
        content: archive,
      });
    } catch {
      descriptor = null;
    }
    const payload = appendInput.payload as Record<string, unknown>;
    const truncation = payload.truncation;
    if (typeof truncation === "object" && truncation !== null) {
      (truncation as Record<string, unknown>).attachment = descriptor;
      if (descriptor) {
        const attachmentIds = Array.isArray(payload.attachment_ids)
          ? payload.attachment_ids as string[]
          : [];
        payload.attachment_ids = [...attachmentIds, descriptor.attachment_id];
      }
    }
  }
  return {
    appendInput,
    frame: engineEventFrame(appendInput.payload, metadata),
  };
}

export function sessionIdEffect(
  event: SSEEventPayload,
): EventOutboxSessionEffect | undefined {
  if ((event as { type?: unknown }).type !== "session") return undefined;
  const sessionId = (event as { session_id?: unknown }).session_id;
  return typeof sessionId === "string" && sessionId.length > 0
    ? { kind: "set_backend_session_id", backend_session_id: sessionId }
    : undefined;
}

export function backendSessionRotationEffect(
  expectedBackendSessionId: string,
  backendSessionId: string,
): EventOutboxSessionEffect {
  return {
    kind: "rotate_backend_session_id",
    expected_backend_session_id: expectedBackendSessionId,
    backend_session_id: backendSessionId,
  };
}

export async function setRunnerOomScore(
  platform: NodeJS.Platform = process.platform,
  path = "/proc/self/oom_score_adj",
): Promise<void> {
  if (platform !== "linux") return;
  await writeFile(path, "500\n");
}

export function isSqliteFullError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as Error & { code?: unknown }).code;
  return code === "SQLITE_FULL" || /database or disk is full/i.test(error.message);
}
