import {
  PendingNodeCommandRejectedError,
  PendingNodeCommandTimeoutError,
  type NodeCommandResponse,
} from "../node/pending_commands.js";
import type { CreateSessionNodeCommandPayload } from "../node/registry_types.js";
import type { ModelPresetAvailabilityService } from "../model/model_preset_availability.js";
import type { RecurringSessionLaunchResult } from "../recurring-jobs/types.js";
import { DEFAULT_SESSION_CREATE_RECONCILE_TIMEOUT_MS } from "../node/node_timeouts.js";
import { isUuid } from "../http/uuid.js";
import {
  NodeCommandTransportError,
  type SessionCommandTransportBridge,
} from "./session_command_transport.js";
import type { SessionCommandRouter } from "./session_command_router.js";
import type { AttachmentPathBinding } from "@soulstream/wire-schema/attachments";
import type { AdmittedAttachmentInput } from "../attachments/attachment_input_admission.js";

export type RecurringSessionCreateCoreOptions = {
  readonly router: SessionCommandRouter;
  readonly bridge: SessionCommandTransportBridge;
  readonly modelPresetAvailability?: Pick<ModelPresetAvailabilityService, "requireAvailable" | "chooseUsablePreset">;
  readonly timeoutMs?: number;
  readonly reconcileTimeoutMs?: number;
  readonly admitAttachments?: (
    input: CreateRecurringSessionInput,
  ) => Promise<AdmittedAttachmentInput>;
};

export type CreateRecurringSessionInput = {
  readonly sessionId: string;
  readonly prompt: string;
  readonly nodeId: string;
  readonly agentId: string;
  readonly modelPreset: string | null;
  readonly modelPresetFallbacks?: readonly string[];
  readonly folderId: string;
  readonly callerInfo: Readonly<Record<string, unknown>>;
  readonly cardId?: string;
  readonly callerSessionId?: string;
  readonly notifyCompletion?: boolean;
  readonly attachmentIds?: readonly string[];
  readonly attachmentPaths?: readonly string[];
  readonly attachmentBindings?: readonly AttachmentPathBinding[];
};

export class RecurringSessionCreateError extends Error {
  constructor(
    readonly code: "INVALID_STABLE_SESSION_ID" | "NODE_REJECTED",
    message: string,
    readonly dispatchPhase: "before_send" | "after_send",
    readonly response?: NodeCommandResponse,
  ) {
    super(message);
    this.name = "RecurringSessionCreateError";
  }
}

/**
 * Explicit scheduler-facing create core. It deliberately accepts the run's
 * already persisted v4 ID and never falls through to the HTTP route's random
 * ID or page-anchor special case.
 */
export async function createRecurringSession(
  options: RecurringSessionCreateCoreOptions,
  input: CreateRecurringSessionInput,
): Promise<RecurringSessionLaunchResult> {
  if (!isUuid(input.sessionId, 4)) {
    throw new RecurringSessionCreateError(
      "INVALID_STABLE_SESSION_ID",
      "Recurring run session_id must be a UUID v4.",
      "before_send",
    );
  }
  const hasAttachmentIds = (input.attachmentIds?.length ?? 0) > 0;
  const hasAttachmentPaths = (input.attachmentPaths?.length ?? 0) > 0;
  let admittedAttachments: AdmittedAttachmentInput | undefined = input.attachmentBindings?.length
    ? {
        attachment_ids: [...(input.attachmentIds ?? [])],
        attachment_paths: [...(input.attachmentPaths ?? [])],
        attachment_bindings: [...input.attachmentBindings],
      }
    : undefined;
  if ((hasAttachmentIds || hasAttachmentPaths) && admittedAttachments === undefined) {
    if (options.admitAttachments !== undefined) {
      admittedAttachments = await options.admitAttachments(input);
    } else if (hasAttachmentIds) {
      throw Object.assign(
        new Error("Attachment input is unavailable"),
        { code: "ATTACHMENT_INPUT_UNAVAILABLE", statusCode: 503 },
      );
    }
  }
  let command: CreateSessionNodeCommandPayload = {
    type: "create_session",
    agentSessionId: input.sessionId,
    prompt: input.prompt,
    nodeId: input.nodeId,
    profile: input.agentId,
    ...(input.modelPreset === null ? {} : { model_preset: input.modelPreset }),
    folderId: input.folderId,
    ...((admittedAttachments?.attachment_paths ?? input.attachmentPaths)?.length
      ? { attachment_paths: [...(admittedAttachments?.attachment_paths ?? input.attachmentPaths!)] }
      : {}),
    ...((admittedAttachments?.attachment_ids ?? input.attachmentIds)?.length
      ? { attachment_ids: [...(admittedAttachments?.attachment_ids ?? input.attachmentIds!)] }
      : {}),
    ...((admittedAttachments?.attachment_bindings ?? input.attachmentBindings)?.length
      ? { attachment_bindings: [...(admittedAttachments?.attachment_bindings ?? input.attachmentBindings!)] }
      : {}),
    ...(input.cardId ? {cardId:input.cardId} : {}),
    ...(input.callerSessionId ? {caller_session_id:input.callerSessionId} : {}),
    ...(input.notifyCompletion === undefined ? {} : {notify_completion: input.notifyCompletion}),

    caller_info: { ...input.callerInfo },
  };
  if (input.modelPresetFallbacks?.length && options.modelPresetAvailability) {
    const selection = options.router.selectNodeForCreate({
      nodeId: input.nodeId, profileId: input.agentId,
      ...(input.modelPreset === null ? {} : { modelPresetId: input.modelPreset }),
    });
    if (selection.modelPresetId) {
      const chosen = options.modelPresetAvailability.chooseUsablePreset(selection.node.nodeId, [selection.modelPresetId, ...input.modelPresetFallbacks]);
      command = { ...command, nodeId: selection.node.nodeId, profile: selection.profileId,
        model_preset: chosen, initial_model_preset: selection.modelPresetId,
        model_preset_fallbacks: [...input.modelPresetFallbacks] };
    }
  }
  const routed = options.router.createSession(command, {
    timeoutMs: options.timeoutMs,
    beforeCreateCommand: (selection) => {
      if (selection.modelPresetId && options.modelPresetAvailability) {
        options.modelPresetAvailability.requireAvailable(selection.node.nodeId, selection.modelPresetId);
      }
    },
  });
  try {
    const response = await options.bridge.sendPendingCommand(routed);
    if (isErrorAck(response)) {
      throw new RecurringSessionCreateError(
        "NODE_REJECTED",
        responseMessage(response, "Node rejected create_session."),
        "after_send",
        response,
      );
    }
    if (typeof response.agentSessionId === "string" && response.agentSessionId !== input.sessionId) {
      return await reconcileUncertainCreate(options, input.sessionId, routed.node.nodeId, routed.modelPresetId);
    }
    const observed = await options.router.waitForCreatedSession(
      input.sessionId,
      routed.node.nodeId,
      { timeoutMs: 0 },
    );
    return {
      state: observed ? "running" : "awaiting_session",
      resolvedModelPreset: routed.modelPresetId ?? null,
    };
  } catch (error) {
    if (error instanceof RecurringSessionCreateError) throw error;
    if (isConfirmedNodeRejection(error)) {
      throw new RecurringSessionCreateError(
        "NODE_REJECTED",
        responseMessage(error.response, "Node rejected create_session."),
        "after_send",
        error.response,
      );
    }
    if (isUncertainCreateFailure(error)) {
      return await reconcileUncertainCreate(options, input.sessionId, routed.node.nodeId, routed.modelPresetId);
    }
    throw error;
  }
}

async function reconcileUncertainCreate(
  options: RecurringSessionCreateCoreOptions,
  sessionId: string,
  nodeId: string,
  resolvedModelPreset: string | null | undefined,
): Promise<RecurringSessionLaunchResult> {
  const observed = await reconcileTimeout(options, sessionId, nodeId);
  return {
    state: observed ? "running" : "awaiting_session",
    resolvedModelPreset: resolvedModelPreset ?? null,
  };
}

async function reconcileTimeout(
  options: RecurringSessionCreateCoreOptions,
  sessionId: string,
  nodeId: string,
): Promise<boolean> {
  try {
    return await options.router.waitForCreatedSession(sessionId, nodeId, {
      timeoutMs: options.reconcileTimeoutMs ?? DEFAULT_SESSION_CREATE_RECONCILE_TIMEOUT_MS,
    });
  } catch {
    // The durable recurring reconciler owns follow-up lookup. This narrow
    // timeout recheck cannot turn an uncertain send into another send.
    return false;
  }
}

function isErrorAck(response: NodeCommandResponse): boolean {
  return response.type === "error" || response.status === "error";
}

function isConfirmedNodeRejection(
  error: unknown,
): error is PendingNodeCommandRejectedError & { readonly response: NodeCommandResponse } {
  return error instanceof PendingNodeCommandRejectedError &&
    error.response !== undefined && isErrorAck(error.response);
}

function isUncertainCreateFailure(error: unknown): boolean {
  if (error instanceof PendingNodeCommandTimeoutError) return true;
  if (error instanceof PendingNodeCommandRejectedError) return error.response === undefined;
  return error instanceof NodeCommandTransportError && error.code === "TRANSPORT_SEND_FAILED";
}

function responseMessage(response: NodeCommandResponse, fallback: string): string {
  return typeof response.message === "string" && response.message.trim()
    ? response.message
    : fallback;
}
