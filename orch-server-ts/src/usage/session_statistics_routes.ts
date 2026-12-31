import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  type UsageStatsDayDetail,
  type UsageStatsOverview,
  type UsageStatsPeriod,
  type UsageStatsProviderRow,
  type UsageStatsQuery,
} from "@soulstream/wire-schema/session-statistics";
import { isModelProviderId, modelDisplayName, type ModelCatalogConfig } from "@soulstream/model-catalog";

import type { ModelCatalogSource } from "../model/model_catalog_source.js";

import { normalizeBoardAccess, type BoardAccess } from "../board/board_access.js";
import { filterFolders, type FolderRecord } from "../folders/folder_route_access.js";
import type { FolderRouteProvider } from "../folders/folder_routes.js";
import {
  DashboardAccessError,
  type LiveDashboardAccessProvider,
} from "../runtime/live_dashboard_access_provider.js";
import type { SessionStatisticsService } from "./session_statistics_service.js";
import { zonedDate } from "./system_timezone.js";

const QUERY_KEYS = new Set([
  "period",
  "anchor",
  "timezone",
  "provider",
  "model",
  "project_ids", "payer", "group", "account",
]);
const VALID_PERIODS = new Set<UsageStatsPeriod>(["week", "month", "all"]);
const INVALID_QUERY = { detail: "Invalid session statistics query" } as const;
const INVALID_DATE = { detail: "Invalid session statistics date" } as const;
const ACCESS_DENIED = { detail: "Session statistics access denied" } as const;
const UNAVAILABLE = { detail: "Session statistics unavailable" } as const;

export type SessionStatisticsRouteOptions = {
  service: Pick<SessionStatisticsService, "getOverview" | "getDay"> & { close?: () => void };
  accessProvider: Pick<LiveDashboardAccessProvider, "resolveAccess">;
  folderProvider: Pick<FolderRouteProvider, "listFolders">;
  now: () => Date;
  systemTimezone?: () => string;
  /** Display names come from the same catalogue file the pricing reads. */
  modelCatalog: ModelCatalogSource;
};

export const sessionStatisticsRouteAuthRequirements = {
  "GET /api/session-statistics": true,
  "GET /api/session-statistics/days/:date": true,
} as const;

type QueryResult =
  | { readonly ok: true; readonly query: UsageStatsQuery }
  | { readonly ok: false };

export function registerSessionStatisticsRoutes(
  app: FastifyInstance,
  options: SessionStatisticsRouteOptions,
): void {
  app.addHook("onClose", async () => { options.service?.close?.(); });
  app.get("/api/session-statistics", async (request, reply) => {
    const scope = await resolveScope(request, reply, options);
    if (scope === null) return;
    const timezone = options.systemTimezone?.() ?? "UTC";
    const parsed = parseQuery(request.query, scope.asOf, timezone);
    if (!parsed.ok) return reply.code(400).send(INVALID_QUERY);
    if (!isVisibleProjectSelection(parsed.query.project_ids, scope.visibleFolders)) {
      return reply.code(403).send(ACCESS_DENIED);
    }
    try {
      const overview = await options.service.getOverview({
        query: parsed.query,
        timezone,
        asOf: scope.asOf,
        access: scope.access,
        ...(scope.viewer && {viewer: scope.viewer}),
        visibleFolders: scope.visibleFolders,
        day: null,
      });
      return decorateOverview(overview, options.modelCatalog.snapshot());
    } catch (error) {
      return unavailable(request, reply, error);
    }
  });

  app.get("/api/session-statistics/days/:date", async (request, reply) => {
    const scope = await resolveScope(request, reply, options);
    if (scope === null) return;
    const timezone = options.systemTimezone?.() ?? "UTC";
    const parsed = parseQuery(request.query, scope.asOf, timezone);
    if (!parsed.ok) return reply.code(400).send(INVALID_QUERY);
    if (!isVisibleProjectSelection(parsed.query.project_ids, scope.visibleFolders)) {
      return reply.code(403).send(ACCESS_DENIED);
    }
    const date = (request.params as { readonly date: string }).date;
    if (!isCalendarDate(date)) return reply.code(400).send(INVALID_DATE);
    try {
      const detail = await options.service.getDay({
        query: parsed.query,
        timezone,
        asOf: scope.asOf,
        access: scope.access,
        ...(scope.viewer && {viewer: scope.viewer}),
        visibleFolders: scope.visibleFolders,
        day: date,
      });
      return decorateDay(detail, options.modelCatalog.snapshot());
    } catch (error) {
      if (isOutOfPeriodDay(error)) return reply.code(400).send(INVALID_DATE);
      return unavailable(request, reply, error);
    }
  });
}

/**
 * The only place the two read APIs turn catalogue data into client-facing
 * labels. Keys, filters and colour inputs stay on the raw model string.
 */
function decorateRow(row: UsageStatsProviderRow, catalog: ModelCatalogConfig): UsageStatsProviderRow {
  const modelLabel = row.attribution === "model" && row.model !== null
    ? modelDisplayName(catalog, row.model)
    : null;
  return { ...row, model_label: modelLabel };
}

function decorateOverview(overview: UsageStatsOverview, catalog: ModelCatalogConfig): UsageStatsOverview {
  return {
    ...overview,
    by_model: overview.by_model.map(row => decorateRow(row, catalog)),
    options: {
      ...overview.options,
      models: overview.options.models.map(option => ({
        ...option,
        label: option.model === null
          ? option.label
          : modelDisplayName(catalog, option.model) ?? option.model,
      })),
    },
    series: overview.series.map(point => point.model === undefined || point.model === null
      ? point
      : { ...point, label: modelDisplayName(catalog, point.model) ?? point.model }),
  };
}

function decorateDay(detail: UsageStatsDayDetail, catalog: ModelCatalogConfig): UsageStatsDayDetail {
  return { ...detail, by_model: detail.by_model.map(row => decorateRow(row, catalog)) };
}

type ResolvedScope = {
  viewer?: import("./usage_access.js").UsageViewer;
  readonly access: Required<BoardAccess>;
  readonly visibleFolders: readonly FolderRecord[];
  readonly asOf: string;
};

async function resolveScope(
  request: FastifyRequest,
  reply: FastifyReply,
  options: SessionStatisticsRouteOptions,
): Promise<ResolvedScope | null> {
  let rawAccess: BoardAccess & {usageViewer?: ResolvedScope["viewer"]};
  try {
    rawAccess = await options.accessProvider.resolveAccess(request, {usage:true});
  } catch (error) {
    if (error instanceof DashboardAccessError && error.statusCode === 401) {
      reply.code(401).send({ detail: error.message });
      return null;
    }
    if (error instanceof DashboardAccessError && error.statusCode === 403) {
      reply.code(403).send(ACCESS_DENIED);
      return null;
    }
    unavailable(request, reply, error);
    return null;
  }

  let asOf: string;
  try {
    asOf = options.now().toISOString();
  } catch (error) {
    unavailable(request, reply, error);
    return null;
  }

  try {
    const access = normalizeBoardAccess(rawAccess);
    if (!rawAccess.usageViewer && access.restricted && access.allowedFolderIds.length === 0) {
      reply.code(403).send(ACCESS_DENIED);
      return null;
    }
    const allFolders = await options.folderProvider.listFolders();
    const visibleFolders = filterFolders(access, allFolders);
    if (!rawAccess.usageViewer && access.restricted && visibleFolders.length === 0 && !access.allowedFolderIds.includes("")) {
      reply.code(403).send(ACCESS_DENIED);
      return null;
    }
    return { access, visibleFolders, asOf, viewer: rawAccess.usageViewer };
  } catch (error) {
    unavailable(request, reply, error);
    return null;
  }
}

function parseQuery(query: unknown, asOf: string, timezone: string): QueryResult {
  if (query === null || typeof query !== "object" || Array.isArray(query)) {
    return { ok: false };
  }
  const values = query as Record<string, unknown>;
  const hasInvalidEntry = Object.entries(values).some(([key, value]) =>
    !QUERY_KEYS.has(key) || (key !== "timezone" && typeof value !== "string"),
  );
  if (hasInvalidEntry) return { ok: false };

  const periodValue = scalar(values, "period");
  const period = periodValue === undefined ? "week" : periodValue;
  if (!VALID_PERIODS.has(period as UsageStatsPeriod)) return { ok: false };

  const anchorValue = scalar(values, "anchor");
  const anchor = anchorValue ?? zonedDate(new Date(asOf), timezone);
  if (!isCalendarDate(anchor)) return { ok: false };

  const providerValue = scalar(values, "provider");
  if (providerValue !== undefined && !isModelProviderId(providerValue)) {
    return { ok: false };
  }

  const modelValue = scalar(values, "model");
  if (modelValue !== undefined && modelValue.trim().length === 0) return { ok: false };

  const filters: Partial<Record<"payer" | "group" | "account",string>> = {};
  for (const key of ["payer","group","account"] as const) {
    const value = scalar(values, key);
    if (value === undefined) continue;
    if (!value.trim()) return {ok:false};
    filters[key] = value;
  }
  const projectIdsValue = scalar(values, "project_ids");
  const projectIds = projectIdsValue === undefined
    ? undefined
    : parseProjectIds(projectIdsValue);
  if (projectIds === null) return { ok: false };

  return {
    ok: true,
    query: {
      ...filters,
      period: period as UsageStatsPeriod,
      anchor,
      ...(providerValue === undefined ? {} : { provider: providerValue }),
      ...(modelValue === undefined ? {} : { model: modelValue }),
      ...(projectIds === undefined ? {} : { project_ids: projectIds }),
    },
  };
}

function scalar(values: Record<string, unknown>, key: string): string | undefined {
  if (!Object.prototype.hasOwnProperty.call(values, key)) return undefined;
  const value = values[key];
  return typeof value === "string" ? value : undefined;
}

function parseProjectIds(value: string): string[] | null {
  const ids = value.split(",").map((id) => id.trim());
  if (ids.some((id) => id.length === 0 || id === "__other__")) return null;
  return [...new Set(ids)];
}

function isVisibleProjectSelection(
  projectIds: readonly string[] | undefined,
  visibleFolders: readonly FolderRecord[],
): boolean {
  if (projectIds === undefined) return true;
  const visibleFolderIds = new Set(visibleFolders.map((folder) => folder.id));
  const visibleProjectIds = new Set(
    visibleFolders
      .filter((folder) =>
        typeof folder.parentFolderId !== "string" ||
        !visibleFolderIds.has(folder.parentFolderId),
      )
      .map((folder) => folder.id),
  );
  return projectIds.every((id) =>
    id === "__unclassified__" || visibleProjectIds.has(id),
  );
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value;
}

function isOutOfPeriodDay(error: unknown): boolean {
  return error instanceof Error &&
    error.message === "session statistics day is outside the selected period";
}

function unavailable(
  request: FastifyRequest,
  reply: FastifyReply,
  error: unknown,
): FastifyReply {
  request.server.log.error({ cause_code: causeCode(error) });
  return reply.code(503).send(UNAVAILABLE);
}

function causeCode(error: unknown): string {
  if (
    error !== null && typeof error === "object" &&
    "code" in error && typeof error.code === "string" &&
    /^[A-Z0-9_]{1,64}$/.test(error.code)
  ) {
    return error.code;
  }
  return "UNSPECIFIED";
}
