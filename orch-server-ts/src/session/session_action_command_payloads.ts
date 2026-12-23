import type { RequestResponseNodeCommandPayload } from "../node/pending_commands.js";
import type { ControlCommandType } from "@soulstream/wire-schema";
import type { AttachmentPathBinding } from "@soulstream/wire-schema/attachments";
import { isDeliveryIntent, type DeliveryMetadataWireFields } from "@soulstream/wire-schema/session-delivery";
import { isRecord } from "@soulstream/wire-schema/json-record";
import { parseObjectBody, type JsonObject } from "../http/route_validation.js";

export type SessionParams = {
  session_id: string;
};

export type ApprovalParams = SessionParams & {
  approval_id: string;
};

export type ExistingSessionActionPayload<TType extends ControlCommandType> =
  RequestResponseNodeCommandPayload<TType> & {
    agentSessionId: string;
  };

export type InlineAttachmentUpload = {
  name: string;
  mime: string;
  data_base64: string;
};

export type InterveneNodeCommandPayload =
  ExistingSessionActionPayload<"intervene"> & DeliveryMetadataWireFields & {
    text: string;
    user: string;
    attachment_paths?: string[];
    attachment_ids?: string[];
    attachment_bindings?: AttachmentPathBinding[];
    inline_attachments?: InlineAttachmentUpload[];
    extra_context_items?: JsonObject[];
    caller_info?: JsonObject;
    _conversation_text?: string;
    /** HTTP 응답 시점만 정한다. 노드 명령에는 싣지 않는다. */
    ack_mode?: "durable";
  };

export type InterruptNodeCommandPayload =
  ExistingSessionActionPayload<"interrupt_session"> & { reason?: string };

export type AcknowledgeSessionReviewNodeCommandPayload =
  ExistingSessionActionPayload<"acknowledge_session_review">;

export type ToolApprovalNodeCommandPayload =
  ExistingSessionActionPayload<"approve_tool" | "reject_tool"> & {
    approvalId: string;
    message?: string;
    alwaysApprove?: boolean;
    alwaysReject?: boolean;
  };

export type RealtimeCreateCallNodeCommandPayload =
  ExistingSessionActionPayload<"realtime_create_call"> & {
    offerSdp: string;
    model?: string;
    voice?: string;
    instructions?: string;
  };

export type RealtimeEventNodeCommandPayload =
  ExistingSessionActionPayload<"realtime_event"> & {
    event: JsonObject;
    callId?: string;
  };

export type RealtimeResolveToolApprovalNodeCommandPayload =
  ExistingSessionActionPayload<"realtime_resolve_tool_approval"> & {
    approvalId: string;
    decision: "approved" | "rejected";
    message?: string;
    source?: "tap" | "voice";
    callId?: string;
  };

export type ParseResult<TValue> =
  | { ok: true; value: TValue }
  | { ok: false; message: string };

export function intervenePayload(
  agentSessionId: string,
  body: JsonObject,
): ParseResult<InterveneNodeCommandPayload> {
  const inlineAttachments = parseInlineAttachments(body);
  if (!inlineAttachments.ok) return inlineAttachments;
  const hasInlineAttachments = (inlineAttachments.value?.length ?? 0) > 0;
  if (typeof body.text !== "string" && !(body.text === undefined && hasInlineAttachments)) {
    return { ok: false, message: "text is required" };
  }
  const text = typeof body.text === "string" ? body.text : "";
  const user = optionalString(body.user) ?? "";
  const attachmentPaths = parseAttachmentPaths(body);
  if (!attachmentPaths.ok) return attachmentPaths;
  const attachmentIds = parseAttachmentIds(body);
  if (!attachmentIds.ok) return attachmentIds;
  const contextItems = optionalObjectArrayAlias(body, [
    "context_items",
    "contextItems",
  ]);
  if (!contextItems.ok) return contextItems;
  const callerInfo = optionalObject(body.caller_info, "caller_info");
  if (!callerInfo.ok) return callerInfo;
  const conversationText = optionalStringField(body, ["_conversation_text"]);
  if (!conversationText.ok) return conversationText;
  const deliveryMetadata = parseDeliveryMetadata(body);
  if (!deliveryMetadata.ok) return deliveryMetadata;
  const ackMode = optionalStringField(body, ["ack_mode", "ackMode"]);
  if (!ackMode.ok) return ackMode;
  if (ackMode.value !== undefined && ackMode.value !== "durable") {
    return { ok: false, message: "ack_mode must be durable" };
  }

  const payload: InterveneNodeCommandPayload = {
    type: "intervene",
    agentSessionId,
    text,
    user,
    ...deliveryMetadata.value,
  };
  if (attachmentPaths.value !== undefined && attachmentPaths.value.length > 0) {
    payload.attachment_paths = attachmentPaths.value;
  }
  if (attachmentIds.value !== undefined && attachmentIds.value.length > 0) {
    payload.attachment_ids = attachmentIds.value;
  }
  if (inlineAttachments.value !== undefined && inlineAttachments.value.length > 0) {
    payload.inline_attachments = inlineAttachments.value;
  }
  if (contextItems.value !== undefined && contextItems.value.length > 0) {
    payload.extra_context_items = contextItems.value;
  }
  if (callerInfo.value !== undefined) {
    payload.caller_info = callerInfo.value;
  }
  if (conversationText.value !== undefined) {
    payload._conversation_text = conversationText.value;
  }
  if (ackMode.value !== undefined) {
    payload.ack_mode = ackMode.value;
  }
  return { ok: true, value: payload };
}

function parseDeliveryMetadata(
  body: JsonObject,
): ParseResult<DeliveryMetadataWireFields> {
  const deliveryId = optionalStringField(body, ["delivery_id", "deliveryId"]);
  if (!deliveryId.ok) return deliveryId;
  const intentRaw = optionalStringField(body, ["delivery_intent", "deliveryIntent"]);
  if (!intentRaw.ok) return intentRaw;
  if (
    intentRaw.value !== undefined
    && !isDeliveryIntent(intentRaw.value)
  ) {
    return { ok: false, message: "delivery_intent is invalid" };
  }

  const fields = [
    ["source", "source"],
    ["completion_id", "completionId"],
    ["relation_key", "relationKey"],
    ["producer_terminal_revision", "producerTerminalRevision"],
    ["parent_delivery_id", "parentDeliveryId"],
    ["caller_turn_id", "callerTurnId"],
    ["created_at", "createdAt"],
    ["delivery_attempt_token", "deliveryAttemptToken"],
    ["rate_limit_type", "rateLimitType"],
    ["resets_at", "resetsAt"],
  ] as const;
  const value: DeliveryMetadataWireFields = {};
  if (deliveryId.value !== undefined) value.delivery_id = deliveryId.value;
  if (intentRaw.value !== undefined) value.delivery_intent = intentRaw.value;
  for (const [wireKey, alias] of fields) {
    const parsed = optionalStringField(body, [wireKey, alias]);
    if (!parsed.ok) return parsed;
    if (parsed.value !== undefined) value[wireKey] = parsed.value;
  }
  const preDispatched = optionalBoolean(body.delivery_pre_dispatched, "delivery_pre_dispatched");
  if (!preDispatched.ok) return preDispatched;
  if (preDispatched.value !== undefined) value.delivery_pre_dispatched = preDispatched.value;
  const payloadHash = optionalStringField(body, ["delivery_payload_hash"]);
  if (!payloadHash.ok) return payloadHash;
  if (payloadHash.value !== undefined) value.delivery_payload_hash = payloadHash.value;
  const attemptCount = body.delivery_attempt_count;
  if (attemptCount !== undefined) {
    if (typeof attemptCount !== "number" || !Number.isInteger(attemptCount) || attemptCount < 0) {
      return { ok: false, message: "delivery_attempt_count must be a non-negative integer" };
    }
    value.delivery_attempt_count = attemptCount;
  }
  return { ok: true, value };
}

function optionalStringField(
  body: JsonObject,
  aliases: readonly string[],
): ParseResult<string | undefined> {
  const [field, value] = firstAliasValue(body, aliases);
  if (value === undefined || value === null) return { ok: true, value: undefined };
  return typeof value === "string"
    ? { ok: true, value }
    : { ok: false, message: `${field} must be a string` };
}

export function toolApprovalPayload(
  params: ApprovalParams,
  body: unknown,
  type: "approve_tool" | "reject_tool",
): ParseResult<ToolApprovalNodeCommandPayload> {
  const parsedBody = parseObjectBody(body, { allowEmpty: true });
  if (!parsedBody.ok) return parsedBody;
  const payload: ToolApprovalNodeCommandPayload = {
    type,
    agentSessionId: params.session_id,
    approvalId: params.approval_id,
  };
  const message = optionalString(parsedBody.value.message);
  if (message !== undefined) payload.message = message;
  if (type === "approve_tool") {
    const alwaysApprove = optionalBoolean(parsedBody.value.alwaysApprove, "alwaysApprove");
    if (!alwaysApprove.ok) return alwaysApprove;
    if (alwaysApprove.value !== undefined) payload.alwaysApprove = alwaysApprove.value;
  } else {
    const alwaysReject = optionalBoolean(parsedBody.value.alwaysReject, "alwaysReject");
    if (!alwaysReject.ok) return alwaysReject;
    if (alwaysReject.value !== undefined) payload.alwaysReject = alwaysReject.value;
  }
  return { ok: true, value: payload };
}

export function realtimeCreateCallPayload(
  agentSessionId: string,
  body: JsonObject,
): ParseResult<RealtimeCreateCallNodeCommandPayload> {
  const offerSdp = optionalString(body.offerSdp) ?? optionalString(body.offer_sdp);
  if (offerSdp === undefined) {
    return { ok: false, message: "offerSdp is required" };
  }

  const payload: RealtimeCreateCallNodeCommandPayload = {
    type: "realtime_create_call",
    agentSessionId,
    offerSdp,
  };
  const model = optionalString(body.model);
  const voice = optionalString(body.voice);
  const instructions = optionalString(body.instructions);
  if (model !== undefined) payload.model = model;
  if (voice !== undefined) payload.voice = voice;
  if (instructions !== undefined) payload.instructions = instructions;
  return { ok: true, value: payload };
}

export function realtimeEventPayload(
  agentSessionId: string,
  body: JsonObject,
): ParseResult<RealtimeEventNodeCommandPayload> {
  const event = optionalObject(body.event, "event");
  if (!event.ok) return event;
  if (event.value === undefined) {
    return { ok: false, message: "event is required" };
  }

  const payload: RealtimeEventNodeCommandPayload = {
    type: "realtime_event",
    agentSessionId,
    event: event.value,
  };
  const callId = optionalString(body.callId);
  if (callId !== undefined) payload.callId = callId;
  return { ok: true, value: payload };
}

export function realtimeResolveToolApprovalPayload(
  params: ApprovalParams,
  body: JsonObject,
): ParseResult<RealtimeResolveToolApprovalNodeCommandPayload> {
  if (body.decision !== "approved" && body.decision !== "rejected") {
    return { ok: false, message: "decision must be approved or rejected" };
  }

  const payload: RealtimeResolveToolApprovalNodeCommandPayload = {
    type: "realtime_resolve_tool_approval",
    agentSessionId: params.session_id,
    approvalId: params.approval_id,
    decision: body.decision,
  };
  const message = optionalString(body.message);
  const source = optionalRealtimeSource(body.source);
  const callId = optionalString(body.callId);
  if (!source.ok) return source;
  if (message !== undefined) payload.message = message;
  if (source.value !== undefined) payload.source = source.value;
  if (callId !== undefined) payload.callId = callId;
  return { ok: true, value: payload };
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function optionalBoolean(
  value: unknown,
  field: string,
): ParseResult<boolean | undefined> {
  if (value === undefined) return { ok: true, value: undefined };
  return typeof value === "boolean"
    ? { ok: true, value }
    : { ok: false, message: `${field} must be a boolean` };
}

function optionalRealtimeSource(
  value: unknown,
): ParseResult<"tap" | "voice" | undefined> {
  if (value === undefined) return { ok: true, value: undefined };
  return value === "tap" || value === "voice"
    ? { ok: true, value }
    : { ok: false, message: "source must be tap or voice" };
}

function optionalObject(
  value: unknown,
  field: string,
): ParseResult<JsonObject | undefined> {
  if (value === undefined || value === null) {
    return { ok: true, value: undefined };
  }
  return isRecord(value)
    ? { ok: true, value }
    : { ok: false, message: `${field} must be a JSON object` };
}

export function parseAttachmentPaths(body: JsonObject) {
  return optionalStringArrayAlias(body, ["attachmentPaths", "attachment_paths"]);
}

const INLINE_ATTACHMENT_MAX_COUNT = 10;
const INLINE_ATTACHMENT_MAX_FILE_BYTES = 20 * 1024 * 1024;
const INLINE_ATTACHMENT_MAX_TOTAL_BYTES = 30 * 1024 * 1024;

/**
 * Reads inline base64 attachments. Absent means no inline upload; an empty list is
 * still absent for message validation purposes.
 */
export function parseInlineAttachments(
  body: JsonObject,
): ParseResult<InlineAttachmentUpload[] | undefined> {
  const value = body.attachments;
  if (value === undefined) return { ok: true, value: undefined };
  if (!Array.isArray(value) || value.length > INLINE_ATTACHMENT_MAX_COUNT) {
    return { ok: false, message: "attachments must be an array of at most 10 items" };
  }

  const uploads: InlineAttachmentUpload[] = [];
  let totalBytes = 0;
  for (const item of value) {
    if (!isRecord(item)) {
      return { ok: false, message: "each attachment must be a JSON object" };
    }
    const name = item.name;
    if (typeof name !== "string" || name.trim().length === 0) {
      return { ok: false, message: "attachment name must be a non-empty string" };
    }
    const mime = item.mime;
    if (typeof mime !== "string") {
      return { ok: false, message: "attachment mime must be a string" };
    }
    const dataBase64 = item.data_base64;
    if (typeof dataBase64 !== "string") {
      return { ok: false, message: "attachment data_base64 must be valid base64" };
    }
    const byteSize = base64ByteSize(dataBase64);
    if (byteSize === null) {
      return { ok: false, message: "attachment data_base64 must be valid base64" };
    }
    if (byteSize > INLINE_ATTACHMENT_MAX_FILE_BYTES) {
      return { ok: false, message: "attachment exceeds the 20 MB file limit" };
    }
    totalBytes += byteSize;
    if (totalBytes > INLINE_ATTACHMENT_MAX_TOTAL_BYTES) {
      return { ok: false, message: "attachments exceed the 30 MB total limit" };
    }
    uploads.push({ name, mime, data_base64: dataBase64 });
  }
  return { ok: true, value: uploads };
}

function base64ByteSize(value: string): number | null {
  if (value.length === 0 || value.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

/**
 * Reads attachmentIds and attachment_ids; when both are present they must agree.
 * Bindings are server-made, so a request body that carries them is rejected.
 */
export function parseAttachmentIds(body: JsonObject): ParseResult<string[] | undefined> {
  if (body.attachment_bindings !== undefined || body.attachmentBindings !== undefined) {
    return { ok: false, message: "attachment_bindings is not accepted in requests" };
  }
  const lists: string[][] = [];
  for (const field of ["attachmentIds", "attachment_ids"]) {
    const value = body[field];
    if (value === undefined) continue;
    if (!Array.isArray(value) || value.some((id) => typeof id !== "string" || id.length === 0)) {
      return { ok: false, message: `${field} must be an array of non-empty strings` };
    }
    lists.push([...new Set<string>(value)]);
  }
  const [first, second] = lists;
  if (second !== undefined && (first!.length !== second.length || first!.some((id, i) => id !== second[i]))) {
    return { ok: false, message: "attachmentIds and attachment_ids must match" };
  }
  return { ok: true, value: first };
}

function optionalStringArrayAlias(
  body: JsonObject,
  aliases: readonly string[],
): ParseResult<string[] | undefined> {
  const [field, value] = firstAliasValue(body, aliases);
  if (value === undefined) return { ok: true, value: undefined };
  return Array.isArray(value) && value.every((item) => typeof item === "string")
    ? { ok: true, value }
    : { ok: false, message: `${field} must be an array of strings` };
}

function optionalObjectArrayAlias(
  body: JsonObject,
  aliases: readonly string[],
): ParseResult<JsonObject[] | undefined> {
  const [field, value] = firstAliasValue(body, aliases);
  if (value === undefined) return { ok: true, value: undefined };
  return Array.isArray(value) && value.every(isRecord)
    ? { ok: true, value }
    : { ok: false, message: `${field} must be an array of JSON objects` };
}

export function firstAliasValue(
  body: JsonObject,
  aliases: readonly string[],
): [string, unknown] {
  for (const alias of aliases) {
    if (alias in body) return [alias, body[alias]];
  }
  return [aliases[0] ?? "field", undefined];
}
