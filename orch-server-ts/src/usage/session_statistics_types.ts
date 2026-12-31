import type {
  UsageStatsOverview,
  UsageStatsQuery,
  UsageStatsRange,
} from "@soulstream/wire-schema/session-statistics";
import type { BoardAccess } from "../board/board_access.js";
import type { FolderRecord } from "../folders/folder_route_access.js";
import type { CanonicalSessionStatisticsRow } from "./session_statistics_canonical_sql.js";
import type { SessionSubagentUsage } from "../control_plane/repositories/turn_usage_subagent_reader.js";

export type SessionStatisticsReadRequest = {
  viewer?: import("./usage_access.js").UsageViewer;
  query: UsageStatsQuery;
  timezone: string;
  asOf: string;
  access: Required<BoardAccess>;
  visibleFolders: readonly FolderRecord[];
  day: string | null;
};

export type SessionStatisticsScopeSession = {
  sessionId: string;
  folderId: string | null;
  cardFolderId: string | null;
  projectId: string | null;
  projectLabel: string;
};

export type SessionStatisticsReadResult = {
  hiddenSessions?: ReadonlySet<string>;
  attribution?: UsageStatsOverview["options"]["attribution"];
  query: UsageStatsQuery;
  asOf: string;
  range: UsageStatsRange;
  projectionStatus: UsageStatsOverview["projection_status"];
  collectionCoverage: "unknown";
  visibleFolders?: SessionStatisticsReadRequest["visibleFolders"];
  sessions: readonly SessionStatisticsScopeSession[];
  rows: readonly CanonicalSessionStatisticsRow[];
  costDecimals: ReadonlyMap<string, string>;
  subagentUsage?: ReadonlyMap<string, SessionSubagentUsage>;
};

export type SessionStatisticsSliceOptions = { statementTimeoutMs?: number };

export type SessionStatisticsRepositoryPort = {
  daily?: import("./session_statistics_daily_repository.js").SessionStatisticsDailyRepositoryPort;
  readMetadata?(input: SessionStatisticsReadRequest): Promise<SessionStatisticsReadResult>;
  readSlice?(input: SessionStatisticsReadRequest, day: string, options?: SessionStatisticsSliceOptions): Promise<SessionStatisticsReadResult>;
  readOverviewSlice?(input: SessionStatisticsReadRequest, day: string): Promise<SessionStatisticsReadResult>;
  read(input: SessionStatisticsReadRequest): Promise<SessionStatisticsReadResult>;
};
