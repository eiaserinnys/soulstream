import { randomUUID } from "node:crypto";

import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Logger } from "pino";

import type { ClaudeRunOptions } from "./claude_adapter.js";
import type { ClaudeClientEvent } from "./claude_client_event.js";
import { createEventQueue } from "./claude_sdk_event_queue.js";
import { imageOmissionLogger, makeUserMessage } from "./claude_sdk_user_message.js";
import { ClaudeRuntimeFollowupWatchdog } from "./claude_runtime_followup_watchdog.js";
import type { ClaudeSessionRuntime } from "./claude_session_runtime.js";
import {
  type ActiveForeground,
  hashSdkUserMessage,
  normalizePersistentTurnOwner,
} from "./claude_sdk_persistent_session_support.js";
import { ClaudeTurnInactivityWatchdog } from "./claude_turn_inactivity_watchdog.js";
import { ClaudeSdkRateLimitSwitchGate } from "./claude_sdk_rate_limit_switch_gate.js";

type StartPersistentForegroundTurnOptions = {
  options: ClaudeRunOptions;
  signal: AbortSignal;
  activeForeground: ActiveForeground | null;
  runtime: ClaudeSessionRuntime<SDKUserMessage>;
  turnInactivityWatchdog: ClaudeTurnInactivityWatchdog;
  followupWatchdog: ClaudeRuntimeFollowupWatchdog;
  logger: Logger;
  cachedResultForInput(uuid: string): ClaudeClientEvent | undefined;
  setActiveForeground(active: ActiveForeground): void;
};

export function startPersistentForegroundTurn({
  options,
  signal,
  activeForeground,
  runtime,
  turnInactivityWatchdog,
  followupWatchdog,
  logger,
  cachedResultForInput,
  setActiveForeground,
}: StartPersistentForegroundTurnOptions): AsyncIterable<ClaudeClientEvent> {
  if (!options.agentSessionId) {
    throw new Error("Persistent Claude runtime requires agentSessionId");
  }
  if (signal.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new Error("Persistent Claude turn aborted before enqueue");
  }
  if (activeForeground) {
    throw new Error("Persistent Claude runtime already has an active foreground turn");
  }

  const output = createEventQueue<ClaudeClientEvent>();
  const uuid = options.inputUuid ?? randomUUID();
  const message = makeUserMessage(
    options.prompt,
    options.imageAttachmentPaths,
    {
      uuid,
      priority: runtime.snapshot().foregroundPhase === "idle" ? "now" : "next",
    },
    { onImagesOmitted: imageOmissionLogger(logger, "foreground") },
  );
  const origin = normalizePersistentTurnOwner(options.turnOrigin, uuid);
  const admission = runtime.enqueueInput({
    uuid,
    payloadHash: hashSdkUserMessage(message),
    turnOwner: origin,
    message,
  });
  if (admission.payloadMismatch) {
    logger.warn(
      {
        uuid,
        state: admission.state,
        existingPayloadHash: admission.payloadMismatch.existingPayloadHash,
        incomingPayloadHash: admission.payloadMismatch.incomingPayloadHash,
        path: "foreground",
      },
      "Claude input UUID re-sent with a different payload; keeping the first admission",
    );
  }
  if (!admission.enqueued && (
    admission.state === "submitted"
    || admission.state === "merged"
    || admission.state === "settled"
  )) {
    const cachedResult = cachedResultForInput(uuid);
    return immediatePersistentResult(cachedResult);
  }
  runtime.beginForegroundTurn(uuid);
  const active = {
    uuid,
    output,
    interruptResultTimer: null,
    timedOut: false,
    origin,
    rateLimitTerminationState: "none",
    rateLimitSwitchGate: new ClaudeSdkRateLimitSwitchGate(),
  } satisfies ActiveForeground;
  setActiveForeground(active);
  turnInactivityWatchdog.arm(uuid);
  if (origin.kind === "runtime_followup") {
    followupWatchdog.arm(uuid, origin);
  }
  logger.info(
    { uuid, turnOriginKind: origin.kind, turnOriginId: origin.id },
    "Persistent Claude foreground turn started",
  );
  return output;
}

async function* immediatePersistentResult(
  event: ClaudeClientEvent | undefined,
): AsyncIterable<ClaudeClientEvent> {
  if (event) yield event;
}
