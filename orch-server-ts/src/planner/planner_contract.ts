import type { PageDto } from "@soulstream/page-model";

export interface PlannerBlockDto {
  id: string;
  page_id: string;
  parent_id: string | null;
  position_key: string;
  block_type: string;
  text: string;
  properties: Record<string, unknown>;
  collapsed: boolean;
}

export interface PlannerFolderDto {
  folder: Record<string, unknown>;
  page: PageDto;
  canOpenPage?: boolean;
  canEditPage?: boolean;
  itemCounts: Record<string, number>;
  itemTotal: number;
  completedItemCount: number;
  assignee: string | null;
}

export interface PlannerPageSlice<T> {
  items: T[];
  nextCursor: string | null;
}

export interface PlannerSessionDto extends Record<string, unknown> {
  agentSessionId: string;
  status: string;
  eventCount: number;
}

export interface PlannerTodayDto {
  attention: Record<string, unknown>[];
  running: Record<string, unknown>[];
  queued: Record<string, unknown>[];
  reviewSessionIds: string[];
}

export interface PlannerFolderDetailDto {
  folder: Record<string, unknown>;
  page: PageDto;
  canOpenPage?: boolean;
  canEditPage?: boolean;
  blocks: PlannerBlockDto[];
  cards: Record<string, unknown>[];
  subfolders: PlannerPageSlice<Record<string, unknown>>;
  sessions: PlannerPageSlice<PlannerSessionDto>;
}

export interface PlannerPageInput {
  cursor?: string;
  limit: number;
}
export const PLANNER_READ_PAGE_LIMITS = {
  starredFolders: { default: 50, max: 100 },
  folder: { default: 20, max: 50 },
} as const;

export interface PlannerReader {
  visible: string[] | null;
  sessions: string[] | null;
  summaryViewer?: string;
  viewer: import("./person_stars.js").StarViewer | undefined;
  can: (id: string, action: "view" | "edit") => Promise<boolean>;
}

export interface PlannerReadProvider {
  getStarredFolders(
    input: PlannerPageInput,
    reader: PlannerReader,
  ): Promise<PlannerPageSlice<PlannerFolderDto>>;
  getToday(reader: PlannerReader): Promise<PlannerTodayDto>;
  getFolder(
    folderId: string,
    input: { limit: number; includeCompleted?: boolean },
    reader: PlannerReader,
  ): Promise<PlannerFolderDetailDto | null>;
  getSubfolders(
    folderId: string,
    input: PlannerPageInput,
    reader: PlannerReader,
  ): Promise<PlannerPageSlice<Record<string, unknown>>>;
  getSessions(
    folderId: string,
    input: PlannerPageInput,
    reader: PlannerReader,
  ): Promise<PlannerPageSlice<PlannerSessionDto>>;
}
