import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  createSseStream,
  setSseHeaders,
  type SseStreamPush,
} from "../sse/sse_stream.js";
import { nonEmptyStringOrNull } from "../http/input_helpers.js";
import { queryValue, sendCodedError } from "../http/route_validation.js";
import type { SessionParams } from "./session_action_command_payloads.js";
import {
  SessionHistoryReadService,
  type SessionHistoryProvider,
  type SessionTimelineWindow,
} from "./session_history_service.js";
import {
  buildSessionHistoryInitialState,
  type SessionHistoryInitialState,
  type SessionHistorySseFrame,
} from "./session_history_initial_state.js";
import {
  parseTimelineDebugKindsQuery,
  parseTimelineEventTypesQuery,
} from "./session_history_query.js";
import {
  SessionResourceAccessError,
  type SessionResourceAccessProvider,
} from "./session_resource_access.js";
import { registerSessionTurnSummaryRoute } from
  "./session_turn_summary_routes.js";
import { registerSessionConversationContextRoute } from
  "./session_conversation_context_routes.js";
import type { RuntimeLiveTextSnapshot } from
  "../runtime/session_event_hub.js";
import type { SessionHistoryResetReason } from
  "@soulstream/wire-schema/session-feed-contract";
import { registerSessionConversationRoute } from "./session_conversation_routes.js";
import { isRecord } from "@soulstream/wire-schema/json-record";
import type { ThawService } from "../archive/thaw_service.js";

export type SessionHistoryRouteOptions = {
  personalMatches?: import("../persistent-context/personal_matches.js").PersonalMatches;
  person?: (request: FastifyRequest) => Promise<{id:string} | null>;
  provider: SessionHistoryProvider;
  accessProvider?: SessionResourceAccessProvider;
  liveEvents?: SessionHistoryLiveEventSource;
  keepaliveMs?: number;
  closeAfterHistorySync?: boolean;
  foregroundObservers?: SessionHistoryForegroundObservers;
  archiveThaw?: {
    service: ThawService;
    userKey: (request: FastifyRequest) => string | Promise<string>;
    waitMs?: number;
  };
};

export type SessionHistoryLiveEventSource = {
  subscribe: (
    sessionId: string,
    listener: (envelope: Record<string, unknown>) => void,
  ) => (() => void) | undefined;
  snapshotLiveText?: (sessionId: string) => RuntimeLiveTextSnapshot;
};

export type SessionHistoryForegroundObservers = {
  observe: (sessionId: string) => () => void;
};

export const sessionHistoryRouteAuthRequirements = {
  "GET /api/sessions/:session_id/events/viewport": true,
  "GET /api/sessions/:session_id/events/:event_id": true,
  "GET /api/sessions/:session_id/messages": true,
  "GET /api/sessions/:session_id/delivery-failures": true,
  "GET /api/sessions/:session_id/conversation-context": true,
  "GET /api/sessions/:session_id/timeline": true,
  "GET /api/sessions/:session_id/timeline/:timeline_id/trace": true,
  "GET /api/sessions/:session_id/story": true,
  "GET /api/sessions/:session_id/turn-summaries": true,
  "GET /api/sessions/:session_id/events": true,
} as const;

type TimelineTraceParams = SessionParams & {
  timeline_id: string;
};

type SessionEventParams = SessionParams & {
  event_id: string;
};

type QueryParseResult<TValue> =
  | { ok: true; value: TValue }
  | QueryParseError;

type QueryParseError = { ok: false; field: string; message: string };

const DEFAULT_LIMIT = 50;
const MIN_LIMIT = 1;
const MAX_LIMIT = 200;
const MAX_VIEWPORT_ROWS = 500;
const DEFAULT_KEEPALIVE_MS = 30_000;

export function registerSessionHistoryRoutes(
  app: FastifyInstance,
  options: SessionHistoryRouteOptions,
): void {
  const service = new SessionHistoryReadService({ provider: options.provider });
  if (options.provider.readConversation) registerSessionConversationRoute(app, {
    read: options.provider.readConversation.bind(options.provider),
    ensureAccess: (request, reply) => ensureSessionAccess(options, request, reply),
  });
  registerSessionTurnSummaryRoute(app, {
    read: (sessionId, query) => service.readTurnSummaries(sessionId, query),
    ensureAccess: (request, reply) =>
      ensureSessionAccess(options, request, reply),
  });
  registerSessionConversationContextRoute(app, {
    read: (sessionId, query) =>
      service.readConversationContext(sessionId, query),
    ensureAccess: (request, reply) =>
      ensureSessionAccess(options, request, reply),
  });

  app.get("/api/sessions/:session_id/events/viewport", async (request, reply) => {
    const yMin = requiredPositiveIntegerQuery(request.query, "y_min");
    if (!yMin.ok) return sendInvalidQuery(reply, yMin);
    const yMax = requiredPositiveIntegerQuery(request.query, "y_max");
    if (!yMax.ok) return sendInvalidQuery(reply, yMax);
    if (yMax.value - yMin.value + 1 > MAX_VIEWPORT_ROWS) {
      return sendInvalidQuery(reply, { ok: false, field: "y_max", message: `Invalid viewport range: at most ${MAX_VIEWPORT_ROWS} rows` });
    }

    if ((await prepareArchiveRead(options, request, reply)) === "blocked") return;
    return service.readViewport(sessionParams(request).session_id, yMin.value, yMax.value);
  });

  app.get("/api/sessions/:session_id/events/:event_id", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const { session_id: sessionId, event_id: rawEventId } = sessionEventParams(request);
    const eventId = positiveIntegerQueryValue(rawEventId, "event_id");
    if (!eventId.ok) {
      return sendCodedError(reply, 400, "SESSION_EVENT_INVALID_ID", "event_id must be a positive safe integer");
    }

    if (!(await ensureSessionAccess(options, request, reply))) return;
    const record = await service.readEvent(sessionId, eventId.value);
    if (record === null) {
      return sendCodedError(reply, 404, "SESSION_EVENT_NOT_FOUND", `event를 찾을 수 없습니다: ${eventId.value}`);
    }
    return record;
  });

  app.get("/api/sessions/:session_id/messages", async (request, reply) => {
    const limit = limitQuery(request.query);
    if (!limit.ok) return sendInvalidQuery(reply, limit);

    if (!(await ensureSessionAccess(options, request, reply))) return;
    return service.readMessagesPage(
      sessionParams(request).session_id,
      nonEmptyStringOrNull(queryValue(request.query, "before")),
      limit.value,
    );
  });

  app.get("/api/sessions/:session_id/delivery-failures", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    if (!(await ensureSessionAccess(options, request, reply))) return;
    return service.readDeliveryFailures(sessionParams(request).session_id);
  });

  app.get("/api/sessions/:session_id/timeline", async (request, reply) => {
    const limit = limitQuery(request.query);
    if (!limit.ok) return sendInvalidQuery(reply, limit);
    const eventTypes = parseTimelineEventTypesQuery(queryValue(request.query, "event_types"));
    if (!eventTypes.ok) return sendInvalidQuery(reply, eventTypes);
    const debugKinds = parseTimelineDebugKindsQuery(queryValues(request.query, "debug_kinds"));
    if (!debugKinds.ok) return sendInvalidQuery(reply, debugKinds);
    const windowQuery = timelineWindowQuery(request.query);
    if (!windowQuery.ok) return sendInvalidQuery(reply, windowQuery);

    const archive = await prepareArchiveRead(options, request, reply);
    if (archive === "blocked") return;
    const page = await service.readTimelinePage(
      sessionParams(request).session_id,
      windowQuery.before,
      limit.value,
      eventTypes.value,
      debugKinds.value,
      windowQuery.value,
    );
    if (page === null) {
      const missingEventId = windowQuery.value !== undefined && "around" in windowQuery.value
        ? windowQuery.value.around
        : 0;
      return sendCodedError(
        reply,
        404,
        "SESSION_EVENT_NOT_FOUND",
        `event를 찾을 수 없습니다: ${missingEventId}`,
      );
    }
    return archive === "unavailable" ? { ...page, archive: { state: "unavailable" } } : page;
  });

  app.get("/api/sessions/:session_id/timeline/:timeline_id/trace", async (request, reply) => {
    const { session_id: sessionId, timeline_id: timelineId } =
      timelineTraceParams(request);
    if ((await prepareArchiveRead(options, request, reply)) === "blocked") return;
    const trace = await service.readTimelineTrace(sessionId, timelineId);
    if (trace === null || trace === undefined) {
      return reply.code(404).send({
        error: {
          code: "TRACE_NOT_FOUND",
          message: `trace를 찾을 수 없습니다: ${timelineId}`,
          details: {},
        },
      });
    }
    return trace;
  });

  app.get("/api/sessions/:session_id/story", async (request, reply) => {
    if (!(await ensureSessionAccess(options, request, reply))) return;
    return service.readStory(sessionParams(request).session_id);
  });

  app.get("/api/sessions/:session_id/events", async (request, reply) =>
    sendSessionEventsStream(request, reply, service, options),
  );
}

export function formatSessionHistorySseFrame(frame: SessionHistorySseFrame): string {
  const lines = [`event: ${frame.event}`];
  if (frame.id !== undefined) {
    lines.push(`id: ${frame.id}`);
  }
  lines.push(`data: ${frame.data}`);
  return `${lines.join("\n")}\n\n`;
}

function sessionParams(request: FastifyRequest): SessionParams {
  return request.params as SessionParams;
}

function timelineTraceParams(request: FastifyRequest): TimelineTraceParams {
  return request.params as TimelineTraceParams;
}

function sessionEventParams(request: FastifyRequest): SessionEventParams {
  return request.params as SessionEventParams;
}

function requiredPositiveIntegerQuery(query: unknown, key: string): QueryParseResult<number> {
  const value = queryValue(query, key);
  if (value === undefined || value === "") {
    return { ok: false, field: key, message: `${key} is required` };
  }
  return positiveIntegerQueryValue(value, key);
}

function limitQuery(query: unknown): QueryParseResult<number> {
  const value = queryValue(query, "limit");
  if (value === undefined || value === "") {
    return { ok: true, value: DEFAULT_LIMIT };
  }
  const parsed = positiveIntegerQueryValue(value, "limit");
  if (!parsed.ok) return parsed;
  if (parsed.value < MIN_LIMIT || parsed.value > MAX_LIMIT) {
    return {
      ok: false,
      field: "limit",
      message: `limit must be between ${MIN_LIMIT} and ${MAX_LIMIT}`,
    };
  }
  return parsed;
}

type TimelineWindowQueryResult =
  | {
      ok: true;
      before: string | null;
      value: SessionTimelineWindow | undefined;
    }
  | QueryParseError;

const TIMELINE_AFTER_CURSOR =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})),(\d+)$/;

function timelineWindowQuery(query: unknown): TimelineWindowQueryResult {
  const before = nonEmptyStringOrNull(queryValue(query, "before"));
  const rawAround = queryValue(query, "around");
  const rawAfter = queryValue(query, "after");
  let around: number | undefined;
  if (rawAround !== undefined) {
    const parsed = positiveIntegerQueryValue(rawAround, "around");
    if (!parsed.ok) return parsed;
    around = parsed.value;
  }
  let after: string | undefined;
  if (rawAfter !== undefined) {
    if (!isTimelineAfterCursor(rawAfter)) {
      return { ok: false, field: "after", message: 'after must be "<iso>,<integer>"' };
    }
    after = rawAfter;
  }
  const provided =
    (around === undefined ? 0 : 1) +
    (before === null ? 0 : 1) +
    (after === undefined ? 0 : 1);
  if (provided > 1) {
    return {
      ok: false,
      field: around !== undefined ? "around" : "after",
      message: "only one of around, before, after is allowed",
    };
  }
  return {
    ok: true,
    before,
    value: around !== undefined
      ? { around }
      : after !== undefined
        ? { after }
        : undefined,
  };
}

function isTimelineAfterCursor(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = TIMELINE_AFTER_CURSOR.exec(value);
  if (match === null) return false;
  const id = Number.parseInt(match[2] ?? "", 10);
  return Number.isSafeInteger(id) && id > 0;
}

function positiveIntegerQueryValue(value: unknown, field: string): QueryParseResult<number> {
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    return { ok: false, field, message: `${field} must be a positive integer` };
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return { ok: false, field, message: `${field} must be a positive integer` };
  }
  return { ok: true, value: parsed };
}

function queryValues(query: unknown, key: string): unknown {
  if (typeof query !== "object" || query === null || !(key in query)) {
    return undefined;
  }
  const value = (query as Record<string, unknown>)[key];
  return Array.isArray(value) ? value : [value];
}

function sendInvalidQuery(
  reply: FastifyReply,
  error: QueryParseError,
): FastifyReply {
  return reply.code(400).send({
    error: {
      code: "INVALID_QUERY",
      message: error.message,
      details: { field: error.field },
    },
  });
}

async function sendSessionEventsStream(
  request: FastifyRequest,
  reply: FastifyReply,
  service: SessionHistoryReadService,
  options: SessionHistoryRouteOptions,
): Promise<FastifyReply> {
  const sessionId = sessionParams(request).session_id;
  if (!(await ensureSessionAccess(options, request, reply))) return reply;
  const person = request.headers["x-soulstream-agent-session-id"] === undefined
    ? await options.person?.(request).catch(() => null)
    : null;
  const releaseObserver = options.foregroundObservers?.observe(sessionId);
  let pendingLiveEvents: Record<string, unknown>[] = [];
  let liveStream: ReturnType<typeof createSseStream>["stream"] | null = null;
  let livePush: SseStreamPush | null = null;
  let history: SessionHistoryInitialState | undefined;
  let initialFlushed = false;
  const unsubscribe = options.liveEvents?.subscribe(sessionId, (envelope) => {
    if (!initialFlushed) {
      pendingLiveEvents.push(envelope);
      return;
    }
    try {
      const frame = liveSessionEventFrame(envelope, history);
      if (frame !== null) livePush?.(formatSessionHistorySseFrame(frame));
    } catch (error) {
      liveStream?.destroy(error instanceof Error ? error : new Error(String(error)));
    }
  });
  const liveTextSnapshot = unsubscribe === undefined
    ? { throughLiveSeq: 0, streams: [] }
    : options.liveEvents?.snapshotLiveText?.(sessionId) ?? {
        throughLiveSeq: 0,
        streams: [],
      };
  try {
    history = await buildSessionHistoryInitialState(
      service, sessionId, resolveSessionHistoryAfterId(request),
      queryValue(request.query, "snapshotCatchup") === "1",
    );
    const frames = [...history.frames];
    if (liveTextSnapshot.throughLiveSeq > 0 || liveTextSnapshot.streams.length > 0) {
      frames.push({
        event: "text_snapshot",
        data: JSON.stringify({
          type: "text_snapshot",
          basedOnEventId: history.lastStoredId,
          throughLiveSeq: liveTextSnapshot.throughLiveSeq,
          streams: liveTextSnapshot.streams,
        }),
      });
    }
    frames.push(historySyncFrame(
      history.lastStoredId,
      unsubscribe !== undefined,
      history.resetReason,
    ));
    const queued = pendingLiveEvents;
    pendingLiveEvents = [];
    for (const envelope of queued) {
      const queuedLiveSeq = liveSequence(envelope);
      if (
        queuedLiveSeq !== undefined &&
        queuedLiveSeq <= liveTextSnapshot.throughLiveSeq
      ) continue;
      const frame = liveSessionEventFrame(
        envelope,
        history,
        queuedLiveSeq !== undefined &&
          queuedLiveSeq > liveTextSnapshot.throughLiveSeq,
      );
      if (frame !== null) frames.push(frame);
    }
    setSseHeaders(reply);

    if ((options.closeAfterHistorySync ?? true) || unsubscribe === undefined) {
      unsubscribe?.();
      releaseObserver?.();
      return reply.send(frames.map(formatSessionHistorySseFrame).join(""));
    }

    const { stream, push } = createSseStream();
    liveStream = stream;
    livePush = push;
    for (const frame of frames) {
      push(formatSessionHistorySseFrame(frame));
    }
    initialFlushed = true;
    for (const envelope of pendingLiveEvents) {
      const frame = liveSessionEventFrame(envelope, history);
      if (frame !== null) push(formatSessionHistorySseFrame(frame));
    }
    pendingLiveEvents = [];
    const keepalive = setInterval(() => {
      push(": keepalive\n\n");
    }, options.keepaliveMs ?? DEFAULT_KEEPALIVE_MS);
    const leave = person && options.personalMatches?.subscribe(sessionId, person.id, event =>
      push(formatSessionHistorySseFrame({ event: event.type, data: JSON.stringify({ ...event, _live_only: true }) })));
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      leave?.();
      clearInterval(keepalive);
      unsubscribe();
      releaseObserver?.();
    };
    request.raw.on("close", cleanup);
    stream.on("close", cleanup);

    return reply.send(stream);
  } catch (error) {
    unsubscribe?.();
    releaseObserver?.();
    throw error;
  }
}

export type SessionHistoryEventCursor = {
  lastSeenEventId: number;
};

function liveSessionEventFrame(
  envelope: Record<string, unknown>,
  history: SessionHistoryInitialState | undefined,
  forcePostSnapshotReplay = false,
): SessionHistorySseFrame | null {
  if (history === undefined) return null;
  const payload = isRecord(envelope.event)
    ? envelope.event
    : isRecord(envelope.payload)
      ? envelope.payload
      : envelope;
  const eventId = liveEventId(envelope, payload);
  const lastSeenEventId = history.lastSeenEventId;
  if (
    !shouldEmitSessionHistoryEvent(history, eventId) &&
    !forcePostSnapshotReplay
  ) return null;
  return {
    event: typeof payload.type === "string" ? payload.type : "message",
    data: JSON.stringify(payload),
    ...(
      eventId === undefined || eventId < lastSeenEventId
        ? {}
        : { id: eventId }
    ),
  };
}

export function shouldEmitSessionHistoryEvent(
  cursor: SessionHistoryEventCursor,
  eventId: number | undefined,
): boolean {
  if (eventId === undefined) return true;
  if (eventId <= cursor.lastSeenEventId) return false;
  cursor.lastSeenEventId = eventId;
  return true;
}

function liveEventId(
  envelope: Record<string, unknown>,
  payload: Record<string, unknown>,
): number | undefined {
  for (const value of [
    envelope.eventId,
    envelope.id,
    payload._event_id,
    payload.id,
  ]) {
    const parsed = typeof value === "number" ? value : Number(value);
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

async function ensureSessionAccess(
  options: SessionHistoryRouteOptions,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<boolean> {
  try {
    await options.accessProvider?.requireSessionAccess({
      request,
      sessionId: sessionParams(request).session_id,
    });
    return true;
  } catch (error) {
    sendSessionAccessError(reply, error);
    return false;
  }
}

async function prepareArchiveRead(
  options: SessionHistoryRouteOptions, request: FastifyRequest, reply: FastifyReply,
): Promise<"blocked" | "ready" | "unavailable"> {
  if (!(await ensureSessionAccess(options, request, reply))) return "blocked";
  const thaw = options.archiveThaw;
  if (!thaw) return "ready";
  const result = await thaw.service.ensureThawed(sessionParams(request).session_id, {
    userKey: await thaw.userKey(request), waitMs: thaw.waitMs ?? 15_000,
  });
  if (result.state === "thawing") {
    reply.code(202).send({ code: "SESSION_ARCHIVE_THAWING", retryAfterMs: 2000 });
    return "blocked";
  }
  if (result.state === "ready" && result.thawed && !(await ensureSessionAccess(options, request, reply))) return "blocked";
  return result.state;
}

function sendSessionAccessError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof SessionResourceAccessError) {
    return sendCodedError(reply, error.statusCode, error.code, error.message);
  }
  throw error;
}

function resolveSessionHistoryAfterId(request: FastifyRequest): number {
  const raw =
    headerValue(request.headers["last-event-id"]) ??
    nonEmptyStringOrNull(queryValue(request.query, "lastEventId")) ??
    "0";
  if (!/^\d+$/.test(raw)) {
    return 0;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

function headerValue(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }
  return value ?? null;
}

function historySyncFrame(
  lastEventId: number,
  isLive = false,
  resetReason?: SessionHistoryResetReason,
): SessionHistorySseFrame {
  return {
    event: "history_sync",
    data: JSON.stringify({
      type: "history_sync",
      last_event_id: lastEventId,
      is_live: isLive,
      reset_required: resetReason !== undefined,
      ...(resetReason === undefined ? {} : { reset_reason: resetReason }),
    }),
  };
}

function liveSequence(envelope: Record<string, unknown>): number | undefined {
  const payload = isRecord(envelope.event)
    ? envelope.event
    : isRecord(envelope.payload)
      ? envelope.payload
      : envelope;
  const value = payload.liveSeq;
  return Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : undefined;
}
