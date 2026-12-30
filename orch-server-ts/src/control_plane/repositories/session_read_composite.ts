import type { FolderContentSql } from "../../board/folder_content_sql.js";
import { readAssignedCardContext, type AssignedCardSnapshot } from "../../cards/assigned_card_context.js";
import type { RepositorySql } from "../../cards/control_plane/card_types.js";
import type { EventReadRepository } from "./event_read_repository.js";
import type { SessionReadRepository } from "./session_read_repository.js";
import type { SessionStoryReadRepository } from "./session_story_read_repository.js";
import type {
  GenerationCheckpointMaterial,
  GenerationCheckpointReadLimits,
  SessionStoryView,
} from "@soulstream/mcp-contract";

const TURN_EXCERPT_EVENT_TYPES = [
  "user_message",
  "assistant_message",
  "user_text",
  "assistant_text",
];
const TURN_EXCERPT_EVENT_LIMIT = 200;
const GENERATION_CHECKPOINT_EVENT_TYPES = [
  "user_message",
  "intervention_sent",
  "session_notification",
  "assistant_message",
];
const SESSION_START_RUNNING_SESSION_LIMIT = 200;

export type SessionStartFolderRow = {
  id: string;
  name: string;
  sort_order: number;
  settings: Record<string, unknown>;
  parent_folder_id: string | null;
  project_page_id: string | null;
  archived: boolean;
  status: string;
  version: number;
  created_at?: Date | string;
};

export type SessionStartCardRoleMeta = {
  id: string;
  title: string;
  status: string;
  folder_id: string;
  assignee_kind: string | null;
  assignee_session_id: string | null;
  assignee_agent_id: string | null;
};

export interface SessionStartSources {
  listFolders(): Promise<SessionStartFolderRow[]>;
  countSessionsByFolder(hideSummary?: boolean): Promise<Record<string, number>>;
  getCardRoleMeta(cardId: string): Promise<SessionStartCardRoleMeta | null>;
  getAssignedCardContext(sessionId: string, visible?: readonly string[]): Promise<AssignedCardSnapshot>;
}

export function createSessionStartSources(sql: FolderContentSql): SessionStartSources {
  return {
    async listFolders() {
      const rows = await sql<readonly SessionStartFolderRow[]>`
        SELECT id, name, sort_order, settings, parent_folder_id, project_page_id,
               archived, status, version, created_at
        FROM folders
        ORDER BY sort_order, name
      `;
      return rows.map(({ created_at, settings, ...row }) => ({
        ...row,
        sort_order: Number(row.sort_order),
        version: Number(row.version),
        settings: settings && typeof settings === "object" && !Array.isArray(settings) ? settings : {},
        ...(created_at ? { created_at } : {}),
      }));
    },
    async countSessionsByFolder(hideSummary = false) {
      const rows = await sql<readonly { folder_id: string; count: number }[]>`
        SELECT folder_id, COUNT(*)::int AS count FROM sessions
        WHERE folder_id IS NOT NULL AND (NOT ${hideSummary} OR NOT summary_run) GROUP BY folder_id
      `;
      return Object.fromEntries(rows.map((row) => [row.folder_id, row.count]));
    },
    async getCardRoleMeta(cardId) {
      const rows = await sql<readonly SessionStartCardRoleMeta[]>`
        SELECT id, title, status, folder_id, assignee_kind, assignee_session_id, assignee_agent_id
        FROM cards WHERE id=${cardId}
      `;
      return rows[0] ?? null;
    },
    getAssignedCardContext: (sessionId, visible) =>
      readAssignedCardContext(sql as unknown as RepositorySql, sessionId, visible),
  };
}

export class SessionReadCompositeRepository {
  constructor(
    private readonly sessions: SessionReadRepository,
    private readonly events: EventReadRepository,
    private readonly stories: SessionStoryReadRepository,
    private readonly startSources?: SessionStartSources,
  ) {}

  async getSessionStartBundle(sessionId: string, limit: number, visible?: readonly string[]) {
    const sources = this.startSources;
    if (!sources) throw new Error("session start sources are not configured");
    const resumeContextRead = this.getResumeContext(
      sessionId, limit, Math.max(limit, SESSION_START_RUNNING_SESSION_LIMIT), visible,
    );
    const [resumeContext, folders, folderSessionCounts, cardRoleMeta, assignedCardContext] =
      await Promise.all([
        resumeContextRead,
        sources.listFolders(),
        sources.countSessionsByFolder(visible !== undefined),
        resumeContextRead.then(({ session }) => {
          const cardId = session?.card_id;
          return typeof cardId === "string" ? sources.getCardRoleMeta(cardId) : null;
        }),
        sources.getAssignedCardContext(sessionId, visible),
      ]);
    if (visible) {
      const allowed = new Set(visible);
      const previous = resumeContext.predecessor;
      return {
        resumeContext: { ...resumeContext, predecessor: previous && allowed.has(previous.session.folder_id ?? "") ? previous : null },
        folders: folders.filter(folder => allowed.has(folder.id)),
        folderSessionCounts: Object.fromEntries(Object.entries(folderSessionCounts).filter(([id]) => allowed.has(id))),
        cardRoleMeta: cardRoleMeta && allowed.has(cardRoleMeta.folder_id) ? cardRoleMeta : null,
        assignedCardContext,
      };
    }
    return { resumeContext, folders, folderSessionCounts, cardRoleMeta, assignedCardContext };
  }

  async getTurnExcerpt(sessionId: string, maxResponseChars = 500): Promise<{
    totalEvents: number;
    turns: Array<{
      event_id: number;
      event_type: string;
      text: string;
      created_at: string;
    }>;
  }> {
    const totalEvents = await this.events.countEvents(sessionId);
    const events = await this.events.readRecentEvents(
      sessionId,
      Math.min(totalEvents, TURN_EXCERPT_EVENT_LIMIT),
      TURN_EXCERPT_EVENT_TYPES,
    );
    const turns = boundedRecentTurns(events, maxResponseChars);
    return {
      totalEvents,
      turns,
    };
  }

  async getResumeContext(sessionId: string, limit: number, runningLimit = limit, visible?: readonly string[]) {
    const [session, runningSessions] = await Promise.all([
      this.sessions.getSession(sessionId),
      this.sessions.listRunningSessionsSummary({
        limit: runningLimit,
        ...(visible && { allowedFolderIds: visible }),
        excludeSessionId: sessionId,
      }),
    ]);
    if (!session) {
      return {
        session: null,
        folderSessions: { sessions: [], total: 0 },
        runningSessions,
        predecessor: null,
      };
    }

    const [folderSessions, predecessor] = await Promise.all([
      session.folder_id && (!visible || visible.includes(session.folder_id))
        ? this.sessions.listSessionsSummary({
            limit,
            offset: 0,
            folderId: session.folder_id,
            ...(visible && { allowedFolderIds: visible }),
          })
        : Promise.resolve({ sessions: [], total: 0 }),
      this.readPredecessor(session.predecessor_session_id),
    ]);
    return { session, folderSessions, runningSessions, predecessor };
  }

  async getGenerationCheckpointMaterial(
    sessionId: string,
    limits: GenerationCheckpointReadLimits,
  ): Promise<GenerationCheckpointMaterial> {
    const [story, summaryTotals, childSessionResult] = await Promise.all([
      this.stories.getSessionStory(sessionId),
      this.stories.countTurnSummaries(sessionId),
      this.sessions.listActiveChildSessionsSummary(sessionId),
    ]);
    const latestUnfoldedSummary = story.unfoldedTurnSummaries.at(-1);
    let lastSummarizedFinalResponseEventId = latestUnfoldedSummary?.finalResponseEventId ?? null;
    if (!latestUnfoldedSummary && story.narrativeThroughEventId !== null) {
      const foldedSummary = await this.events.readOneEvent(sessionId, story.narrativeThroughEventId);
      lastSummarizedFinalResponseEventId = readFinalResponseEventId(foldedSummary?.payload);
    }

    const [unsummarizedResult, recentEvents] = await Promise.all([
      this.events.readRecentEventsAfter(
        sessionId,
        lastSummarizedFinalResponseEventId ?? 0,
        limits.unsummarizedEventLimit,
        GENERATION_CHECKPOINT_EVENT_TYPES,
      ),
      lastSummarizedFinalResponseEventId === null
        ? Promise.resolve([])
        : this.events.readRecentEventsBefore(
            sessionId,
            lastSummarizedFinalResponseEventId,
            limits.recentEventLimit,
            GENERATION_CHECKPOINT_EVENT_TYPES,
          ),
    ]);
    const recordsById = new Map<number, GenerationCheckpointMaterial["recent"]["records"][number]>();
    for (const event of recentEvents) {
      if (lastSummarizedFinalResponseEventId === null || event.id > lastSummarizedFinalResponseEventId) continue;
      recordsById.set(event.id, checkpointEventRecord(event));
    }
    for (const event of unsummarizedResult.events) {
      if (lastSummarizedFinalResponseEventId !== null && event.id <= lastSummarizedFinalResponseEventId) continue;
      recordsById.set(event.id, checkpointEventRecord(event));
    }

    return {
      story,
      lastSummarizedFinalResponseEventId,
      recent: {
        records: [...recordsById.values()].sort((left, right) => left.event_id - right.event_id),
        omittedUnsummarized: unsummarizedResult.total - unsummarizedResult.events.length,
      },
      childSessions: childSessionResult.sessions.map((child) => ({
        sessionId: child.session_id,
        displayName: child.display_name,
        agentId: child.agent_id,
        modelPreset: child.model_preset,
        status: child.status,
        cardId: child.card_id,
        reference: child.reference,
        createdAt: child.created_at.toISOString(),
      })),
      childSessionTotal: childSessionResult.total,
      totals: {
        turnSummaries: summaryTotals.totalCount,
      },
    };
  }

  private async readPredecessor(predecessorId: string | null) {
    if (!predecessorId) return null;
    const predecessor = await this.sessions.getSession(predecessorId);
    if (!predecessor || predecessor.summary_run === true) return null;
    const story = await this.stories.getSessionStory(predecessorId);
    const excerpt = hasStoryContent(story)
      ? null
      : await this.getTurnExcerpt(predecessorId);
    return { session: predecessor, story, excerpt };
  }
}

function hasStoryContent(story: SessionStoryView): boolean {
  return story.narrative !== null || story.unfoldedTurnSummaries.length > 0;
}

function extractText(payload: Record<string, unknown>): string {
  for (const key of ["text", "content", "message", "value"]) {
    const value = payload[key];
    if (typeof value === "string") return value;
  }
  return JSON.stringify(payload);
}

function boundedRecentTurns(
  events: Array<{
    id: number;
    event_type: string;
    payload: Record<string, unknown>;
    created_at: Date;
  }>,
  maxResponseChars: number,
): Array<{ event_id: number; event_type: string; text: string; created_at: string }> {
  let remaining = maxResponseChars > 0 ? maxResponseChars : Number.POSITIVE_INFINITY;
  const turns: Array<{
    event_id: number;
    event_type: string;
    text: string;
    created_at: string;
  }> = [];
  for (let index = events.length - 1; index >= 0 && remaining > 0; index -= 1) {
    const event = events[index];
    if (!event) continue;
    const text = truncate(extractText(event.payload), remaining);
    turns.unshift({
      event_id: event.id,
      event_type: event.event_type,
      text,
      created_at: event.created_at.toISOString(),
    });
    remaining -= text.length;
  }
  return turns;
}

function truncate(value: string, limit?: number): string {
  if (limit === undefined || limit === 0) return value;
  if (value.length <= limit) return value;
  if (limit <= 1) return "…".slice(0, limit);
  return `${value.slice(0, limit - 1)}…`;
}

function readFinalResponseEventId(payload: Record<string, unknown> | undefined): number | null {
  const value = payload?.final_response_event_id;
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function checkpointEventRecord(event: {
  id: number;
  event_type: string;
  payload: Record<string, unknown>;
  created_at: Date;
}): GenerationCheckpointMaterial["recent"]["records"][number] {
  return {
    event_id: event.id,
    event_type: event.event_type,
    text: extractText(event.payload),
    created_at: event.created_at.toISOString(),
  };
}
