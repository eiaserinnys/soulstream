import type { WebSseNotificationChannel } from "../notifications/web_sse_notification_channel.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  InMemorySseReplayBroadcaster,
  resolveSseResumeCursor,
  type SessionStreamEvent,
  type SseReplayEvent,
  type SseResumeCursor,
} from "./replay_broadcaster.js";
import {
  createSseStream,
  setSseHeaders,
  type SseStreamPush,
} from "./sse_stream.js";

export type SessionStreamSnapshot = {
  sessions: unknown[];
  total?: number;
  hasMore?: boolean;
  nextCursor?: string | null;
  folders?: readonly unknown[];
};

export type SseReplayRouteOptions = {
  webNotifications?: WebSseNotificationChannel;
  resolveViewer?: (request: FastifyRequest) => Promise<{ email?: string } | null>;
  session: {
    broadcaster: InMemorySseReplayBroadcaster<SessionStreamEvent>;
    loadSnapshot: (request: FastifyRequest) => Promise<SessionStreamSnapshot>;
    filterEvent?: SseReplayEventFilter<SessionStreamEvent>;
  };
  keepaliveMs?: number;
  replayOnlyForTests?: boolean;
};

export const sseReplayRouteAuthRequirements = {
  "GET /api/sessions/stream": true,
} as const;

type SseFrame = {
  event: string;
  id?: string | number;
  data: Record<string, unknown>;
};

type ReplayStreamOptions<TPayload extends object> = {
  subscribeNotifications?: (push: SseStreamPush) => () => void;
  broadcaster: InMemorySseReplayBroadcaster<TPayload>;
  loadSnapshot: (request: FastifyRequest) => Promise<SseFrame>;
  filterEvent?: SseReplayEventFilter<TPayload>;
  keepaliveMs?: number;
  replayOnlyForTests?: boolean;
};

type SseReplayEventFilter<TPayload extends object> = (
  request: FastifyRequest,
  event: TPayload,
) => Promise<TPayload | null>;

const DEFAULT_KEEPALIVE_MS = 30_000;
export const FEED_DISPLAY_CATCHUP_MAX_EVENTS = 30;
/** Control frames reach every stream, whatever `types` the client asked for. */
const CONTROL_STREAM_EVENT_TYPES: ReadonlySet<string> = new Set([
  "stream_meta",
  "replay_gap",
  "orchestrator_shutdown",
]);

export function registerSseReplayRoutes(
  app: FastifyInstance,
  options: SseReplayRouteOptions,
): void {
  app.get("/api/sessions/stream", async (request, reply) => {
    const web = options.webNotifications;
    const email = web && (await options.resolveViewer?.(request))?.email?.trim();
    return sendSseReplayStream(request, reply, {
      subscribeNotifications: web && email ? push => web.subscribe(email, message => {
        push(formatSseFrame({ event: "notification", data: message }));
      }) : undefined,
      broadcaster: options.session.broadcaster,
      loadSnapshot: async (snapshotRequest) => {
        const snapshot = await options.session.loadSnapshot(snapshotRequest);
        return {
          event: "session_list",
          data: {
            type: "session_list",
            sessions: snapshot.sessions,
            total: snapshot.total ?? snapshot.sessions.length,
            ...(queryBool(snapshotRequest.query, "feed_display")
              ? {
                  hasMore: snapshot.hasMore ?? false,
                  nextCursor: snapshot.nextCursor ?? null,
                  folders: snapshot.folders ?? [],
                }
              : {}),
          },
        };
      },
      filterEvent: options.session.filterEvent,
      keepaliveMs: options.keepaliveMs,
      replayOnlyForTests: options.replayOnlyForTests,
    });
  });
}

export function formatSseFrame(frame: SseFrame): string {
  const lines = [`event: ${frame.event}`];
  if (frame.id !== undefined) {
    lines.push(`id: ${frame.id}`);
  }
  lines.push(`data: ${JSON.stringify(frame.data)}`);
  return `${lines.join("\n")}\n\n`;
}

async function sendSseReplayStream<TPayload extends object>(
  request: FastifyRequest,
  reply: FastifyReply,
  options: ReplayStreamOptions<TPayload>,
): Promise<FastifyReply> {
  const cursor = parseCursorFromRequest(request, reply);
  if (cursor === undefined) {
    return reply;
  }
  const eventTypes = queryEventTypes(request.query);

  const replaySeenIds = new Set<number>();
  let pendingLiveEvents: Array<SseReplayEvent<TPayload>> = [];
  // Bound both snapshot catch-up and work waiting on async authorization.
  let outstanding = 0;
  let closed = false;
  let initialFlushed = false;
  let liveStream: ReturnType<typeof createSseStream>["stream"] | null = null;
  let livePush: SseStreamPush | null = null;
  let livePushChain: Promise<void> = Promise.resolve();
  const pushLiveEvent = async (event: SseReplayEvent<TPayload>) => {
    if (closed || replaySeenIds.has(event.id)) return;
    const frame = await filteredReplayEventFrame(request, options, event, eventTypes);
    if (!closed && frame !== null) {
      if (frame.event === "orchestrator_shutdown") {
        // The write callback completes before forceCloseConnections can close sockets.
        await new Promise<void>((resolve, reject) => {
          reply.raw.write(formatSseFrame(frame), error => error ? reject(error) : resolve());
        });
        liveStream?.push(null);
      } else livePush?.(formatSseFrame(frame));
    }
  };
  const destroyLiveStream = (error: unknown) => {
    const streamError = error instanceof Error ? error : new Error(String(error));
    liveStream?.destroy(streamError);
  };
  const enqueueLiveEvent = (event: SseReplayEvent<TPayload>) => {
    livePushChain = livePushChain
      .then(() => pushLiveEvent(event))
      .catch(destroyLiveStream)
      .finally(() => { outstanding--; });
    return livePushChain;
  };
  const unsubscribe = options.replayOnlyForTests
    ? undefined
    : options.broadcaster.subscribe((event) => {
        if (closed || replaySeenIds.has(event.id)) return;
        if (outstanding >= 256) {
          disconnect();
          liveStream?.destroy();
          reply.raw.destroy();
          return;
        }
        outstanding++;
        if (!initialFlushed) {
          pendingLiveEvents.push(event);
          return;
        }
        return enqueueLiveEvent(event);
      });

  const disconnect = () => {
    closed = true;
    pendingLiveEvents = [];
    unsubscribe?.();
  };
  reply.raw.once("close", disconnect);

  try {
    const initialFrames = await buildInitialFrames(
      request,
      options,
      cursor,
      replaySeenIds,
      eventTypes,
    );
    if (closed) return reply;
    setSseHeaders(reply);

    if (options.replayOnlyForTests) {
      return reply.send(initialFrames.map(formatSseFrame).join(""));
    }

    const { stream, push } = createSseStream();
    liveStream = stream;
    livePush = push;
    // Fastify cannot drain until reply.send. Admit the finite initial replay
    // as one write, even when a snapshot exceeds the live high-water mark.
    push(initialFrames.map(formatSseFrame).join(""));
    // Queue the entire initial tail before allowing new live events onto the same chain.
    for (const event of pendingLiveEvents) enqueueLiveEvent(event);
    pendingLiveEvents = [];
    initialFlushed = true;

    const detach = options.subscribeNotifications?.(push);
    const keepalive = setInterval(() => {
      push(": keepalive\n\n");
    }, options.keepaliveMs ?? DEFAULT_KEEPALIVE_MS);
    const cleanup = () => {
      detach?.();
      clearInterval(keepalive);
      disconnect();
    };
    reply.raw.once("close", () => stream.destroy());
    stream.on("close", cleanup);
    if (reply.raw.destroyed) stream.destroy();

    return reply.send(stream);
  } catch (error) {
    unsubscribe?.();
    throw error;
  }
}

async function buildInitialFrames<TPayload extends object>(
  request: FastifyRequest,
  options: ReplayStreamOptions<TPayload>,
  cursor: SseResumeCursor,
  replaySeenIds: Set<number>,
  eventTypes: ReadonlySet<string> | null,
): Promise<SseFrame[]> {
  const frames: SseFrame[] = [
    {
      event: "stream_meta",
      data: options.broadcaster.streamMeta,
    },
  ];
  const includeSnapshot = eventTypes === null || eventTypes.has("session_list");

  if (cursor.lastEventId === null) {
    if (includeSnapshot) frames.push(await options.loadSnapshot(request));
    return frames;
  }

  const replay = options.broadcaster.replayFromCursor(cursor);
  const feedDisplay = queryBool(request.query, "feed_display");
  const snapshotCatchup = (request.query as Record<string, unknown>).snapshotCatchup === "1";
  if (
    feedDisplay &&
    (replay.gap || replay.events.length > FEED_DISPLAY_CATCHUP_MAX_EVENTS)
  ) {
    if (includeSnapshot) frames.push(await options.loadSnapshot(request));
    return frames;
  }
  const overflow = !feedDisplay && snapshotCatchup && replay.events.length > 200;
  if (replay.gap || overflow) {
    frames.push({
      event: "replay_gap",
      data: {
        type: "replay_gap",
        latest_id: replay.latestId,
        instance_id: replay.instanceId,
        reason: overflow ? "catchup_overflow" : replay.gapReason,
      },
    });
    return frames;
  }

  for (const event of replay.events) {
    replaySeenIds.add(event.id);
    const frame = await filteredReplayEventFrame(request, options, event, eventTypes);
    if (frame !== null) frames.push(frame);
  }
  return frames;
}

async function filteredReplayEventFrame<TPayload extends object>(
  request: FastifyRequest,
  options: ReplayStreamOptions<TPayload>,
  event: SseReplayEvent<TPayload>,
  eventTypes: ReadonlySet<string> | null,
): Promise<SseFrame | null> {
  const payload =
    options.filterEvent === undefined
      ? event.payload
      : await options.filterEvent(request, event.payload);
  if (payload === null) return null;
  if (eventTypes !== null) {
    const name = eventNameForPayload(payload);
    if (!CONTROL_STREAM_EVENT_TYPES.has(name) && !eventTypes.has(name)) return null;
  }
  return replayEventFrame({ ...event, payload });
}

function replayEventFrame<TPayload extends object>(
  event: SseReplayEvent<TPayload>,
): SseFrame {
  return {
    event: eventNameForPayload(event.payload),
    id: event.id,
    data: event.payload as Record<string, unknown>,
  };
}

function eventNameForPayload(payload: object): string {
  if ("type" in payload && typeof payload.type === "string") {
    return payload.type;
  }
  return "message";
}

function parseCursorFromRequest(
  request: FastifyRequest,
  reply: FastifyReply,
): SseResumeCursor | undefined {
  try {
    return resolveSseResumeCursor({
      lastEventIdHeader: headerValue(request.headers["last-event-id"]),
      lastEventIdQuery: stringQueryValue(request.query, "lastEventId"),
      instanceIdQuery: stringQueryValue(request.query, "instanceId"),
    });
  } catch (error) {
    reply.code(400).send({
      error: {
        code: "INVALID_SSE_CURSOR",
        message: error instanceof Error ? error.message : String(error),
      },
    });
    return undefined;
  }
}

function headerValue(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }
  return value ?? null;
}

function stringQueryValue(query: unknown, key: string): string | null {
  if (typeof query !== "object" || query === null || !(key in query)) {
    return null;
  }
  const value = (query as Record<string, unknown>)[key];
  if (Array.isArray(value)) {
    const first = value[0];
    return typeof first === "string" ? first : null;
  }
  return typeof value === "string" ? value : null;
}

function queryBool(query: unknown, key: string): boolean {
  const value = stringQueryValue(query, key);
  return value !== null && ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

function queryEventTypes(query: unknown): ReadonlySet<string> | null {
  const value = stringQueryValue(query, "types");
  if (value === null) return null;
  return new Set(
    value.split(",").map((type) => type.trim()).filter((type) => type.length > 0),
  );
}
