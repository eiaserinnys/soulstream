import { projectSummary, type ResolveViewer } from "./account_visibility.js";
import type { createAccessChangeNotifier } from "../runtime/access_change_notifier.js";
import type { FastifyInstance } from "fastify";

import { createSseStream } from "../sse/sse_stream.js";
import type { SessionStatisticsUpdateNotifier } from "./session_statistics_update_notifier.js";
import type { UsageSummaryService } from "./usage_summary_service.js";

export type UsageSummaryRouteOptions = {
  readonly viewer?: ResolveViewer;
  readonly accessChanges?: Pick<ReturnType<typeof createAccessChangeNotifier>, "onAccessChange">;
  readonly service: Pick<UsageSummaryService, "getSummary" | "collectOnce"> &
    Partial<Pick<UsageSummaryService, "subscribe">>;
  /** Session statistics changed; the stream emits a refetch hint to listeners. */
  readonly statisticsUpdates?: Pick<SessionStatisticsUpdateNotifier, "subscribe">;
  readonly replayOnlyForTests?: boolean;
};

export const usageSummaryRouteAuthRequirements = {
  "GET /api/usage/summary": true,
  "GET /api/usage/stream": true,
  "POST /api/usage/refresh": true,
} as const;

export function registerUsageSummaryRoutes(app: FastifyInstance, options: UsageSummaryRouteOptions): void {
  app.get("/api/usage/summary", async (request, reply) => {
    const viewer = options.viewer ? await options.viewer(request) : "admin";
    return viewer ? projectSummary(options.service.getSummary(), viewer, Date.now()) : reply.code(401).send();
  });

  app.post("/api/usage/refresh", async (request, reply) => {
    await options.service.collectOnce();
    const viewer = options.viewer ? await options.viewer(request) : "admin";
    return viewer ? projectSummary(options.service.getSummary(), viewer, Date.now()) : reply.code(401).send();
  });

  app.get("/api/usage/stream", async (request, reply) => {
    const resolve = () => (options.viewer ? options.viewer(request) : ("admin" as const));
    const viewer = await resolve();
    if (!viewer) return reply.code(401).send();
    reply
      .header("content-type", "text/event-stream; charset=utf-8")
      .header("cache-control", "no-cache")
      .header("connection", "keep-alive");
    if (options.replayOnlyForTests) {
      return reply.send(
        formatUsageSummaryFrame(projectSummary(options.service.getSummary(), viewer, Date.now())),
      );
    }

    const { stream, push } = createSseStream({
      initialFrames: [formatUsageSummaryFrame(projectSummary(options.service.getSummary(), viewer, Date.now()))],
    });
    let closed = false;
    let pending = Promise.resolve();
    const enqueue = (snapshot: ReturnType<UsageSummaryService["getSummary"]>) => {
      pending = pending
        .then(async () => {
          if (closed) return;
          const access = await resolve();
          if (!access) {
            cleanup();
            stream.push(null);
            return;
          }
          if (!closed) push(formatUsageSummaryFrame(projectSummary(snapshot, access, Date.now())));
        })
        .catch((error) => {
          request.log.error(error);
          cleanup();
          stream.push(null);
        });
    };
    const unsubscribe = options.service.subscribe?.(enqueue);
    const off = options.accessChanges?.onAccessChange(async () => enqueue(options.service.getSummary()));
    const unsubscribeStatistics = options.statisticsUpdates?.subscribe(() => {
      push(formatSessionStatisticsUpdatedFrame());
    });
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(keepalive);
      off?.();
      unsubscribe?.();
      unsubscribeStatistics?.();
    };
    const keepalive = setInterval(() => push(": keepalive\n\n"), 30_000);
    request.raw.on("close", cleanup);
    stream.on("close", cleanup);
    return reply.send(stream);
  });
}

function formatUsageSummaryFrame(snapshot: ReturnType<UsageSummaryService["getSummary"]>): string {
  return `event: usage_summary\ndata: ${JSON.stringify({ type: "usage_summary", ...snapshot })}\n\n`;
}

function formatSessionStatisticsUpdatedFrame(): string {
  return `event: session_statistics_updated\ndata: ${JSON.stringify({ type: "session_statistics_updated" })}\n\n`;
}
